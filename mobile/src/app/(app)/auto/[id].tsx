// One auto deck (core/bar-training.js study.autoDeck), like the website's #/training/study/auto/<id>: for drinks, spec
// cards (the name, its bars and photo on the front; the spec in bar order on the back; marks: study.mark); for food or
// "Menu cards", the menu's own flashcards (training.flashcards.mark).
import { useLocalSearchParams } from 'expo-router';
import { useState } from 'react';
import { View } from 'react-native';

import { Screen } from '@/components/Screen';
import { TrainingPhoto } from '@/components/TrainingPhoto';
import { CardPlayer, Lines, type PlayCard } from '@/components/training/CardPlayer';
import { SpecLines } from '@/components/training/BarTraining';
import { useMenu } from '@/components/training/useMenu';
import { Badge, Card, Chips, Empty, Loading, Row, Txt, useToast } from '@/components/ui';
import { useI18n } from '@/i18n';
import { useErrorText, useRpc } from '@/lib/hooks';
import { useApp } from '@/lib/session';
import type { AutoDeck, CardStatus, FlashProgress } from '@/lib/types';

export default function AutoDeckScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const { t, tn } = useI18n();
  const { client } = useApp();
  const show = useToast();
  const errorText = useErrorText();
  const got = useRpc<AutoDeck>('study.autoDeck', { id }, [id]);
  const [mine, setMine] = useState<AutoDeck | null>(null);
  const d = mine ?? got.data;
  const flash = useRpc<FlashProgress>('training.flashcards.get');
  const [flashMine, setFlash] = useState<FlashProgress | null>(null);
  const progress = flashMine ?? flash.data;
  const { view: menu } = useMenu();
  const [view, setView] = useState<'spec' | 'menu'>('spec');

  if (got.error && !d) return <Screen title={t('decks.title')} back bottomInset><Card><Empty icon="alert" title={t('bars.notFound')} /></Card></Screen>;
  if (!d || !menu) return <Screen title={t('decks.title')} back bottomInset><Loading /></Screen>;
  const hasSpecs = d.cards.some((c) => c.spec);
  const both = hasSpecs && d.cards.some((c) => c.itemId);
  const specMode = hasSpecs && (view === 'spec' || !both);

  let cards: PlayCard[];
  let onMark: (key: string, s: CardStatus) => void;
  if (specMode) {
    cards = d.cards.filter((c) => c.spec).map((c) => ({
      key: c.key, status: c.status, tag: c.section,
      front: <>
        {c.photoId ? <TrainingPhoto id={c.photoId} style={{ width: '100%', aspectRatio: 4 / 3, borderRadius: 12 }} /> : null}
        <Txt v="title" style={{ textAlign: 'center' }}>{c.name}</Txt>
        {c.servedAt.length ? <Row gap={6} style={{ flexWrap: 'wrap', justifyContent: 'center' }}>{c.servedAt.map((b) => <Badge key={b} tone="brand" text={b} />)}</Row> : null}
      </>,
      back: <SpecLines spec={c.spec!} />,
    }));
    onMark = async (key, status) => {
      setMine({ ...d, cards: d.cards.map((c) => (c.key === key ? { ...c, status } : c)) });
      try { await client.call('study.mark', { key, status }); } catch (e) { show(errorText(e), 'bad'); }
    };
  } else {
    const wanted = new Set(d.cards.map((c) => c.itemId).filter(Boolean));
    cards = menu.items.filter((it) => wanted.has(it.id)).map((it) => ({
      key: it.id, status: progress?.marks?.[it.id]?.status || null, tag: menu.cat(it.category),
      front: <Txt v="title" style={{ textAlign: 'center' }}>{it.name}</Txt>,
      back: <Lines lines={[it.description || t('study.nothingWritten'), it.keyIngredients.join(' · ')].filter(Boolean)} />,
    }));
    onMark = async (itemId, status) => {
      try { setFlash(await client.call<FlashProgress>('training.flashcards.mark', { itemId, status })); } catch (e) { show(errorText(e), 'bad'); }
    };
  }
  return (
    <Screen title={d.title} back bottomInset>
      <Card style={{ gap: 8 }}>
        <Txt v="h3">{d.title}</Txt>
        <Row gap={6} style={{ flexWrap: 'wrap' }}>
          <Badge text={tn('bars.cards', d.cards.length)} />
          {d.bar ? <Badge tone="brand" text={d.bar} /> : null}
        </Row>
        {both ? (
          <View style={{ gap: 6 }}>
            <Txt v="tiny" tone="muted" bold>{t('bars.backShows')}</Txt>
            <Chips single label={t('bars.backShows')} value={[specMode ? 'spec' : 'menu']} onChange={(v) => { if (v[0]) setView(v[0] as 'spec' | 'menu'); }}
              options={[{ value: 'spec', label: t('bars.specCards') }, { value: 'menu', label: t('bars.menuCards') }]} />
          </View>
        ) : null}
      </Card>
      <View style={{ gap: 12 }}>
        <CardPlayer cards={cards} onMark={onMark} emptyTitle={t('bars.noCards')} />
      </View>
      <Txt v="tiny" tone="faint" style={{ textAlign: 'center', marginTop: 8 }}>{t('study.disclaimer')}</Txt>
    </Screen>
  );
}
