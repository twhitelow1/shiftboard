// Recipes (core/recipes.js): every food and beverage recipe, by section, with a search. Read-only on the phone:
// managers add and edit them on the website (web/src/pages/Recipes.jsx). Tap one for the recipe and its batch.
import { router } from 'expo-router';
import { useMemo, useState } from 'react';
import { View } from 'react-native';

import { Screen } from '@/components/Screen';
import { Button, Card, Empty, Field, ListRow, Loading, Segmented, SectionTitle, Txt } from '@/components/ui';
import { useI18n } from '@/i18n';
import { useRpc } from '@/lib/hooks';
import { pricesText } from '@/lib/recipes';

type RecipeSummary = { id: string; name: string; kind: 'beverage' | 'food'; section: string; prices: number[]; mark: string; glass: string; ingredients: number; batchable: boolean };
type RecipeList = { recipes: RecipeSummary[]; sections: Record<'beverage' | 'food', string[]>; canEdit: boolean };

const fold = (s: string) => s.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '');

export default function RecipesScreen() {
  const { t, tn } = useI18n();
  const [kind, setKind] = useState<'beverage' | 'food'>('beverage');
  const [q, setQ] = useState('');
  const list = useRpc<RecipeList>('recipes.list', {}, [], true, { cache: 'recipes' });
  const section = (s: string) => { const k = `recipes.sections.${s}`; const v = t(k as never); return v === k ? s : v; };
  const groups = useMemo(() => {
    const order = list.data?.sections?.[kind] || [];
    const by = new Map<string, RecipeSummary[]>();
    for (const r of list.data?.recipes || []) {
      if (r.kind !== kind || (q && !fold(r.name).includes(fold(q)))) continue;
      if (!by.has(r.section)) by.set(r.section, []);
      by.get(r.section)!.push(r);
    }
    return [...by.entries()].sort((a, b) => (order.indexOf(a[0]) + 1 || 99) - (order.indexOf(b[0]) + 1 || 99) || a[0].localeCompare(b[0]));
  }, [list.data, kind, q]);
  return (
    <Screen title={t('recipes.title')} back bottomInset onRefresh={list.reload}>
      <Segmented value={kind} onChange={setKind} options={[{ value: 'beverage', label: t('recipes.beverage') }, { value: 'food', label: t('recipes.food') }]} />
      <Field label={t('recipes.search')} value={q} onChangeText={setQ} autoCorrect={false} returnKeyType="search" />
      {!list.data ? (list.error ? <Empty icon="alert" title={t('common.networkError')}><Button title={t('common.retry')} onPress={list.reload} /></Empty> : <Loading />)
        : !groups.length ? <Card><Empty icon="book" title={t('recipes.none')} /></Card>
        : groups.map(([s, rs]) => (
          <View key={s} style={{ gap: 6 }}>
            <SectionTitle title={section(s)} />
            <Card pad={false} style={{ overflow: 'hidden' }}>
              {rs.map((r) => (
                <ListRow key={r.id} icon={r.kind === 'beverage' ? 'glass' : 'book'} title={`${r.mark ? `${r.mark} ` : ''}${r.name}`}
                  sub={[pricesText(r.prices), tn('recipes.nIngredients', r.ingredients), r.glass].filter(Boolean).join(' · ')}
                  onPress={() => router.push({ pathname: '/recipes/[id]', params: { id: r.id } })} />
              ))}
            </Card>
          </View>
        ))}
      <Txt v="small" tone="faint">{t('recipes.editOnWeb')}</Txt>
    </Screen>
  );
}
