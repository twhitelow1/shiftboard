// A quick count on the phone (core/inventory.js inventory.counts.save): a location (back bar, liquor room), then each
// tracked product's bottles on hand, partial bottles in tenths (3.4). What's expected (last count + received − used per
// recipes) shows beside each one. Two locations counted the same day add up.
import { router } from 'expo-router';
import { useMemo, useState } from 'react';
import { TextInput, View } from 'react-native';

import { Screen } from '@/components/Screen';
import { Button, Card, Empty, Field, Loading, Txt, useColors } from '@/components/ui';
import { useI18n } from '@/i18n';
import { useAction, useRpc } from '@/lib/hooks';
import { useApp } from '@/lib/session';

type Row = { productId: string; name: string; size: string; category: string; expectedUnits: number | null; lastCount: { date: string; units: number } | null };
const fold = (s: string) => s.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '');

export default function InventoryCount() {
  const { t } = useI18n();
  const c = useColors();
  const { client } = useApp();
  const status = useRpc<{ date: string; products: Row[] }>('inventory.status.get', {});
  const [location, setLocation] = useState('');
  const [q, setQ] = useState('');
  const [counts, setCounts] = useState<Record<string, string>>({});
  const [run, busy] = useAction();
  const rows = useMemo(() => (status.data?.products || []).filter((p) => !q || fold(p.name).includes(fold(q))), [status.data, q]);
  const filled = Object.entries(counts).filter(([, v]) => v.trim() !== '' && !Number.isNaN(Number(v)));
  const save = async () => {
    const r = await run(() => client.call<{ saved: number }>('inventory.counts.save', { location, source: 'app', rows: filled.map(([productId, units]) => ({ productId, units: Number(units) })) }), (x) => t('inventory.countSaved', { count: x.saved }));
    if (r) router.back();
  };
  return (
    <Screen title={t('inventory.quickCount')} back bottomInset onRefresh={status.reload}>
      <Txt tone="muted">{t('inventory.quickCountHelp')}</Txt>
      <Field label={t('inventory.location')} value={location} onChangeText={setLocation} placeholder={t('inventory.locationPlaceholder')} />
      <Field label={t('inventory.search')} value={q} onChangeText={setQ} autoCorrect={false} />
      {!status.data ? <Loading /> : !rows.length ? <Card><Empty icon="check" title={t('inventory.nothingTracked')} /></Card> : (
        <Card pad={false} style={{ overflow: 'hidden' }}>
          {rows.map((p) => (
            <View key={p.productId} style={{ flexDirection: 'row', alignItems: 'center', gap: 10, paddingHorizontal: 14, paddingVertical: 10, borderBottomWidth: 1, borderBottomColor: c.border }}>
              <View style={{ flex: 1 }}>
                <Txt bold>{p.name}</Txt>
                <Txt v="small" tone="muted">{[p.size, p.expectedUnits != null ? t('inventory.expected', { n: String(p.expectedUnits) }) : ''].filter(Boolean).join(' · ')}</Txt>
              </View>
              <TextInput value={counts[p.productId] ?? ''} onChangeText={(v) => setCounts({ ...counts, [p.productId]: v.replace(',', '.').replace(/[^0-9.]/g, '') })} keyboardType="decimal-pad" placeholder="0.0"
                accessibilityLabel={p.name} placeholderTextColor={c.text3}
                style={{ width: 76, height: 44, borderWidth: 1, borderColor: c.border, borderRadius: 10, textAlign: 'right', paddingHorizontal: 10, fontSize: 17, color: c.text, backgroundColor: c.surface }} />
            </View>
          ))}
        </Card>
      )}
      <Button title={t('inventory.saveCount', { count: filled.length })} icon="check" kind="primary" block busy={busy} disabled={!filled.length} onPress={save} />
    </Screen>
  );
}
