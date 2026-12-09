// Bar training on the phone (core/bar-training.js), like the website's pages/TrainingAuto.jsx:
//   useBarChoice / BarChips  All bars | each bar at the top of Study (remembered on this phone)
//   AutoDeckShelf            the auto decks (study.auto): Food, Cocktails, Mocktails, per bar; one opens at /auto/[id]
//   SpecLines                a drink's spec in bar order: "1.5 oz Gin", the method, Glass, Garnish
//   AutoQuizzes              the auto quizzes, with Quantities | Ingredients | Mixed, how to answer and the other blanks
//   TypedAnswer              typing an amount, a name, or every line of a drink while taking a quiz
import { router } from 'expo-router';
import { useEffect, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';

import { Icon } from '@/components/Icon';
import { Badge, Button, Card, Chips, Row, Txt, useColors, useToast } from '@/components/ui';
import { useI18n, type MsgKey } from '@/i18n';
import { useErrorText, useRpc } from '@/lib/hooks';
import { useApp } from '@/lib/session';
import { getItem, setItem } from '@/lib/storage';
import type { Attempt, AttemptQuestion, AutoDeckList, AutoQuizList, AutoQuizRow, SpecView } from '@/lib/types';

/** A spec line as the bar writes it: ".5 oz Pear liqueur, muddled" (amounts come formatted from the server). */
export const specLine = (l: { amount: string; unit: string; name: string; note?: string }) =>
  [[l.amount, l.unit].filter(Boolean).join(' '), l.name].filter(Boolean).join(' ') + (l.note ? `, ${l.note}` : '');

/** The bar picked for Study ('' = all bars), remembered on this phone. */
export function useBarChoice(): [string, (b: string) => void] {
  const [bar, setBar] = useState('');
  useEffect(() => { getItem('bar.study').then((v) => { if (v) setBar(v); }); }, []);
  return [bar, (b: string) => { setBar(b); setItem('bar.study', b || null).catch(() => {}); }];
}

export function BarChips({ bars, bar, onPick }: { bars: string[]; bar: string; onPick: (b: string) => void }) {
  const { t } = useI18n();
  const c = useColors();
  if (!bars.length) return null;
  return (
    <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 8 }} accessibilityLabel={t('bars.barFilter')}>
      {[['', t('bars.allBars')], ...bars.map((b) => [b, b])].map(([v, label]) => {
        const on = bar === v;
        return (
          <Pressable key={v || 'all'} onPress={() => onPick(on && v ? '' : v)} accessibilityRole="tab" accessibilityState={{ selected: on }}
            style={[styles.chip, { borderColor: on ? c.brand : c.border, backgroundColor: on ? c.brand : c.surface }]}>
            {!v ? <Icon name="glass" size={14} color={on ? c.onBrand : c.text2} /> : null}
            <Text style={{ color: on ? c.onBrand : c.text2, fontWeight: '700', fontSize: 14 }}>{label}</Text>
          </Pressable>
        );
      })}
    </ScrollView>
  );
}

export function AutoDeckShelf({ list }: { list: AutoDeckList | null }) {
  const { t, tn } = useI18n();
  const c = useColors();
  const shown = (list?.decks || []).filter((d) => !d.hidden);
  if (!shown.length) return null;
  return (
    <View style={{ gap: 8 }}>
      <Txt v="tiny" tone="muted" bold style={{ textTransform: 'uppercase', letterSpacing: 0.6 }}>{t('bars.autoDecks')}</Txt>
      {shown.map((d) => (
        <Pressable key={d.id} accessibilityRole="button" onPress={() => router.push({ pathname: '/auto/[id]', params: { id: d.id } })}
          style={({ pressed }) => [styles.tile, { borderColor: c.border, backgroundColor: pressed ? c.surface2 : c.surface }]}>
          <View style={{ flex: 1, gap: 4 }}>
            <Txt bold>{d.title}</Txt>
            <Txt v="tiny" tone="muted">{`${tn('bars.cards', d.cards)} · ${t('decks.known', { known: d.known, total: d.cards })}`}</Txt>
            {d.specs ? <Row gap={6}><Badge text={t('bars.specCards')} /></Row> : null}
          </View>
          <Icon name="right" size={16} color={c.text3} />
        </Pressable>
      ))}
    </View>
  );
}

export function SpecLines({ spec }: { spec: SpecView }) {
  const { t } = useI18n();
  const row = (k: MsgKey, v: string) => (
    <View style={{ gap: 2 }}>
      <Txt v="tiny" tone="muted" bold style={{ textTransform: 'uppercase', letterSpacing: 0.6 }}>{t(k)}</Txt>
      <Txt>{v}</Txt>
    </View>
  );
  return (
    <View style={{ gap: 10 }}>
      <View style={{ gap: 4 }}>{spec.lines.map((l) => <Txt key={l.id} bold>{specLine(l)}</Txt>)}</View>
      {spec.method.length ? row('bars.method', spec.method.join(' ')) : null}
      {spec.glass ? row('bars.glass', spec.glass) : null}
      {spec.garnish ? row('bars.garnish', spec.garnish) : null}
      {spec.source === 'item' ? <Txt v="tiny" tone="faint">{t('bars.specFrom')}</Txt> : null}
    </View>
  );
}

// ---------------------------------------------------------------- auto quizzes

type Opts = { mode: string; blank: string; extras: { glass: boolean; garnish: boolean; method: boolean } };
const DEFAULT_OPTS: Opts = { mode: 'typed', blank: 'amounts', extras: { glass: true, garnish: true, method: true } };
const BLANK_LABEL: Record<string, MsgKey> = { amounts: 'bars.blankAmounts', ingredients: 'bars.blankIngredients', mixed: 'bars.blankMixed' };
const BLANK_HELP: Record<string, MsgKey> = { amounts: 'bars.blankHelpAmounts', ingredients: 'bars.blankHelpIngredients', mixed: 'bars.blankHelpMixed' };
const MODE_LABEL: Record<string, MsgKey> = { typed: 'bars.modeTyped', choice: 'bars.modeChoice', mixed: 'bars.modeMixed', full: 'bars.modeFull' };
const EXTRA_LABEL: Record<string, MsgKey> = { glass: 'bars.extraGlass', garnish: 'bars.extraGarnish', method: 'bars.extraMethod' };

export function AutoQuizzes() {
  const { t, tn } = useI18n();
  const { client } = useApp();
  const toast = useToast();
  const errorText = useErrorText();
  const list = useRpc<AutoQuizList>('quiz.auto.list');
  const [open, setOpen] = useState<string | null>(null);
  const [o, setO] = useState<Opts>(DEFAULT_OPTS);
  const [busy, setBusy] = useState(false);
  useEffect(() => { getItem('bar.quizOpts').then((v) => { try { if (v) setO({ ...DEFAULT_OPTS, ...JSON.parse(v) }); } catch { /* old value */ } }); }, []);
  const set = (patch: Partial<Opts>) => setO((x) => { const n = { ...x, ...patch }; setItem('bar.quizOpts', JSON.stringify(n)).catch(() => {}); return n; });
  const start = async (q: AutoQuizRow) => {
    setBusy(true);
    try {
      const att = await client.call<Attempt>('quiz.auto.start', { id: q.id, ...(q.kind === 'spec' ? { mode: o.mode, blank: o.blank, extras: o.extras } : {}), fresh: true });
      router.push({ pathname: '/quiz/[id]', params: { id: att.id } });
    } catch (e) { toast(errorText(e), 'bad'); } finally { setBusy(false); }
  };
  if (!list.data?.quizzes.length) return null;
  return (
    <View style={{ gap: 10 }}>
      <Txt v="h3">{t('bars.autoQuizzes')}</Txt>
      <Txt v="small" tone="muted">{t('bars.autoQuizzesHelp')}</Txt>
      {list.data.quizzes.map((q) => (
        <Card key={q.id} style={{ gap: 8 }}>
          <Txt bold>{q.title}</Txt>
          <Txt v="small" tone="muted">{[q.kind === 'spec' ? tn('bars.drinks', q.count) : tn('bars.items', q.count), q.my.best != null ? t('bars.best', { pct: q.my.best }) : ''].filter(Boolean).join(' · ')}</Txt>
          {q.kind === 'spec' && open === q.id ? (
            <View style={{ gap: 8 }}>
              <Txt v="tiny" tone="muted" bold>{t('bars.blanks')}</Txt>
              <Chips single label={t('bars.blanks')} value={[o.blank]} onChange={(v) => { if (v[0]) set({ blank: v[0] }); }} options={['amounts', 'ingredients', 'mixed'].map((b) => ({ value: b, label: t(BLANK_LABEL[b]) }))} />
              <Txt v="tiny" tone="faint">{t(BLANK_HELP[o.blank] || 'bars.blankHelpAmounts')}</Txt>
              <Txt v="tiny" tone="muted" bold>{t('bars.answerAs')}</Txt>
              <Chips single label={t('bars.answerAs')} value={[o.mode]} onChange={(v) => { if (v[0]) set({ mode: v[0] }); }} options={['typed', 'choice', 'mixed', 'full'].map((m) => ({ value: m, label: t(MODE_LABEL[m]) }))} />
              {o.mode !== 'full' ? (
                <>
                  <Txt v="tiny" tone="muted" bold>{t('bars.alsoAsk')}</Txt>
                  <Chips label={t('bars.alsoAsk')} value={(Object.keys(o.extras) as (keyof Opts['extras'])[]).filter((k) => o.extras[k])}
                    onChange={(v) => set({ extras: { glass: v.includes('glass'), garnish: v.includes('garnish'), method: v.includes('method') } })}
                    options={['glass', 'garnish', 'method'].map((k) => ({ value: k as 'glass', label: t(EXTRA_LABEL[k]) }))} />
                </>
              ) : null}
              <Button kind="primary" icon="quiz" title={t('bars.start')} busy={busy} onPress={() => start(q)} />
            </View>
          ) : (
            <Row style={{ flexWrap: 'wrap' }}>
              {q.my.openAttemptId ? <Button title={t('quiz.continue')} onPress={() => router.push({ pathname: '/quiz/[id]', params: { id: q.my.openAttemptId! } })} style={{ flexGrow: 1 }} /> : null}
              <Button kind="primary" icon="quiz" title={t('bars.start')} busy={busy} onPress={() => (q.kind === 'spec' ? setOpen(q.id) : start(q))} style={{ flexGrow: 1 }} />
            </Row>
          )}
        </Card>
      ))}
    </View>
  );
}

/** Typing the answer: an amount with its unit, a name, or each line of a drink. */
export function TypedAnswer({ q, value, onChange, disabled }: { q: AttemptQuestion; value: string | Record<string, string> | undefined; onChange: (v: string | Record<string, string>) => void; disabled?: boolean }) {
  const { t } = useI18n();
  const c = useColors();
  const input = [styles.input, { borderColor: c.border, color: c.text, backgroundColor: c.surface }];
  if (q.input === 'lines') {
    const v = value && typeof value === 'object' ? value : {};
    return (
      <View style={{ gap: 8 }}>
        {(q.lines || []).map((l) => {
          const res = q.lineResults?.find((x) => x.id === l.id);
          const amountBlank = l.blank && l.field !== 'name';
          const box = (
            <TextInput value={res ? res.given : v[l.id] || ''} editable={!disabled && !res} onChangeText={(s) => onChange({ ...v, [l.id]: s })}
              keyboardType={amountBlank ? 'decimal-pad' : 'default'} autoCapitalize="none" autoCorrect={false}
              accessibilityLabel={amountBlank ? `${t('bars.typeAmount')}: ${l.name}` : t('bars.typeAnswer')}
              style={[...input, amountBlank ? { width: 72 } : { flex: 1 }, res && { borderColor: res.correct ? c.ok : c.bad }]} />
          );
          return (
            <View key={l.id} style={{ gap: 2 }}>
              <Row gap={8} style={{ alignItems: 'center' }}>
                {amountBlank ? box : <Txt bold>{l.amount}</Txt>}
                {l.unit ? <Txt tone="muted">{l.unit}</Txt> : null}
                {l.blank && l.field === 'name' ? box : <Txt style={{ flex: 1 }}>{l.name}{l.note ? `, ${l.note}` : ''}</Txt>}
              </Row>
              {res && !res.correct ? <Txt v="small" tone="bad">{t('bars.lineWrong', { answer: res.right })}</Txt> : null}
            </View>
          );
        })}
      </View>
    );
  }
  return (
    <Row gap={8} style={{ alignItems: 'center' }}>
      <TextInput value={typeof value === 'string' ? value : ''} editable={!disabled} onChangeText={onChange} autoCapitalize="none" autoCorrect={false}
        keyboardType={q.input === 'amount' ? 'decimal-pad' : 'default'} placeholder={q.input === 'amount' ? '1 1/2' : t('bars.typeAnswer')} placeholderTextColor={c.text3}
        accessibilityLabel={q.input === 'amount' ? t('bars.typeAmount') : t('bars.typeAnswer')} style={[...input, { flex: 1 }]} />
      {q.input === 'amount' && q.unit ? <Txt tone="muted" bold>{q.unit}</Txt> : null}
    </Row>
  );
}

const styles = StyleSheet.create({
  chip: { minHeight: 44, paddingHorizontal: 14, borderRadius: 999, borderWidth: 1, justifyContent: 'center', alignItems: 'center', flexDirection: 'row', gap: 6 },
  tile: { flexDirection: 'row', alignItems: 'center', gap: 10, borderWidth: 1, borderRadius: 12, padding: 12, minHeight: 48 },
  input: { minHeight: 48, borderWidth: 1, borderRadius: 10, paddingHorizontal: 12, fontSize: 17 },
});
