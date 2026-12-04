/**
 * Web: where the browser has no BarcodeDetector (iOS Safari, Firefox, desktop Chrome on Windows/Linux) expo-camera
 * reads barcodes with the barcode-detector polyfill, whose ZXing WebAssembly would come from a public CDN. It is
 * loaded from this site instead: scripts/copy-zxing-wasm.js copies the matching file into public/ at install.
 */
export const zxingOverrides = {
  locateFile: (path: string, prefix: string) => (path.endsWith(".wasm") ? `/${path}` : prefix + path),
};

export function selfHostZxing() {
  if ("BarcodeDetector" in globalThis) return; // expo-camera uses the browser's own reader
  import("barcode-detector/ponyfill")
    .then(({ prepareZXingModule }) => prepareZXingModule({ overrides: zxingOverrides }))
    .catch(() => {}); // the live camera still shows; Capture still works
}
