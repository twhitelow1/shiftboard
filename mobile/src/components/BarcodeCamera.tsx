// The camera reading barcodes (expo-camera's own scanner: EAN-13, EAN-8, UPC-A, UPC-E), for scan to add
// (app/(app)/scan-product.tsx). Asks for the camera the first time; each code is reported once.
// The browser version (/app) has no camera scanner: BarcodeCamera.web.tsx, so people type the digits there.
import { CameraView, useCameraPermissions } from 'expo-camera';
import { useRef } from 'react';
import { StyleSheet, View } from 'react-native';

import { Button, Txt } from '@/components/ui';
import { useI18n } from '@/i18n';

export const CAN_SCAN = true;

export function BarcodeCamera({ onCode, paused = false }: { onCode: (code: string) => void; paused?: boolean }) {
  const { t } = useI18n();
  const [perm, ask] = useCameraPermissions();
  const last = useRef('');
  if (!perm) return <View style={[styles.box, styles.center]}><Txt style={styles.light}>{t('scan.camStarting')}</Txt></View>;
  if (!perm.granted) {
    return (
      <View style={[styles.box, styles.center, { gap: 12, padding: 16 }]}>
        <Txt style={styles.light}>{perm.canAskAgain ? t('scan.camWhy') : t('scan.camDenied')}</Txt>
        {perm.canAskAgain ? <Button kind="primary" icon="camera" title={t('scan.allowCamera')} onPress={ask} /> : null}
      </View>
    );
  }
  return (
    <View style={styles.box}>
      <CameraView style={StyleSheet.absoluteFill} facing="back" active={!paused}
        barcodeScannerSettings={{ barcodeTypes: ['ean13', 'ean8', 'upc_a', 'upc_e'] }}
        onBarcodeScanned={paused ? undefined : ({ data }) => {
          const code = String(data || '').replace(/\D/g, '');
          if (!code || code === last.current) return;
          last.current = code;
          onCode(code);
        }} />
      <View pointerEvents="none" style={styles.aim} />
    </View>
  );
}

const styles = StyleSheet.create({
  box: { width: '100%', aspectRatio: 4 / 3, borderRadius: 16, overflow: 'hidden', backgroundColor: '#0f172a' },
  center: { alignItems: 'center', justifyContent: 'center' },
  light: { color: '#e2e8f0', textAlign: 'center' },
  aim: { position: 'absolute', left: '12%', right: '12%', top: '36%', bottom: '36%', borderWidth: 2, borderColor: 'rgba(255,255,255,0.85)', borderRadius: 12 },
});
