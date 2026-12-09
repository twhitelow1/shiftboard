// Flashcards that aren't the menu's own cards (web/src/pages/TrainingDecks.jsx Player): a deck's custom cards, a deck made
// from menu items, an auto deck's spec cards, and "What's in it?". Tap the card to flip it; swipe left/right to move;
// "Need practice" / "I know it ✓" / "Skip"; "Only cards I need to practice" is the review. Card mode (like the website's,
// web/src/pages/CardMode.jsx): just the card over the whole screen, with a tiny "7/24" and × in the corners, swipe up =
// I know it, down = Need practice, and buttons for each gesture along the bottom. Turning the phone sideways opens it by
// itself: the app is portrait-only except while a deck is open (expo-screen-orientation). Swipes: src/lib/cardGestures.ts.
// Also the shelf of decks for Study (decks.list).
import * as ScreenOrientation from 'expo-screen-orientation';
import { router } from 'expo-router';
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { AccessibilityInfo, Modal, Platform, Pressable, ScrollView, StyleSheet, Switch, View, useWindowDimensions, type GestureResponderEvent } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { Icon, type IconName } from '@/components/Icon';
import { Badge, Button, Card, Empty, Row, Txt, useColors } from '@/components/ui';
import { useI18n } from '@/i18n';
import { classifySwipe } from '@/lib/cardGestures';
import type { CardStatus, DeckList } from '@/lib/types';

export interface PlayCard { key: string; front: ReactNode; back: ReactNode; status: CardStatus | null; tag?: string }

function shuffleKey(id: string, seed: number) {
  let h = 2166136261 ^ seed;
  for (let k = 0; k < id.length; k++) h = Math.imul(h ^ id.charCodeAt(k), 16777619);
  return (h >>> 0) / 4294967296;
}

/** While a deck is open the phone may turn sideways; everywhere else the app stays upright. */
function useLandscapeHere() {
  useEffect(() => {
    if (Platform.OS === 'web') return undefined;
    ScreenOrientation.unlockAsync().catch(() => {});
    return () => { ScreenOrientation.lockAsync(ScreenOrientation.OrientationLock.PORTRAIT_UP).catch(() => {}); };
  }, []);
}

/** A touch on a card → flip, next, previous, I know it, Need practice. */
function useSwipe(on: { flip: () => void; next: () => void; prev: () => void; know?: () => void; practice?: () => void }, vertical: boolean) {
  const start = useRef<{ x: number; y: number; at: number } | null>(null);
  const swiped = useRef(0);
  return {
    /** Was that touch a swipe (so the press that ends it isn't a tap)? */
    justSwiped: () => Date.now() - swiped.current < 400,
    onTouchStart: (e: GestureResponderEvent) => { const n = e.nativeEvent; start.current = n.touches && n.touches.length > 1 ? null : { x: n.pageX, y: n.pageY, at: Date.now() }; },
    onTouchEnd: (e: GestureResponderEvent) => {
      const s = start.current;
      start.current = null;
      if (!s) return;
      const dir = classifySwipe({ dx: e.nativeEvent.pageX - s.x, dy: e.nativeEvent.pageY - s.y, ms: Date.now() - s.at }, { vertical });
      if (dir && dir !== 'tap') swiped.current = Date.now();
      if (dir === 'tap') on.flip();
      else if (dir === 'left') on.next();
      else if (dir === 'right') on.prev();
      else if (dir === 'up') on.know?.();
      else if (dir === 'down') on.practice?.();
    },
  };
}

export function CardPlayer({ cards, onMark, emptyTitle }: { cards: PlayCard[]; onMark: (key: string, s: CardStatus) => void; emptyTitle: string }) {
  const { t, tn } = useI18n();
  const c = useColors();
  const { width, height } = useWindowDimensions();
  const sideways = width > height;
  const [only, setOnly] = useState(false);
  const [seed, setSeed] = useState(0);
  const [i, setI] = useState(0);
  const [open, setOpen] = useState(false);
  const [manual, setManual] = useState(false); // Card mode opened with its button
  const [dismissed, setDismissed] = useState(''); // closed while sideways at this size: stays closed until it turns again
  const [flash, setFlash] = useState<'know' | 'practice' | null>(null);
  const [scrolls, setScrolls] = useState(false);
  useLandscapeHere();
  // Sideways: Card mode by itself; upright again: back to the page (unless it was opened by hand).
  const size = `${Math.round(width)}x${Math.round(height)}`;
  const full = manual || (sideways && dismissed !== size);
  const openFull = () => setManual(true);
  const closeFull = () => { setManual(false); if (sideways) setDismissed(size); };
  useEffect(() => { if (!flash) return undefined; const id = setTimeout(() => setFlash(null), 700); return () => clearTimeout(id); }, [flash]);
  const deck = useMemo(() => {
    const base = cards.filter((x) => !only || x.status === 'practice');
    return seed ? [...base].sort((a, b) => shuffleKey(a.key, seed) - shuffleKey(b.key, seed)) : base;
  }, [cards, only, seed]);
  const step = (d: number) => { setOpen(false); setI((x) => Math.max(0, Math.min(deck.length, x + d))); };
  const card = deck[i];
  const answer = (s: CardStatus | null) => {
    if (!card) return;
    if (s) {
      onMark(card.key, s);
      setFlash(s === 'mastered' ? 'know' : 'practice');
      AccessibilityInfo.announceForAccessibility?.(s === 'mastered' ? t('study.markedKnow') : t('study.markedPractice'));
    }
    if (only && s === 'mastered') setOpen(false); else step(1);
  };
  const acts = { flip: () => card && setOpen((o) => !o), next: () => step(1), prev: () => step(-1), know: () => answer('mastered'), practice: () => answer('practice') };
  const inPage = useSwipe({ flip: () => {}, next: acts.next, prev: acts.prev }, false); // in the page a tap is the card's press
  const inFull = useSwipe(acts, !scrolls);
  const tools = (
    <View style={{ gap: 8 }}>
      <Row gap={10}>
        <Switch value={only} onValueChange={(v) => { setOnly(v); setI(0); setOpen(false); }} accessibilityLabel={t('decks.practiceOnly')} />
        <Txt v="small" style={{ flex: 1 }}>{t('decks.practiceOnly')}</Txt>
      </Row>
      <Row gap={8}>
        <Button small kind="ghost" icon="shuffle" title={t('study.shuffle')} onPress={() => { setSeed((s) => s + 1); setI(0); setOpen(false); }} />
        {deck.length > 0 ? <Button small kind="ghost" icon="expand" title={t('study.cardMode')} onPress={openFull} /> : null}
      </Row>
    </View>
  );
  const doneCard = (
    <Card style={{ alignItems: 'center', gap: 12 }}>
      <Icon name="check" size={28} color={c.ok} />
      <Txt v="h3" style={{ textAlign: 'center' }}>{cards.length && cards.every((x) => x.status === 'mastered') ? t('decks.allKnown') : tn('study.deckDone', deck.length || i)}</Txt>
      <Button kind="primary" title={t('study.startAgain')} onPress={() => { setI(0); setOpen(false); }} />
    </Card>
  );
  const fullView = (
    <Modal visible={full} animationType="fade" supportedOrientations={['portrait', 'landscape']} onRequestClose={closeFull}>
      <SafeAreaView style={{ flex: 1, backgroundColor: c.bg }} edges={['top', 'bottom', 'left', 'right']}>
        <View style={[styles.corner, { left: 12 }]}><Txt v="tiny" tone="muted" bold>{card ? t('study.count', { n: i + 1, total: deck.length }) : ''}</Txt></View>
        <Pressable accessibilityRole="button" accessibilityLabel={t('study.closeCardMode')} onPress={closeFull}
          style={[styles.corner, styles.mini, { right: 8, borderColor: c.border, backgroundColor: c.surface }]}>
          <Icon name="x" size={18} color={c.text2} />
        </Pressable>
        <View style={{ flex: 1, padding: 8, paddingTop: sideways ? 8 : 44 }}>
          {card ? (
            <View onTouchStart={inFull.onTouchStart} onTouchEnd={inFull.onTouchEnd} accessibilityHint={t('study.swipeHelp')}
              style={[styles.fullCard, { borderColor: open ? c.brand : c.border, backgroundColor: c.surface, paddingBottom: sideways ? 56 : 16 }]}>
              <ScrollView contentContainerStyle={{ flexGrow: 1, justifyContent: 'center', gap: 12 }}
                onContentSizeChange={(_w, h) => setScrolls(h > height - 160)}>
                {!open || !sideways ? <View style={styles.front}>{card.front}</View> : null}
                {open ? <View style={[styles.back, { backgroundColor: c.brandSoft }]}>{card.back}</View> : null}
              </ScrollView>
              {flash ? <View pointerEvents="none" style={[styles.flash, { backgroundColor: flash === 'know' ? c.ok : c.warn }]}><Txt bold style={{ color: '#fff' }}>{flash === 'know' ? t('study.knowIt') : t('study.needPractice')}</Txt></View> : null}
            </View>
          ) : doneCard}
        </View>
        {card ? (
          <View style={[styles.bar, sideways && styles.barSide]}>
            <BarButton icon="left" label={t('study.prevCard')} onPress={acts.prev} disabled={i === 0} small={sideways} />
            <BarButton icon="down" label={t('study.needPractice')} onPress={acts.practice} tone={c.warn} small={sideways} />
            <BarButton icon="cards" label={t('study.flip')} onPress={acts.flip} tone={c.brand} small={sideways} />
            <BarButton icon="up" label={t('study.knowIt')} onPress={acts.know} tone={c.ok} small={sideways} />
            <BarButton icon="right" label={t('study.nextCard')} onPress={acts.next} small={sideways} />
          </View>
        ) : null}
      </SafeAreaView>
    </Modal>
  );
  if (!deck.length && i === 0) return <>{tools}<Card><Empty icon={only ? 'check' : 'cards'} title={only ? t('decks.noPractice') : emptyTitle} /></Card></>;
  if (!card) return <>{tools}{doneCard}{fullView}</>;
  return (
    <>
      {tools}
      <Pressable onTouchStart={inPage.onTouchStart} onTouchEnd={inPage.onTouchEnd} onPress={() => { if (!inPage.justSwiped()) acts.flip(); }} accessibilityRole="button" accessibilityLabel={open ? t('study.hide') : t('study.reveal')}
        style={[styles.card, { borderColor: open ? c.brand : c.border, backgroundColor: c.surface, minHeight: Math.max(280, Math.round(height * 0.45)) }]}>
        <Row gap={8} style={{ flexWrap: 'wrap' }}>
          {card.tag ? <Txt v="tiny" tone="brand" bold style={{ textTransform: 'uppercase', letterSpacing: 0.6, flexShrink: 1 }}>{card.tag}</Txt> : null}
          {card.status ? <Badge tone={card.status === 'mastered' ? 'ok' : 'warn'} text={card.status === 'mastered' ? t('study.mastered') : t('study.needsPractice')} /> : null}
          <View style={{ flex: 1 }} />
          <Txt v="small" tone="muted">{t('study.count', { n: i + 1, total: deck.length })}</Txt>
        </Row>
        <View style={styles.front}>{card.front}</View>
        {open ? <View style={[styles.back, { backgroundColor: c.brandSoft }]}>{card.back}</View> : null}
        <Button kind={open ? 'secondary' : 'primary'} title={open ? t('study.hide') : t('study.reveal')} onPress={acts.flip} />
      </Pressable>
      <Row>
        <Button title={t('study.needPractice')} onPress={() => answer('practice')} style={{ flex: 1, borderColor: c.warn }} />
        <Button kind="ok" title={t('study.knowIt')} onPress={() => answer('mastered')} style={{ flex: 1 }} />
      </Row>
      <Button kind="ghost" icon="right" title={t('study.skip')} onPress={() => answer(null)} />
      <Txt v="tiny" tone="faint" style={{ textAlign: 'center' }}>{t('study.swipeHelp')}</Txt>
      {fullView}
    </>
  );
}

/** One of Card mode's buttons: an icon (and its words, upright). */
function BarButton({ icon, label, onPress, tone, disabled, small }: { icon: IconName; label: string; onPress: () => void; tone?: string; disabled?: boolean; small?: boolean }) {
  const c = useColors();
  const color = tone || c.text;
  const wide = !small && icon !== 'left' && icon !== 'right';
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={label} accessibilityState={{ disabled: !!disabled }} onPress={disabled ? undefined : onPress}
      style={({ pressed }) => [styles.barBtn, small && styles.barBtnSmall, wide && { flex: 1 }, { borderColor: tone || c.border, backgroundColor: c.surface, opacity: disabled ? 0.4 : pressed ? 0.7 : 1 }]}>
      <Icon name={icon} size={16} color={color} />
      {wide ? <Txt v="small" bold style={{ color, textAlign: 'center', flexShrink: 1 }}>{label}</Txt> : null}
    </Pressable>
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
  fullCard: { flex: 1, borderWidth: 2, borderRadius: 20, padding: 16 },
  corner: { position: 'absolute', top: 8, zIndex: 3 },
  mini: { width: 40, height: 40, borderRadius: 20, borderWidth: 1, alignItems: 'center', justifyContent: 'center' },
  flash: { position: 'absolute', alignSelf: 'center', top: '45%', paddingHorizontal: 18, paddingVertical: 10, borderRadius: 999 },
  bar: { flexDirection: 'row', gap: 6, paddingHorizontal: 8, paddingBottom: 8 },
  barSide: { position: 'absolute', bottom: 14, alignSelf: 'center', opacity: 0.9 },
  barBtn: { minHeight: 48, minWidth: 48, borderWidth: 1, borderRadius: 12, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 4, paddingHorizontal: 6 },
  barBtnSmall: { minHeight: 40, minWidth: 48, borderRadius: 999 },
  front: { flexGrow: 1, alignItems: 'center', justifyContent: 'center', gap: 8 },
  back: { borderRadius: 12, padding: 14 },
  tile: { flexDirection: 'row', alignItems: 'center', gap: 10, borderWidth: 1, borderRadius: 12, padding: 12, minHeight: 48 },
});
