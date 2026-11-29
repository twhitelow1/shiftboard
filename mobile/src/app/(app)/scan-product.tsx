// Scan a bottle: point the camera at its barcode (or type the digits), and it comes back from the library (it's here
// already: open it, add it to a list, report it 86) or from the barcode databases (server/upc/ on the server: Go-UPC,
// UPCitemdb, Open Food Facts), as a form ready to save with its name, brand, category, size and picture. The picture
// comes from our server (/api/stock/upc-image/<code>), never from the provider's site.
// The camera is expo-camera's scanner (components/BarcodeCamera.tsx); in the browser version (/app) people type the code.
import { Image } from 'expo-image';
import { router } from 'expo-router';
import { useState } from 'react';
import { StyleSheet, Switch, View } from 'react-native';

import { BarcodeCamera, CAN_SCAN } from '@/components/BarcodeCamera';
import { Screen } from '@/components/Screen';
import { StockPhoto } from '@/components/StockPhoto';
import { Button, Card, Chips, Field, Notice, Txt, useColors, useToast } from '@/components/ui';
import { useI18n, type MsgKey } from '@/i18n';
import { useErrorText, useRpc } from '@/lib/hooks';
import { useApp } from '@/lib/session';
import { catName, validBarcode, type Catalog, type Product, type UpcLookup } from '@/lib/stock';

interface Form { name: string; brand: string; category: string[]; size: string; unit: string[]; supplier: string; location: string; useImage: boolean }

export default function ScanProduct() {
  const { t, lang } = useI18n();
  const c = useColors();
  const toast = useToast();
  const errorText = useErrorText();
  const { client, bump, server, token } = useApp();
  const cat = useRpc<Catalog>('products.list', {}, [], true, { cache: 'products' });
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [r, setR] = useState<(UpcLookup & { failed?: boolean }) | null>(null);
  const [f, setF] = useState<Form | null>(null);
  const blank = (p?: UpcLookup['product']): Form => ({
    name: p?.name || '', brand: p?.brand || '', category: p?.libraryCategory ? [p.libraryCategory] : [], size: p?.size || '', unit: ['bottle'], supplier: '', location: '', useImage: !!p?.imageUrl,
  });

  const look = async (raw: string) => {
    const digits = String(raw || '').replace(/\D/g, '');
    setCode(digits);
    if (!validBarcode(digits)) { toast(t('scan.badCode'), 'bad'); return; }
    setBusy(true);
    try {
      const out = await client.call<UpcLookup>('products.lookupUpc', { code: digits });
      setR(out);
      setF(blank(out.product));
    } catch (e) {
      toast(errorText(e), 'bad');
      setR({ code: digits, found: false, product: null, existing: null, existingBy: null, source: '', remainingToday: 0, failed: true });
      setF(blank());
    } finally { setBusy(false); }
  };
  const save = async (attachTo?: string) => {
    if (!r || !f) return;
    setBusy(true);
    try {
      const args = attachTo ? { code: r.code, attachTo } : {
        code: r.code, name: f.name, brand: f.brand, size: f.size, supplier: f.supplier, location: f.location, useImage: f.useImage,
        ...(f.category[0] ? { category: f.category[0] } : {}), ...(f.unit[0] ? { unit: f.unit[0] } : {}),
      };
      const out = await client.call<{ product: Product; created: boolean; attached?: boolean }>('products.addFromScan', args);
      toast(t(out.created ? 'scan.added' : out.attached ? 'scan.attached' : 'scan.alreadyThere', { name: out.product.name }));
      bump();
      router.replace({ pathname: '/product', params: { id: out.product.id } });
    } catch (e) {
      toast(errorText(e), 'bad');
    } finally { setBusy(false); }
  };
  const again = () => { setR(null); setF(null); setCode(''); };
  const mine = r?.existing && r.existingBy === 'upc' ? r.existing : null;
  const cats = cat.data?.categories || [];

  return (
    <Screen title={t('scan.title')} back bottomInset>
      {!r ? (
        <>
          <Txt v="small" tone="muted">{CAN_SCAN ? t('scan.sub') : t('scan.subWeb')}</Txt>
          {CAN_SCAN ? <BarcodeCamera onCode={look} paused={busy} /> : null}
          <Field label={t('scan.type')} value={code} onChangeText={(v) => setCode(v.replace(/[^\d\s-]/g, ''))} placeholder={t('scan.typePh')} keyboardType="number-pad"
            inputMode="numeric" maxLength={18} returnKeyType="search" onSubmitEditing={() => look(code)} help={t('scan.typeHelp')} />
          <Button kind="primary" icon="search" title={busy ? t('scan.looking') : t('scan.lookUp')} onPress={() => look(code)} busy={busy} disabled={!validBarcode(code)} block />
        </>
      ) : null}

      {mine ? (
        <>
          <Card style={{ gap: 12 }}>
            <View style={styles.row}>
              <StockPhoto product={mine} size={88} />
              <View style={{ flex: 1, gap: 2 }}>
                <Txt v="small" tone="ok" bold>{t('scan.inLibrary')}</Txt>
                <Txt v="h3">{mine.name}</Txt>
                <Txt v="small" tone="muted">{[mine.size, catName(cats, mine.category, lang), mine.location].filter(Boolean).join(' · ')}</Txt>
              </View>
            </View>
            <Txt v="tiny" tone="faint">{t('scan.code', { code: r!.code })}</Txt>
          </Card>
          <Button kind="primary" icon="right" title={t('scan.openIt')} onPress={() => router.replace({ pathname: '/product', params: { id: mine.id } })} block />
          <Button icon="send" title={t('scan.addToList')} onPress={() => router.push('/quick-list')} block />
          <Button icon="ban" title={t('scan.report86')} onPress={() => router.push('/report-86')} block />
          <Button kind="ghost" icon="barcode" title={t('scan.another')} onPress={again} block />
        </>
      ) : null}

      {r && !mine && f ? (
        <>
          <Notice tone={r.found ? 'ok' : 'brand'} icon={r.found ? 'check' : 'alert'}
            text={r.found ? t('scan.found', { source: t(`scan.src_${r.source}` as MsgKey) }) : r.failed ? t('scan.failed') : t('scan.notFound')} />
          <Txt v="tiny" tone="faint">{t('scan.code', { code: r.code })}</Txt>
          {r.existing && r.existingBy === 'name' ? (
            <Card style={{ gap: 10, backgroundColor: c.warnSoft, borderColor: c.warn }}>
              <Txt bold>{t('scan.isItThis')}</Txt>
              <View style={styles.row}>
                <StockPhoto product={r.existing} size={56} />
                <Txt bold style={{ flex: 1 }}>{r.existing.name}</Txt>
                <Button small kind="primary" title={t('scan.useThis')} onPress={() => save(r.existing!.id)} disabled={busy} />
              </View>
            </Card>
          ) : null}
          {r.product?.imageUrl ? (
            <View style={styles.row}>
              <View style={[styles.pic, { borderColor: c.border }]}>
                <Image source={{ uri: `${server}/api/stock/upc-image/${encodeURIComponent(r.code)}`, headers: token ? { Authorization: `Bearer ${token}` } : undefined }}
                  style={StyleSheet.absoluteFill} contentFit="contain" accessibilityIgnoresInvertColors />
              </View>
              <View style={[styles.row, { flex: 1 }]}>
                <Switch value={f.useImage} onValueChange={(v) => setF({ ...f, useImage: v })} accessibilityLabel={t('scan.usePicture')} />
                <Txt style={{ flex: 1 }}>{t('scan.usePicture')}</Txt>
              </View>
            </View>
          ) : null}
          <Field label={t('stock.productName')} value={f.name} onChangeText={(v) => setF({ ...f, name: v })} maxLength={80} />
          <Field label={t('scan.brand')} value={f.brand} onChangeText={(v) => setF({ ...f, brand: v })} maxLength={80} />
          {cat.data ? (
            <>
              <View style={{ gap: 6 }}>
                <Txt v="small" tone="muted" bold>{t('stock.category')}</Txt>
                <Chips single options={cats.map((x) => ({ value: x.id, label: catName(cats, x.id, lang) }))} value={f.category} onChange={(v) => setF({ ...f, category: v })} label={t('stock.category')} />
              </View>
              <View style={{ gap: 6 }}>
                <Txt v="small" tone="muted" bold>{t('stock.unit')}</Txt>
                <Chips single options={cat.data.units.map((u) => ({ value: u.id, label: lang === 'es' ? u.es : u.en }))} value={f.unit} onChange={(v) => setF({ ...f, unit: v })} label={t('stock.unit')} />
              </View>
            </>
          ) : null}
          <Field label={t('stock.size')} value={f.size} onChangeText={(v) => setF({ ...f, size: v })} maxLength={30} />
          <Field label={t('stock.supplier')} value={f.supplier} onChangeText={(v) => setF({ ...f, supplier: v })} maxLength={80} />
          <Field label={t('stock.location')} value={f.location} onChangeText={(v) => setF({ ...f, location: v })} placeholder={t('stock.locationPh')} maxLength={80} />
          {r.product?.abv ? <Txt v="small" tone="muted">{t('scan.abv', { abv: r.product.abv })}</Txt> : null}
          <Button kind="primary" icon="check" title={t('scan.save')} onPress={() => save()} busy={busy} disabled={!f.name.trim()} block />
          <Button kind="ghost" icon="barcode" title={t('scan.another')} onPress={again} block />
        </>
      ) : null}
    </Screen>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: 'row', alignItems: 'center', gap: 10, flexWrap: 'wrap' },
  pic: { width: 112, height: 112, borderRadius: 14, borderWidth: 1, overflow: 'hidden', backgroundColor: '#fff' },
});
