// Study the menu, like the website's Menu training → Study (web/src/pages/TrainingStudy.jsx), for one section or all:
//   Flashcards      one item per card with its section and n/total; the front is the name (or the photo) and the back
//                   shows the field picked (description, how to describe it to a guest, memory cues, price, allergens,
//                   dietary notes). "Need practice" / "I know it ✓" / "Skip" are saved per person (training.flashcards.*).
//   Review          only what's marked "Need practice" or was missed in a quiz; "I know it" takes it out.
//   Guest practice  "A guest asks: Can you tell me about the …?"; the answer is everything about the item.
//   Ingredients     front: the name; back: its ingredients (its linked recipe's, else key ingredients: decks.ingredients).
//   What's in it?   front: an ingredient (or two); back: the items that have it (marks per person: decks.mark).
//   Allergens       every item's allergens and dietary notes, searchable.
// At the top: the bar chips (All bars, each bar), which filter every mode and the auto decks (study.auto: Food, Cocktails,
// Mocktails, per bar; one opens at /auto/[id]). Above the modes: the flashcard decks for me (decks.list; one opens at /deck/[id]).
// 86'd items are left out of the decks. Open with ?mode=review|guest|ingredients|whatsin|allergens.
import { useLocalSearchParams } from 'expo-router';
import { useMemo, useRef, useState, type ReactNode } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';

import { Icon } from '@/components/Icon';
import { Screen } from '@/components/Screen';
import { TrainingPhoto } from '@/components/TrainingPhoto';
import { CardPlayer, DeckShelf, Lines } from '@/components/training/CardPlayer';
import { AutoDeckShelf, BarChips, useBarChoice } from '@/components/training/BarTraining';
import { useMenu, type MenuView } from '@/components/training/useMenu';
import { Badge, Button, Card, Chips, Empty, Loading, Row, Tabs, Txt, useColors, useToast } from '@/components/ui';
import { useI18n, type MsgKey } from '@/i18n';
import { useErrorText, useRpc } from '@/lib/hooks';
import { useApp } from '@/lib/session';
import { money, norm, reviewDeck } from '@/lib/training';
import type { AutoDeckList, BarsInfo, CardStatus, DeckList, FlashProgress, IngredientDecks } from '@/lib/types';

type Mode = 'cards' | 'review' | 'guest' | 'ingredients' | 'whatsin' | 'allergens';
type Field = 'description' | 'selling' | 'cues' | 'ingredients' | 'price' | 'allergens' | 'dietary' | 'photo';
type Item = MenuView['items'][number];
const MODES: Mode[] = ['cards', 'review', 'guest', 'ingredients', 'whatsin', 'allergens'];
const MODE_LABEL: Record<Mode, MsgKey> = { cards: 'study.modeCards', review: 'study.modeReview', guest: 'study.modeGuest', ingredients: 'study.modeIngredients', whatsin: 'study.modeWhatsIn', allergens: 'study.modeAllergenList' };
const FIELDS: Field[] = ['description', 'selling', 'cues', 'ingredients', 'price', 'allergens', 'dietary', 'photo'];
const FIELD_LABEL: Record<Field, MsgKey> = {
  description: 'study.fieldDescription', selling: 'study.fieldSelling', cues: 'study.fieldCues', ingredients: 'study.fieldIngredients', price: 'study.fieldPrice',
  allergens: 'study.fieldAllergens', dietary: 'study.fieldDietary', photo: 'study.fieldPhoto',
};
type Ing = IngredientDecks | null;

/** A card's place in shuffle number `seed`: the same every render, different for each shuffle. */
function shuffleKey(id: string, seed: number) {
  let h = 2166136261 ^ seed;
  for (let k = 0; k < id.length; k++) h = Math.imul(h ^ id.charCodeAt(k), 16777619);
  return (h >>> 0) / 4294967296;
}

export default function Study() {
  const { t } = useI18n();
  const { client } = useApp();
  const toast = useToast();
  const errorText = useErrorText();
  const params = useLocalSearchParams<{ mode?: string }>();
  const [mode, setMode] = useState<Mode>(MODES.includes(params.mode as Mode) ? (params.mode as Mode) : 'cards');
  const { view: allMenu } = useMenu();
  const bars = useRpc<BarsInfo>('bars.get');
  const [bar, setBar] = useBarChoice();
  const barOk = !bar || !!bars.data?.bars.includes(bar);
  const shownBar = barOk ? bar : '';
  const auto = useRpc<AutoDeckList>('study.auto', { bar: shownBar }, [shownBar]);
  // The bar filter: items served at that bar (nothing listed: every bar).
  const menu = useMemo(() => {
    if (!allMenu || !shownBar || !bars.data) return allMenu;
    const at = (id: string) => { const l = bars.data!.items[id] || []; return !l.length || l.includes(shownBar); };
    return { ...allMenu, items: allMenu.items.filter((it) => at(it.id)) };
  }, [allMenu, shownBar, bars.data]);
  const got = useRpc<FlashProgress>('training.flashcards.get');
  const ingGot = useRpc<IngredientDecks>('decks.ingredients');
  const [ingMine, setIng] = useState<IngredientDecks | null>(null);
  const ing = ingMine ?? ingGot.data;
  const decks = useRpc<DeckList>('decks.list');
  const [mine, setProgress] = useState<FlashProgress | null>(null); // the latest answer to a mark, over what was loaded
  const progress = mine ?? got.data;
  const [cat, setCat] = useState('');
  const [field, setField] = useState<Field>('description');

  const mark = async (itemId: string, status: 'mastered' | 'practice') => {
    setProgress((cur) => { const p = cur ?? got.data; return p && {
      ...p,
      mastered: status === 'mastered' ? [...p.mastered.filter((x) => x !== itemId), itemId] : p.mastered.filter((x) => x !== itemId),
      practice: status === 'practice' ? [...p.practice.filter((x) => x !== itemId), itemId] : p.practice.filter((x) => x !== itemId),
      marks: { ...p.marks, [itemId]: { status, from: 'card' } },
    }; });
    try { setProgress(await client.call<FlashProgress>('training.flashcards.mark', { itemId, status })); } catch (e) { toast(errorText(e), 'bad'); }
  };
  const reset = async () => {
    try { setProgress(await client.call<FlashProgress>('training.flashcards.reset', {})); toast(t('study.resetDone')); } catch (e) { toast(errorText(e), 'bad'); }
  };

  const markWhatsIn = async (key: string, status: CardStatus) => {
    setIng((cur) => { const d = cur ?? ingGot.data; return d && { ...d, marks: { ...d.marks, [key]: status } }; });
    try {
      const r = await client.call<{ marks: Record<string, CardStatus> }>('decks.mark', { deckId: 'ingredients', cardId: key, status });
      setIng((cur) => { const d = cur ?? ingGot.data; return d && { ...d, marks: r.marks }; });
    } catch (e) { toast(errorText(e), 'bad'); }
  };

  if (!menu) return <Screen title={t('study.title')} back bottomInset><Loading /></Screen>;
  return (
    <Screen title={t('study.title')} back bottomInset>
      <BarChips bars={bars.data?.bars || []} bar={shownBar} onPick={setBar} />
      <AutoDeckShelf list={auto.data} />
      <DeckShelf list={decks.data} />
      {mode !== 'allergens' && mode !== 'whatsin' && progress ? <ProgressCard p={progress} onReset={reset} /> : null}
      <Tabs value={mode} onChange={setMode} tabs={MODES.map((m) => ({ value: m, label: t(MODE_LABEL[m]), count: m === 'review' ? progress?.practice.length : undefined }))} />
      <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 8 }}>
        {[['', t('common.all')] as const, ...menu.categories.map((cg) => [cg, menu.cat(cg)] as const)].map(([v, label]) => (
          <CatChip key={v || 'all'} label={label} on={cat === v} onPress={() => setCat(cat === v && v ? '' : v)} />
        ))}
      </ScrollView>
      {mode === 'allergens' ? <AllergenList menu={menu} cat={cat} />
        : mode === 'whatsin' ? <WhatsIn key={`${cat}|${shownBar}`} ing={ing} menu={menu} cat={cat} onMark={markWhatsIn} />
          : <Deck key={`${mode}|${cat}|${field}|${shownBar}`} mode={mode} menu={menu} cat={cat} field={field} setField={setField} progress={progress} onMark={mark} ing={ing} />}
      <Txt v="tiny" tone="faint" style={{ textAlign: 'center', marginTop: 8 }}>{t('study.disclaimer')}</Txt>
    </Screen>
  );
}

function CatChip({ label, on, onPress }: { label: string; on: boolean; onPress: () => void }) {
  const c = useColors();
  return (
    <Pressable onPress={onPress} accessibilityRole="tab" accessibilityState={{ selected: on }}
      style={[styles.cat, { borderColor: on ? c.brand : c.border, backgroundColor: on ? c.brand : c.surface }]}>
      <Text style={{ color: on ? c.onBrand : c.text2, fontWeight: '700', fontSize: 14 }}>{label}</Text>
    </Pressable>
  );
}

function ProgressCard({ p, onReset }: { p: FlashProgress; onReset: () => void }) {
  const { t } = useI18n();
  const [sure, setSure] = useState(false);
  return (
    <Card style={{ gap: 10 }}>
      <Row gap={8} style={{ alignItems: 'flex-start' }}>
        <Stat n={String(p.mastered.length)} label={t('study.mastered')} sub={t('study.ofTotal', { total: p.total })} tone="ok" />
        <Stat n={String(p.practice.length)} label={t('study.needsPractice')} tone="warn" />
        <Stat n={p.quizPct == null ? '—' : `${p.quizPct}%`} label={t('study.quizScore')} tone="text" />
      </Row>
      {p.mastered.length + p.practice.length > 0 ? (
        <Button small kind={sure ? 'danger' : 'ghost'} icon={sure ? 'trash' : undefined} title={t('study.resetProgress')} style={{ alignSelf: 'flex-start' }}
          onPress={() => (sure ? (setSure(false), onReset()) : setSure(true))} />
      ) : null}
    </Card>
  );
}
function Stat({ n, label, sub, tone }: { n: string; label: string; sub?: string; tone: 'ok' | 'warn' | 'text' }) {
  return (
    <View style={{ flex: 1, minWidth: 0 }}>
      <Txt v="title" tone={tone}>{n}</Txt>
      <Txt v="tiny" tone="muted" bold>{label}</Txt>
      {sub ? <Txt v="tiny" tone="faint">{sub}</Txt> : null}
    </View>
  );
}

/** "What's in it?": an ingredient (or two) on the front, the items that have it on the back. */
function WhatsIn({ ing, menu, cat, onMark }: { ing: Ing; menu: MenuView; cat: string; onMark: (key: string, s: CardStatus) => void }) {
  const { t, tn } = useI18n();
  if (!ing) return <Loading />;
  const nameOf = (id: string, fallback: string) => menu.items.find((x) => x.id === id)?.name || fallback;
  const inCat = (id: string) => { const it = menu.items.find((x) => x.id === id); return !!it && (!cat || it.category === cat); };
  const cards = ing.whatsIn.filter((c) => c.items.some((x) => inCat(x.id))).map((c) => ({
    key: c.key, status: ing.marks[c.key] || null,
    front: <><Txt tone="muted" bold>{tn('study.whichHave', c.ingredients.length)}</Txt><Txt v="title" style={{ textAlign: 'center' }}>{c.ingredients.join(' + ')}</Txt></>,
    back: <Lines big lines={c.items.map((x) => nameOf(x.id, x.name))} />,
  }));
  return (
    <>
      <Txt v="small" tone="muted">{t('study.whatsInHelp')}</Txt>
      <CardPlayer cards={cards} onMark={onMark} emptyTitle={t('study.noIngredients')} />
    </>
  );
}

function Deck({ mode, menu, cat, field, setField, progress, onMark, ing }: {
  mode: Mode; menu: MenuView; cat: string; field: Field; setField: (f: Field) => void; progress: FlashProgress | null; onMark: (id: string, s: 'mastered' | 'practice') => void; ing: Ing;
}) {
  const { t, tn } = useI18n();
  const c = useColors();
  const [seed, setSeed] = useState(0);
  const [i, setI] = useState(0);
  const [open, setOpen] = useState(false);
  const f: Field | 'all' = mode === 'cards' ? field : mode === 'ingredients' ? 'ingredients' : 'all';
  const lines = (id: string) => ing?.items.find((x) => x.itemId === id)?.lines || [];
  // Menu order, or a shuffled order per Shuffle that stays put while marks change (a card leaving review doesn't reshuffle).
  const deck = useMemo(() => {
    const base = mode === 'review' ? reviewDeck(menu.items, progress, cat)
      : menu.items.filter((it) => !it.eightySixed && (!cat || it.category === cat) && (f !== 'photo' || it.photos.length) && (f !== 'ingredients' || lines(it.id).length));
    return seed ? [...base].sort((a, b) => shuffleKey(a.id, seed) - shuffleKey(b.id, seed)) : base;
  }, [menu, mode, cat, f, progress, seed, ing]); // eslint-disable-line react-hooks/exhaustive-deps
  const shuffle = () => { setSeed((s) => s + 1); setI(0); setOpen(false); };
  const step = (d: number) => { setOpen(false); setI((x) => Math.max(0, Math.min(deck.length, x + d))); };
  const touchX = useRef(0); // swipe left or right on the card to move
  const card = deck[i];
  const answer = (status: 'mastered' | 'practice' | null) => {
    if (!card) return;
    if (status) onMark(card.id, status);
    if (mode === 'review' && status === 'mastered') setOpen(false); else step(1); // in review, the next card moves into its place
  };

  const tools = (
    <View style={{ gap: 8 }}>
      {mode === 'cards' ? (
        <>
          <Txt v="tiny" tone="muted" bold style={{ textTransform: 'uppercase', letterSpacing: 0.6 }}>{t('study.backShows')}</Txt>
          <Chips single label={t('study.backShows')} value={[field]} onChange={(v) => { if (v[0]) setField(v[0]); }} options={FIELDS.map((x) => ({ value: x, label: t(FIELD_LABEL[x]) }))} />
        </>
      ) : null}
      <Button small kind="ghost" icon="shuffle" title={t('study.shuffle')} onPress={shuffle} style={{ alignSelf: 'flex-start' }} />
    </View>
  );
  if (mode === 'review' && progress && !deck.length && i === 0) {
    return <>{tools}<Card><Empty icon="check" title={t('study.reviewEmpty')} body={t('study.reviewEmptyBody')} /></Card></>;
  }
  if (!deck.length && !(mode === 'review' && i > 0)) {
    if (f === 'ingredients' && !ing) return <Loading />;
    return <>{tools}<Card><Empty icon="cards" title={f === 'photo' ? t('study.noPhotos') : f === 'ingredients' ? t('study.noIngredients') : t('menu.noItems')} /></Card></>;
  }
  if (!card) {
    return (
      <>{tools}
        <Card style={{ alignItems: 'center', gap: 12 }}>
          <Icon name="check" size={28} color={c.ok} />
          <Txt v="h3" style={{ textAlign: 'center' }}>{tn('study.deckDone', deck.length || i)}</Txt>
          <Button kind="primary" title={t('study.startAgain')} onPress={() => { setI(0); setOpen(false); }} />
        </Card>
      </>
    );
  }
  const st = progress?.marks?.[card.id];
  return (
    <>
      {tools}
      <View onTouchStart={(e) => { touchX.current = e.nativeEvent.pageX; }}
        onTouchEnd={(e) => { const dx = e.nativeEvent.pageX - touchX.current; if (Math.abs(dx) > 60) step(dx < 0 ? 1 : -1); }}
        style={[styles.card, { borderColor: open ? c.brand : c.border, backgroundColor: c.surface }]}>
        <Row gap={8} style={{ flexWrap: 'wrap' }}>
          <Txt v="tiny" tone="brand" bold style={{ textTransform: 'uppercase', letterSpacing: 0.6, flexShrink: 1 }}>{menu.cat(card.category)}</Txt>
          {st ? <Badge tone={st.status === 'mastered' ? 'ok' : 'warn'} text={st.status === 'mastered' ? t('study.mastered') : st.from === 'quiz' ? t('study.missedInQuiz') : t('study.needsPractice')} /> : null}
          <View style={{ flex: 1 }} />
          <Txt v="small" tone="muted">{t('study.count', { n: i + 1, total: deck.length })}</Txt>
        </Row>
        <View style={styles.front}>
          {mode === 'guest' ? (
            <>
              <Txt tone="muted" bold>{t('study.guestAsks')}</Txt>
              <Txt v="title" style={{ textAlign: 'center' }}>{t('study.guestQuestion', { item: card.name })}</Txt>
            </>
          ) : f === 'photo' ? (
            <>
              <TrainingPhoto id={card.photos[0]?.id} style={styles.photo} />
              {!open ? <Txt tone="muted" bold>{t('study.whichItem')}</Txt> : null}
            </>
          ) : <Txt v="title" style={{ textAlign: 'center' }}>{card.name}</Txt>}
        </View>
        {open ? (
          <View style={[styles.back, { backgroundColor: c.brandSoft }]}>
            {f === 'all' ? <FullDetail it={card} menu={menu} /> : <Back it={card} menu={menu} field={f} ing={ing} />}
          </View>
        ) : null}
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

function Nothing() { const { t } = useI18n(); return <Txt tone="muted" style={{ textAlign: 'center' }}>{t('study.nothingWritten')}</Txt>; }
function Allergens({ it, menu, left }: { it: Item; menu: MenuView; left?: boolean }) {
  const { t } = useI18n();
  return it.allergens.length
    ? <View style={[styles.badges, left && { justifyContent: 'flex-start' }]}>{it.allergens.map((a) => <Badge key={a} tone="bad" text={menu.allergenName(a)} />)}</View>
    : <Txt v="small" tone="muted" style={!left && { textAlign: 'center' }}>{t('menu.noMajorAllergens')}</Txt>;
}
function Dietary({ it, menu, left }: { it: Item; menu: MenuView; left?: boolean }) {
  const { t } = useI18n();
  return it.dietary.length
    ? <View style={[styles.badges, left && { justifyContent: 'flex-start' }]}>{it.dietary.map((d) => <Badge key={d} tone="ok" text={menu.diet(d)} />)}</View>
    : <Txt v="small" tone="muted" style={!left && { textAlign: 'center' }}>{t('study.noDietary')}</Txt>;
}
const hasSelling = (it: Item) => !!(it.selling?.notes || it.selling?.pairings);
/** Our selling notes, and what it pairs with. */
function Selling({ it, center }: { it: Item; center?: boolean }) {
  const { t } = useI18n();
  const align = center ? { textAlign: 'center' as const } : null;
  return (
    <View style={{ gap: 6 }}>
      {it.selling?.notes ? <Txt v={center ? 'h3' : 'body'} style={align}>{it.selling.notes}</Txt> : null}
      {it.selling?.pairings ? <Txt v="small" tone="muted" bold style={align}>{`${t('menu.pairings')}: ${it.selling.pairings}`}</Txt> : null}
    </View>
  );
}

function Back({ it, menu, field, ing }: { it: Item; menu: MenuView; field: Field; ing: Ing }) {
  const { t } = useI18n();
  const big = (s: string) => <Txt v="h2" style={{ textAlign: 'center' }}>{s}</Txt>;
  if (field === 'ingredients') {
    const row = ing?.items.find((x) => x.itemId === it.id);
    return row?.lines.length ? (
      <View style={{ gap: 6 }}>
        <Lines lines={row.lines} />
        {row.source === 'recipe' ? <Txt v="tiny" tone="faint" style={{ textAlign: 'center' }}>{t('study.fromRecipe')}</Txt> : null}
      </View>
    ) : <Nothing />;
  }
  if (field === 'photo') return <Txt v="title" style={{ textAlign: 'center' }}>{it.name}</Txt>;
  if (field === 'description') return it.description ? big(it.description) : <Nothing />;
  if (field === 'selling') return hasSelling(it) ? <Selling it={it} center /> : <Nothing />;
  if (field === 'cues') return it.keyIngredients.length ? big(it.keyIngredients.join(' · ')) : <Nothing />;
  if (field === 'price') return <Txt v="title" style={{ textAlign: 'center' }}>{it.price != null ? money(it.price) : t('study.noPrice')}</Txt>;
  if (field === 'allergens') return <Allergens it={it} menu={menu} />;
  return <Dietary it={it} menu={menu} />;
}

function FullDetail({ it, menu }: { it: Item; menu: MenuView }) {
  const { t } = useI18n();
  const rows: [MsgKey, ReactNode][] = [
    ['study.section', <Txt key="s">{menu.cat(it.category)}</Txt>],
    ['study.description', it.description ? <Txt key="d">{it.description}</Txt> : <NothingLeft key="d" />],
    ['study.selling', hasSelling(it) ? <Selling key="h" it={it} /> : <NothingLeft key="h" />],
    ['study.cues', it.keyIngredients.length ? <Txt key="c">{it.keyIngredients.join(' · ')}</Txt> : <NothingLeft key="c" />],
    ['menu.allergens', <Allergens key="a" it={it} menu={menu} left />],
    ['study.dietary', <Dietary key="t" it={it} menu={menu} left />],
    ['study.price', <Txt key="p">{it.price != null ? money(it.price) : t('study.noPrice')}</Txt>],
  ];
  return (
    <View style={{ gap: 10 }}>
      {rows.map(([k, v]) => (
        <View key={k} style={{ gap: 2 }}>
          <Txt v="tiny" tone="muted" bold style={{ textTransform: 'uppercase', letterSpacing: 0.6 }}>{t(k)}</Txt>
          {v}
        </View>
      ))}
    </View>
  );
}
function NothingLeft() { const { t } = useI18n(); return <Txt tone="muted">{t('study.nothingWritten')}</Txt>; }

function AllergenList({ menu, cat }: { menu: MenuView; cat: string }) {
  const { t } = useI18n();
  const c = useColors();
  const [q, setQ] = useState('');
  const words = norm(q).split(/\s+/).filter(Boolean);
  const shown = menu.items.filter((it) => {
    if (cat && it.category !== cat) return false;
    if (!words.length) return true;
    const hay = norm([it.name, it.raw.name, menu.cat(it.category), ...it.allergens.map(menu.allergenName), ...it.dietary.map(menu.diet), ...it.keyIngredients].join(' '));
    return words.every((w) => hay.includes(w));
  });
  return (
    <>
      <View style={[styles.search, { borderColor: c.border, backgroundColor: c.surface }]}>
        <Icon name="search" size={18} color={c.text3} />
        <TextInput value={q} onChangeText={setQ} placeholder={t('study.searchAllergens')} placeholderTextColor={c.text3} accessibilityLabel={t('study.searchAllergens')}
          style={[styles.searchInput, { color: c.text }]} autoCorrect={false} returnKeyType="search" clearButtonMode="while-editing" />
      </View>
      {!shown.length ? <Card><Empty icon="search" title={t('menu.nothingMatches')} /></Card> : null}
      {menu.categories.map((cg) => {
        const list = shown.filter((it) => it.category === cg);
        if (!list.length) return null;
        return (
          <View key={cg} style={{ gap: 8 }}>
            <Txt v="small" tone="muted" bold style={{ textTransform: 'uppercase', letterSpacing: 0.6 }}>{menu.cat(cg)}</Txt>
            <Card pad={false}>
              {list.map((it, k) => (
                <View key={it.id} style={[styles.row, k > 0 && { borderTopWidth: 1, borderTopColor: c.border }, it.eightySixed && { opacity: 0.7 }]}>
                  <Row gap={8} style={{ flexWrap: 'wrap' }}>
                    <Txt bold style={{ flexShrink: 1 }}>{it.name}</Txt>
                    {it.eightySixed ? <Badge tone="bad" text={t('menu.eightySixed')} /> : null}
                    {it.price != null ? <Txt v="small" tone="muted">{money(it.price)}</Txt> : null}
                  </Row>
                  <Allergens it={it} menu={menu} left />
                  {it.dietary.length ? <Dietary it={it} menu={menu} left /> : null}
                </View>
              ))}
            </Card>
          </View>
        );
      })}
    </>
  );
}

const styles = StyleSheet.create({
  cat: { minHeight: 44, paddingHorizontal: 14, borderRadius: 999, borderWidth: 1, justifyContent: 'center' },
  card: { minHeight: 280, borderWidth: 2, borderRadius: 20, padding: 16, gap: 12 },
  front: { flexGrow: 1, alignItems: 'center', justifyContent: 'center', gap: 8 },
  back: { borderRadius: 12, padding: 14 },
  photo: { width: '100%', aspectRatio: 4 / 3, borderRadius: 12 },
  badges: { flexDirection: 'row', flexWrap: 'wrap', gap: 6, justifyContent: 'center' },
  search: { flexDirection: 'row', alignItems: 'center', gap: 8, borderWidth: 1, borderRadius: 12, paddingHorizontal: 12, minHeight: 48 },
  searchInput: { flex: 1, fontSize: 16, minHeight: 46 },
  row: { padding: 14, gap: 8 },
});
