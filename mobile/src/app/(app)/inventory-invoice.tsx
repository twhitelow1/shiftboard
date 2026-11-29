// One invoice on the phone (core/inventory.js): what the AI read, each line's product match, the checks (line math, the
// total, a duplicate invoice number), and Receive. A line nothing matches can be added as a new product or skipped here;
// picking another library product is on the website.
import { router, useLocalSearchParams } from 'expo-router';
import { useEffect, useState } from 'react';
import { View } from 'react-native';

import { Screen } from '@/components/Screen';
import { Badge, Button, Card, Chips, Empty, Loading, Row, Txt } from '@/components/ui';
import { useI18n } from '@/i18n';
import { useAction, useRpc } from '@/lib/hooks';
import { useApp } from '@/lib/session';

type Line = { id: string; description: string; sku: string; qty: number | null; uom: 'case' | 'unit'; pack: string; unitCostCents: number | null; extendedCents: number | null;
  productId: string | null; productName: string; unknown: boolean; create?: boolean; skip?: boolean; candidates?: { productId: string; name: string }[] };
type Invoice = { id: string; status: 'draft' | 'received'; vendorName: string; number: string; date: string; totalCents: number | null; lines: Line[]; newVendor?: boolean;
  checks: { linesOk?: boolean; totalOk?: boolean | null; unknown?: number; duplicateOf?: { date: string; receivedAt?: string } | null; orderId?: string | null } | null };
const usd = (c: number | null | undefined) => (c == null ? '—' : `$${(c / 100).toFixed(2)}`);

export default function InventoryInvoice() {
  const { t } = useI18n();
  const { client } = useApp();
  const { id } = useLocalSearchParams<{ id: string }>();
  const res = useRpc<Invoice>('inventory.invoice.get', { id });
  const [inv, setInv] = useState<Invoice | null>(null);
  const [run, busy] = useAction();
  useEffect(() => { if (res.data) setInv(res.data); }, [res.data]);
  if (!inv) return <Screen title={t('inventory.invoice')} back>{res.error ? <Empty icon="alert" title={t('common.networkError')} /> : <Loading />}</Screen>;
  const draft = inv.status === 'draft';
  const c = inv.checks || {};
  const choose = (i: number, v: string) => setInv({ ...inv, lines: inv.lines.map((l, j) => (j !== i ? l : v === 'new' ? { ...l, create: true, skip: false, unknown: false } : v === 'skip' ? { ...l, skip: true, create: false, unknown: false } : { ...l, productId: v, productName: l.candidates?.find((x) => x.productId === v)?.name || '', create: false, skip: false, unknown: false })) });
  const open = inv.lines.filter((l) => l.unknown && !l.create && !l.skip).length;
  const receive = async (allowDuplicate = false) => {
    const r = await run(() => client.call<{ received: number }>('inventory.invoices.confirm', { id, invoice: { lines: inv.lines }, allowDuplicate }), (x) => t('inventory.receivedToast', { count: x.received }));
    if (r) router.back();
  };
  return (
    <Screen title={`${inv.vendorName || t('inventory.unknownVendor')}${inv.number ? ` #${inv.number}` : ''}`} back bottomInset onRefresh={res.reload}>
      <Card>
        <Txt tone="muted">{[inv.date, usd(inv.totalCents)].filter(Boolean).join(' · ')}</Txt>
        <Row style={{ flexWrap: 'wrap', marginTop: 8 }}>
          {inv.newVendor ? <Badge tone="warn" text={t('inventory.newVendor')} /> : null}
          <Badge tone={c.linesOk === false ? 'bad' : 'ok'} text={t(c.linesOk === false ? 'inventory.linesOff' : 'inventory.linesOk')} />
          {c.totalOk != null ? <Badge tone={c.totalOk ? 'ok' : 'bad'} text={t(c.totalOk ? 'inventory.totalOk' : 'inventory.totalOff')} /> : null}
          {c.duplicateOf ? <Badge tone="bad" text={t('inventory.duplicate')} /> : null}
          {c.orderId ? <Badge tone="brand" text={t('inventory.matchesOrder')} /> : null}
          {!draft ? <Badge tone="ok" text={t('inventory.receivedBadge')} /> : null}
        </Row>
      </Card>
      {inv.lines.map((l, i) => (
        <Card key={l.id} style={{ gap: 6, opacity: l.skip ? 0.55 : 1 }}>
          <Txt bold>{l.description}</Txt>
          <Txt v="small" tone="muted">{[`${l.qty ?? '?'} ${t(l.uom === 'case' ? 'inventory.cases' : 'inventory.units')}`, l.pack, usd(l.unitCostCents), usd(l.extendedCents)].filter(Boolean).join(' · ')}</Txt>
          {l.productId && !l.skip ? <Txt v="small" tone="ok">→ {l.productName}</Txt> : l.create ? <Txt v="small" tone="brand">{t('inventory.willAdd')}</Txt> : l.skip ? <Txt v="small" tone="faint">{t('inventory.skipped')}</Txt> : <Txt v="small" tone="bad">{t('inventory.noMatch')}</Txt>}
          {draft && (l.unknown || l.create || l.skip) ? (
            <Chips single value={[l.create ? 'new' : l.skip ? 'skip' : l.productId || ''].filter(Boolean)} onChange={(v: string[]) => v[0] && choose(i, v[0])}
              options={[...(l.candidates || []).slice(0, 3).map((x) => ({ value: x.productId, label: x.name })), { value: 'new', label: t('inventory.addNew') }, { value: 'skip', label: t('inventory.skip') }]} />
          ) : null}
        </Card>
      ))}
      {draft ? (
        <View style={{ gap: 8 }}>
          {open ? <Txt tone="warn">{t('inventory.openLines', { count: open })}</Txt> : null}
          {c.duplicateOf
            ? <Button title={t('inventory.receiveAnyway')} kind="danger" block busy={busy} disabled={!!open} onPress={() => receive(true)} />
            : <Button title={t('inventory.receiveStock')} icon="check" kind="primary" block busy={busy} disabled={!!open} onPress={() => receive(false)} />}
        </View>
      ) : null}
    </Screen>
  );
}
