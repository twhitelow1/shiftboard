// One recipe: ingredients (with the house recipe each one uses), method, glass, garnish, notes, "Used in", and for a
// cocktail its batch: 1 L, 1.75 L, 3 L, a quart container filled full or a number of drinks, worked out by the server (recipes.batch, core/recipe-batch.js):
// spirits and liqueurs only, the same ratios, in ml and liters, what to pour per drink and the fresh ingredients to add.
import { router, useLocalSearchParams } from 'expo-router';
import { useState } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';

import { Screen } from '@/components/Screen';
import { Badge, Button, Card, Chips, Empty, Field, Loading, Notice, Row, Txt, useColors } from '@/components/ui';
import { useI18n } from '@/i18n';
import { useRpc } from '@/lib/hooks';
import { pricesText } from '@/lib/recipes';

type Ingredient = { id: string; amount: string; unit: string; name: string; note: string; recipe: { id: string; name: string } | null; inBatch: boolean; assumedOz: boolean };
type Recipe = {
  id: string; name: string; kind: string; section: string; prices: number[]; mark: string; glass: string; garnish: string; notes: string; yield: string; method: string[];
  ingredients: Ingredient[]; usedIn: { id: string; name: string }[]; batchable: boolean;
};
type BatchLine = { name: string; note: string; ml: number; liters: number };
type Batch = {
  mode: 'equal' | 'liters' | 'drinks'; drinks: number; lines: BatchLine[]; totalMl: number; totalLiters: number; perDrinkMl: number; perDrinkOz: number;
  fresh: { amount: string; unit: string; name: string; note: string }[]; warnings: { code: 'assumedOz' | 'noAmount' | 'notVolume'; name: string }[]; empty: boolean;
};

const amountOf = (i: { amount: string; unit: string }) => (i.unit === 'top' && !i.amount ? 'Top' : [i.amount, i.unit].filter(Boolean).join(' '));

export default function RecipeScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const { t } = useI18n();
  const c = useColors();
  const r = useRpc<Recipe>('recipes.get', { id }, [id]);
  if (!r.data) {
    return (
      <Screen title={t('recipes.title')} back bottomInset>
        {r.error ? <Card><Empty icon="search" title={t('recipes.notFound')}><Button title={t('common.retry')} onPress={r.reload} /></Empty></Card> : <Loading />}
      </Screen>
    );
  }
  const x = r.data;
  return (
    <Screen title={x.name} back bottomInset onRefresh={r.reload}>
      <View style={{ gap: 4 }}>
        <Txt v="title">{x.mark ? `${x.mark} ` : ''}{x.name}</Txt>
        <Row style={{ flexWrap: 'wrap' }} gap={6}>
          {x.prices.length ? <Badge tone="brand" text={pricesText(x.prices)} /> : null}
          {x.yield ? <Badge text={`${t('recipes.yield')}: ${x.yield}`} /> : null}
        </Row>
      </View>
      <Card style={{ gap: 4 }}>
        <Txt bold>{t('recipes.ingredients')}</Txt>
        {x.ingredients.map((i) => (
          <View key={i.id} style={[styles.ing, { borderColor: c.border }]}>
            <Txt bold style={styles.amt}>{amountOf(i)}</Txt>
            <View style={{ flex: 1, gap: 2 }}>
              {i.recipe ? (
                <Pressable onPress={() => router.push({ pathname: '/recipes/[id]', params: { id: i.recipe!.id } })} accessibilityRole="link" hitSlop={6}>
                  <Txt style={{ color: c.brand, textDecorationLine: 'underline' }}>{i.name}{i.note ? ` (${i.note})` : ''}</Txt>
                </Pressable>
              ) : <Txt>{i.name}{i.note ? ` (${i.note})` : ''}</Txt>}
              <Row gap={6} style={{ flexWrap: 'wrap' }}>
                {i.assumedOz ? <Badge tone="warn" text={t('recipes.assumedOz')} /> : null}
                {x.batchable && i.inBatch ? <Badge tone="ok" text={t('recipes.inBatch')} /> : null}
              </Row>
            </View>
          </View>
        ))}
      </Card>
      {x.method.length ? (
        <Card style={{ gap: 6 }}>
          <Txt bold>{t('recipes.method')}</Txt>
          {x.method.map((s, n) => <Txt key={n}>{n + 1}. {s}</Txt>)}
        </Card>
      ) : null}
      {x.glass || x.garnish || x.notes || x.usedIn.length ? (
        <Card style={{ gap: 8 }}>
          {x.glass ? <Fact label={t('recipes.glass')} text={x.glass} /> : null}
          {x.garnish ? <Fact label={t('recipes.garnish')} text={x.garnish} /> : null}
          {x.notes ? <Fact label={t('recipes.notes')} text={x.notes} /> : null}
          {x.usedIn.length ? <Fact label={t('recipes.usedIn')} text={x.usedIn.map((u) => u.name).join(', ')} /> : null}
        </Card>
      ) : null}
      {x.batchable ? <BatchCard id={x.id} /> : null}
    </Screen>
  );
}

function Fact({ label, text }: { label: string; text: string }) {
  return <View style={{ gap: 2 }}><Txt v="small" tone="muted" bold>{label}</Txt><Txt>{text}</Txt></View>;
}

function BatchCard({ id }: { id: string }) {
  const { t, lang } = useI18n();
  const c = useColors();
  const [size, setSize] = useState<string>('equal'); // default: every oz becomes 1 L
  const [drinks, setDrinks] = useState('10');
  const args = size === 'equal' ? { id, equal: true } : size === 'drinks' ? { id, drinks: Math.max(1, Math.min(5000, Math.round(Number(drinks) || 1))) } : size === 'quart' ? { id, quart: true } : { id, liters: Number(size) };
  const b = useRpc<Batch>('recipes.batch', args, [JSON.stringify(args)]);
  const n = (v: number) => String(v).replace('.', lang === 'es' ? ',' : '.');
  return (
    <Card style={{ gap: 10, borderTopWidth: 4, borderTopColor: c.brand }}>
      <Txt bold>{t('recipes.batch')}</Txt>
      <Txt v="small" tone="faint">{t('recipes.batchHelp')}</Txt>
      <Chips single value={[size]} onChange={(v) => v[0] && setSize(v[0])} label={t('recipes.batch')}
        options={[{ value: 'equal', label: t('recipes.byEqual') }, { value: '1', label: `${n(1)} L` }, { value: '1.75', label: `${n(1.75)} L` }, { value: '3', label: `${n(3)} L` }, { value: 'quart', label: t('recipes.quart') }, { value: 'drinks', label: t('recipes.drinks') }]} />
      {size === 'drinks' ? <Field label={t('recipes.drinks')} value={drinks} onChangeText={setDrinks} keyboardType="number-pad" /> : null}
      {!b.data ? <Loading /> : b.data.empty ? <Notice tone="brand" text={t('recipes.nothingToBatch')} /> : (
        <View style={{ gap: 6 }}>
          <Txt v="small" tone="muted">{(b.data.mode !== 'drinks' ? t('recipes.makes', { count: n(b.data.drinks), liters: `${n(b.data.totalLiters)} L` }) : t('recipes.forDrinks', { count: b.data.drinks, liters: `${n(b.data.totalLiters)} L` }))}</Txt>
          {size === 'quart' ? <Txt v="small" tone="muted">{t('recipes.quartFull')}</Txt> : null}
          {b.data.lines.map((l) => (
            <View key={l.name} style={[styles.line, { borderColor: c.border }]}>
              <Txt style={{ flex: 1 }}>{l.name}</Txt>
              <Txt bold>{l.ml.toLocaleString(lang)} ml</Txt>
              <Txt tone="muted" style={{ width: 64, textAlign: 'right' }}>{n(l.liters)} L</Txt>
            </View>
          ))}
          <View style={styles.line}>
            <Txt bold style={{ flex: 1 }}>{t('recipes.total')}</Txt>
            <Txt bold>{b.data.totalMl.toLocaleString(lang)} ml</Txt>
            <Txt bold style={{ width: 64, textAlign: 'right' }}>{n(b.data.totalLiters)} L</Txt>
          </View>
          <Txt bold>{t('recipes.perDrink', { ml: b.data.perDrinkMl, oz: n(b.data.perDrinkOz) })}</Txt>
          {b.data.fresh.length ? (
            <View style={{ gap: 2 }}>
              <Txt v="small" tone="muted">{t('recipes.thenAdd')}</Txt>
              {b.data.fresh.map((f, k) => <Txt key={k}>• {[amountOf(f), f.name].filter(Boolean).join(' ')}{f.note ? ` (${f.note})` : ''}</Txt>)}
            </View>
          ) : null}
        </View>
      )}
      {b.data?.warnings.map((w, k) => <Txt key={k} v="small" style={{ color: c.warn }}>{t(`recipes.w_${w.code}`, { name: w.name })}</Txt>)}
    </Card>
  );
}

const styles = StyleSheet.create({
  ing: { flexDirection: 'row', gap: 10, paddingVertical: 8, borderBottomWidth: StyleSheet.hairlineWidth },
  amt: { width: 72 },
  line: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingVertical: 6, borderBottomWidth: StyleSheet.hairlineWidth, borderColor: 'transparent' },
});
