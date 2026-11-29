// Inventory control on the phone (core/inventory.js; managers with inventory access, plan add-on): receive stock by
// taking a picture of the invoice (the AI reads it into a draft: server/inventory-routes.js), the drafts to check, and a
// quick count. Vendors, prices, mapping, the dashboard and the shopping list are on the website (web/src/pages/Inventory.jsx).
import { router } from 'expo-router';
import { View } from 'react-native';

import { Screen } from '@/components/Screen';
import { Badge, Button, Card, Empty, ListRow, Loading, Notice, SectionTitle, Txt } from '@/components/ui';
import { useI18n } from '@/i18n';
import { useAction, useRpc } from '@/lib/hooks';
import { pickPhotos } from '@/lib/photos';
import { useApp } from '@/lib/session';
import { APP_NAME } from '@/brand';

type InvoiceRow = { id: string; status: 'draft' | 'received'; vendorName: string; number: string; date: string; totalCents: number | null; lines: number };
type Dash = { flagged: number; runningOut: { productId: string; name: string; daysLeft: number | null }[]; concerns: { en: string; es: string }[] };
const usd = (c: number | null | undefined) => (c == null ? '—' : `$${(c / 100).toFixed(2)}`);

export default function InventoryScreen() {
  const { t, lang } = useI18n();
  const { client } = useApp();
  const [run, busy] = useAction();
  const list = useRpc<{ invoices: InvoiceRow[] }>('inventory.invoices.list', {});
  const dash = useRpc<Dash>('inventory.dashboard.get', {});
  const take = async (source: 'camera' | 'library') => {
    const r = await pickPhotos(source, 1, { title: t('inventory.allowTitle'), why: t('inventory.cameraWhy', { app: APP_NAME }), allow: t('inventory.allow'), cancel: t('common.cancel') }, { maxSide: 2000, maxBytes: 1_100_000 });
    if (!('photos' in r) || !r.photos.length) return;
    const p = r.photos[0];
    const out = await run(() => client.post<{ invoice: { id: string } }>('/api/inventory/read', { kind: 'invoice', file: { name: 'invoice.jpg', mediaType: 'image/jpeg', data: p.dataUrl.replace(/^data:[^,]*,/, '') } }, { timeoutMs: 60_000 }), t('inventory.read'));
    if (out?.invoice?.id) router.push({ pathname: '/inventory-invoice', params: { id: out.invoice.id } });
  };
  const drafts = (list.data?.invoices || []).filter((x) => x.status === 'draft');
  const done = (list.data?.invoices || []).filter((x) => x.status === 'received').slice(0, 8);
  return (
    <Screen title={t('inventory.title')} back bottomInset onRefresh={() => { list.reload(); dash.reload(); }}>
      <Card>
        <Txt v="h3">{t('inventory.receiveTitle')}</Txt>
        <Txt tone="muted">{t('inventory.receiveHelp')}</Txt>
        <View style={{ gap: 8, marginTop: 10 }}>
          <Button title={busy ? t('inventory.reading') : t('inventory.takePhoto')} icon="camera" kind="primary" block busy={busy} onPress={() => take('camera')} />
          <Button title={t('inventory.fromLibrary')} icon="image" block disabled={busy} onPress={() => take('library')} />
        </View>
        <Txt v="small" tone="faint" style={{ marginTop: 8 }}>{t('inventory.privacy')}</Txt>
      </Card>
      <Button title={t('inventory.quickCount')} icon="check" block onPress={() => router.push('/inventory-count')} />
      {dash.data && (dash.data.concerns.length > 0 ? (
        <Notice tone="warn" text={dash.data.concerns.slice(0, 3).map((c) => (lang === 'es' ? c.es : c.en)).join('\n')} />
      ) : null)}
      {!list.data ? <Loading /> : (
        <>
          {drafts.length > 0 && <SectionTitle title={t('inventory.drafts')} />}
          {drafts.length > 0 && (
            <Card pad={false} style={{ overflow: 'hidden' }}>
              {drafts.map((x) => <ListRow key={x.id} icon="file" title={`${x.vendorName || t('inventory.unknownVendor')} ${x.number ? `#${x.number}` : ''}`} sub={`${x.date || ''} · ${usd(x.totalCents)}`} right={<Badge tone="warn" text={t('inventory.draft')} />} onPress={() => router.push({ pathname: '/inventory-invoice', params: { id: x.id } })} />)}
            </Card>
          )}
          <SectionTitle title={t('inventory.received')} />
          {done.length ? (
            <Card pad={false} style={{ overflow: 'hidden' }}>
              {done.map((x) => <ListRow key={x.id} icon="check" title={`${x.vendorName} ${x.number ? `#${x.number}` : ''}`} sub={`${x.date} · ${usd(x.totalCents)}`} onPress={() => router.push({ pathname: '/inventory-invoice', params: { id: x.id } })} />)}
            </Card>
          ) : <Card><Empty icon="file" title={t('inventory.noInvoices')} /></Card>}
        </>
      )}
      <Txt v="small" tone="faint">{t('inventory.moreOnWeb')}</Txt>
    </Screen>
  );
}
