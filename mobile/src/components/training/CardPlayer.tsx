// Flashcards that aren't the menu's own cards (web/src/pages/TrainingDecks.jsx Player): a deck's custom cards, a deck made
// from menu items, and "What's in it?". Front, Reveal, back; "Need practice" / "I know it ✓" / "Skip"; swipe to move;
// "Only cards I need to practice" is the review. Also the shelf of decks for Study (decks.list).
import { router } from 'expo-router';
import { useMemo, useRef, useState, type ReactNode } from 'react';
import { Pressable, StyleSheet, Switch, View } from 'react-native';

import { Icon } from '@/components/Icon';
import { Badge, Button, Card, Empty, Row, Txt, useColors } from '@/components/ui';
import { useI18n } from '@/i18n';
import type { CardStatus, DeckList } from '@/lib/types';

export interface PlayCard { key: string; front: ReactNode; back: ReactNode; status: CardStatus | null; tag?: string }

function shuffleKey(id: string, seed: number) {
  let h = 2166136261 ^ seed;
  for (let k = 0; k < id.length; k++) h = Math.imul(h ^ id.charCodeAt(k), 16777619);
  return (h >>> 0) / 4294967296;
}

export function CardPlayer({ cards, onMark, emptyTitle }: { cards: PlayCard[]; onMark: (key: string, s: CardStatus) => void; emptyTitle: string }) {
  const { t, tn } = useI18n();
  const c = useColors();
  const [only, setOnly] = useState(false);
  const [seed, setSeed] = useState(0);
  const [i, setI] = useState(0);
  const [open, setOpen] = useState(false);
  const touchX = useRef(0);
  const deck = useMemo(() => {
    const base = cards.filter((x) => !only || x.status === 'practice');
    return seed ? [...base].sort((a, b) => shuffleKey(a.key, seed) - shuffleKey(b.key, seed)) : base;
  }, [cards, only, seed]);
  const step = (d: number) => { setOpen(false); setI((x) => Math.max(0, Math.min(deck.length, x + d))); };
  const card = deck[i];
  const answer = (s: CardStatus | null) => {
    if (!card) return;
    if (s) onMark(card.key, s);
    if (only && s === 'mastered') setOpen(false); else step(1);
  };
  const tools = (
    <View style={{ gap: 8 }}>
      <Row gap={10}>
        <Switch value={only} onValueChange={(v) => { setOnly(v); setI(0); setOpen(false); }} accessibilityLabel={t('decks.practiceOnly')} />
        <Txt v="small" style={{ flex: 1 }}>{t('decks.practiceOnly')}</Txt>
      </Row>
      <Button small kind="ghost" icon="shuffle" title={t('study.shuffle')} onPress={() => { setSeed((s) => s + 1); setI(0); setOpen(false); }} style={{ alignSelf: 'flex-start' }} />
    </View>
  );
  if (!deck.length && i === 0) return <>{tools}<Card><Empty icon={only ? 'check' : 'cards'} title={only ? t('decks.noPractice') : emptyTitle} /></Card></>;
  if (!card) {
    return (
      <>{tools}
        <Card style={{ alignItems: 'center', gap: 12 }}>
          <Icon name="check" size={28} color={c.ok} />
          <Txt v="h3" style={{ textAlign: 'center' }}>{cards.length && cards.every((x) => x.status === 'mastered') ? t('decks.allKnown') : tn('study.deckDone', deck.length || i)}</Txt>
          <Button kind="primary" title={t('study.startAgain')} onPress={() => { setI(0); setOpen(false); }} />
        </Card>
      </>
    );
  }
  return (
    <>
      {tools}
      <View onTouchStart={(e) => { touchX.current = e.nativeEvent.pageX; }}
        onTouchEnd={(e) => { const dx = e.nativeEvent.pageX - touchX.current; if (Math.abs(dx) > 60) step(dx < 0 ? 1 : -1); }}
        style={[styles.card, { borderColor: open ? c.brand : c.border, backgroundColor: c.surface }]}>
        <Row gap={8} style={{ flexWrap: 'wrap' }}>
          {card.tag ? <Txt v="tiny" tone="brand" bold style={{ textTransform: 'uppercase', letterSpacing: 0.6, flexShrink: 1 }}>{card.tag}</Txt> : null}
          {card.status ? <Badge tone={card.status === 'mastered' ? 'ok' : 'warn'} text={card.status === 'mastered' ? t('study.mastered') : t('study.needsPractice')} /> : null}
          <View style={{ flex: 1 }} />
          <Txt v="small" tone="muted">{t('study.count', { n: i + 1, total: deck.length })}</Txt>
        </Row>
        <View style={styles.front}>{card.front}</View>
        {open ? <View style={[styles.back, { backgroundColor: c.brandSoft }]}>{card.back}</View> : null}
        <Button kind={open ? 'secondary' : 'primary'} title={open ? t('study.hide') : t('study.reveal')} onPress={() => setOpen(!open)} />
      </View>
      <Row>
        <Button title={t('study.needPractice')} onPress={() => answer('practice')} style={{ flex: 1, borderColor: c.warn }} />
        <Button kind="ok" title={t('study.knowIt')} onPress={() => answer('mastered')} style={{ flex: 1 }} />
      </Row>
      <Button kind="ghost" icon="right" title={t('study.skip')} onPress={() => answer(null)} />
    </>
  );
}

/** A list of lines (ingredients, items) on a card's back. */
export function Lines({ lines, big }: { lines: string[]; big?: boolean }) {
  return (
    <View style={{ gap: 4, alignItems: 'center' }}>
      {lines.map((l, k) => <Txt key={k} v={big ? 'h3' : 'body'} bold={!!big} style={{ textAlign: 'center' }}>{l}</Txt>)}
    </View>
  );
}

/** The decks I may study, above Study's modes. Nothing when there are none. */
export function DeckShelf({ list }: { list: DeckList | null }) {
  const { t, tn, lang, date } = useI18n();
  const c = useColors();
  const shown = (list?.decks || []).filter((d) => d.status === 'published');
  if (!shown.length) return null;
  return (
    <View style={{ gap: 8 }}>
      <Txt v="tiny" tone="muted" bold style={{ textTransform: 'uppercase', letterSpacing: 0.6 }}>{t('decks.title')}</Txt>
      {shown.map((d) => (
        <Pressable key={d.id} accessibilityRole="button" onPress={() => router.push({ pathname: '/deck/[id]', params: { id: d.id } })}
          style={({ pressed }) => [styles.tile, { borderColor: d.assigned && !d.my.done ? c.brand : c.border, backgroundColor: pressed ? c.surface2 : c.surface }]}>
          <View style={{ flex: 1, gap: 4 }}>
            <Txt bold>{lang === 'es' && d.es.title ? d.es.title : d.title}</Txt>
            <Txt v="tiny" tone="muted">{`${tn('decks.cards', d.cardCount)} · ${t('decks.known', { known: d.my.known, total: d.my.total })}`}</Txt>
            <Row gap={6} style={{ flexWrap: 'wrap' }}>
              {d.assigned ? <Badge tone="brand" text={t('decks.forYou')} /> : null}
              {d.dueDate && !d.my.done ? <Badge tone={d.overdue ? 'bad' : 'warn'} text={d.overdue ? t('decks.overdue') : t('decks.dueOn', { date: date(d.dueDate, 'dayMonth') })} /> : null}
              {d.my.done ? <Badge tone="ok" text="✓" /> : null}
            </Row>
          </View>
          <Icon name="right" size={16} color={c.text3} />
        </Pressable>
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  card: { minHeight: 280, borderWidth: 2, borderRadius: 20, padding: 16, gap: 12 },
  front: { flexGrow: 1, alignItems: 'center', justifyContent: 'center', gap: 8 },
  back: { borderRadius: 12, padding: 14 },
  tile: { flexDirection: 'row', alignItems: 'center', gap: 10, borderWidth: 1, borderRadius: 12, padding: 12, minHeight: 48 },
});
