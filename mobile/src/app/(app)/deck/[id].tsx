// One flashcard deck (core/decks.js), from Study or the to-do list, like the website's #/training/study/deck/<id>:
// a manager's own (or the AI's) cards with my marks (decks.mark), or a deck made from menu items with the deck's field on
// the back and the menu's own marks (training.flashcards.mark). Building decks stays on the website.
import { useLocalSearchParams } from 'expo-router';
import { useState } from 'react';
import { View } from 'react-native';

import { Screen } from '@/components/Screen';
import { TrainingPhoto } from '@/components/TrainingPhoto';
import { CardPlayer, Lines, type PlayCard } from '@/components/training/CardPlayer';
import { useMenu } from '@/components/training/useMenu';
import { Badge, Card, Empty, Loading, Row, Txt, useToast } from '@/components/ui';
import { useI18n } from '@/i18n';
import { useErrorText, useRpc } from '@/lib/hooks';
import { useApp } from '@/lib/session';
import { money } from '@/lib/training';
import type { CardStatus, DeckView, FlashProgress, IngredientDecks } from '@/lib/types';

export default function DeckScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const { t, tn, lang, date } = useI18n();
  const { client } = useApp();
  const show = useToast();
  const toast = (msg: string) => show(msg, 'bad');
  const errorText = useErrorText();
  const got = useRpc<DeckView>('decks.get', { id }, [id]);
  const [mine, setMine] = useState<DeckView | null>(null);
  const d = mine ?? got.data;
  const items = d?.kind === 'items';
  const flash = useRpc<FlashProgress>('training.flashcards.get', {}, [], items);
  const [flashMine, setFlash] = useState<FlashProgress | null>(null);
  const progress = flashMine ?? flash.data;
  const ing = useRpc<IngredientDecks>('decks.ingredients', {}, [], items && d?.field === 'ingredients');
  const { view: menu } = useMenu();

  if (got.error && !d) return <Screen title={t('decks.title')} back bottomInset><Card><Empty icon="alert" title={t('decks.notFound')} /></Card></Screen>;
  if (!d || (items && !menu)) return <Screen title={t('decks.title')} back bottomInset><Loading /></Screen>;
  const pick = (en?: string, es?: string) => (lang === 'es' && es && es.trim() ? es : en || '');

  let cards: PlayCard[] = [];
  let onMark: (key: string, s: CardStatus) => void;
  if (items && menu) {
    const wanted = new Set((d.cards || []).map((c) => c.itemId));
    cards = menu.items.filter((it) => wanted.has(it.id)).map((it) => {
      const f = d.field;
      const row = ing.data?.items.find((x) => x.itemId === it.id);
      const back = f === 'ingredients' ? <Lines lines={row?.lines.length ? row.lines : [t('study.nothingWritten')]} />
        : f === 'price' ? <Txt v="title" style={{ textAlign: 'center' }}>{it.price != null ? money(it.price) : t('study.noPrice')}</Txt>
          : f === 'allergens' ? <Lines lines={it.allergens.length ? it.allergens.map(menu.allergenName) : [t('menu.noMajorAllergens')]} />
            : f === 'dietary' ? <Lines lines={it.dietary.length ? it.dietary.map(menu.diet) : [t('study.noDietary')]} />
              : f === 'cues' ? <Lines lines={[it.keyIngredients.join(' · ') || t('study.nothingWritten')]} />
                : f === 'selling' ? <Lines lines={[it.selling?.notes || it.selling?.pairings || t('study.nothingWritten')]} />
                  : f === 'photo' ? <Txt v="title" style={{ textAlign: 'center' }}>{it.name}</Txt>
                    : <Lines lines={[it.description || t('study.nothingWritten')]} />;
      const front = f === 'photo' && it.photos[0] ? <TrainingPhoto id={it.photos[0].id} style={{ width: '100%', aspectRatio: 4 / 3, borderRadius: 12 }} /> : <Txt v="title" style={{ textAlign: 'center' }}>{it.name}</Txt>;
      return { key: it.id, front, back, status: progress?.marks?.[it.id]?.status || null, tag: menu.cat(it.category) };
    });
    onMark = async (itemId, status) => {
      try { setFlash(await client.call<FlashProgress>('training.flashcards.mark', { itemId, status })); } catch (e) { toast(errorText(e)); }
    };
  } else {
    const marks = d.my.marks || {};
    cards = (d.cards || []).map((c) => ({
      key: c.id, status: marks[c.id] || null,
      front: <>{c.photoId ? <TrainingPhoto id={c.photoId} style={{ width: '100%', aspectRatio: 4 / 3, borderRadius: 12 }} /> : null}<Txt v="title" style={{ textAlign: 'center' }}>{pick(c.front, c.es?.front)}</Txt></>,
      back: <Txt v="h3" style={{ textAlign: 'center' }}>{pick(c.back, c.es?.back)}</Txt>,
    }));
    onMark = async (cardId, status) => {
      setMine({ ...d, my: { ...d.my, marks: { ...marks, [cardId]: status } } });
      try {
        const r = await client.call<{ marks: Record<string, CardStatus>; known: number; practice: number; done: boolean }>('decks.mark', { deckId: d.id, cardId, status });
        setMine((cur) => { const base = cur ?? d; return { ...base, my: { ...base.my, marks: r.marks, known: r.known, practice: r.practice, done: r.done } }; });
      } catch (e) { toast(errorText(e)); }
    };
  }
  return (
    <Screen title={pick(d.title, d.es.title)} back bottomInset>
      <Card style={{ gap: 6 }}>
        <Txt v="h3">{pick(d.title, d.es.title)}</Txt>
        {d.description ? <Txt v="small" tone="muted">{d.description}</Txt> : null}
        <Row gap={6} style={{ flexWrap: 'wrap' }}>
          <Badge text={tn('decks.cards', d.cardCount)} />
          <Badge tone="ok" text={t('decks.known', { known: d.my.known, total: d.my.total })} />
          {d.dueDate ? <Badge tone={d.overdue ? 'bad' : 'warn'} text={t('decks.dueOn', { date: date(d.dueDate, 'dayMonth') })} /> : null}
        </Row>
      </Card>
      <View style={{ gap: 12 }}>
        <CardPlayer cards={cards} onMark={onMark} emptyTitle={t('menu.noItems')} />
      </View>
      <Txt v="tiny" tone="faint" style={{ textAlign: 'center', marginTop: 8 }}>{t('study.disclaimer')}</Txt>
    </Screen>
  );
}
