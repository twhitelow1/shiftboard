// The browser version of the app (/app) has no camera scanner: people type the barcode (scan-product.tsx shows the
// field). The website's own library (Stock → Products → Scan) has a camera scanner of its own.
export const CAN_SCAN = false;

export function BarcodeCamera(_: { onCode: (code: string) => void; paused?: boolean }) {
  return null;
}
