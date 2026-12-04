/**
 * Web: where the browser has no BarcodeDetector (iOS Safari, Firefox, desktop Chrome on Windows/Linux) expo-camera
 * reads barcodes with the barcode-detector polyfill, whose ZXing WebAssembly would come from a public CDN. It is
 * loaded from this site instead: scripts/copy-zxing-wasm.js copies the matching file into public/ at install, and the
 * web build checks it is in dist/.
 *
 * There is one copy of barcode-detector (expo-camera's, ^3.0.0): its entry points share one ZXing module, so the
 * override set here, and the module loaded here, are the ones expo-camera's detector uses.
 */
export const zxingOverrides = {
  locateFile: (path: string, prefix: string) => (path.endsWith(".wasm") ? `/${path}` : prefix + path),
};

/** Resolves once barcodes can be read: the browser's own reader, or the polyfill's wasm fetched and compiled.
 * Rejects when the wasm can't load (missing file, blocked by the CSP): the screen then falls back to Capture. */
export async function prepareBarcodeReader(): Promise<void> {
  if ("BarcodeDetector" in globalThis) return; // expo-camera uses the browser's own reader
  const { prepareZXingModule } = await import("barcode-detector/ponyfill");
  await prepareZXingModule({ overrides: zxingOverrides, fireImmediately: true });
}
