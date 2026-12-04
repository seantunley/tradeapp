/**
 * Web: the disc camera (WebDiscCamera.web.tsx) reads the PDF417 with ZXing, the barcode-detector ponyfill, whose
 * WebAssembly is loaded from this site rather than a public CDN: scripts/copy-zxing-wasm.js copies the matching file
 * into public/ at install, and the web build checks it is in dist/. ZXing is used even where the browser has its own
 * BarcodeDetector: Chrome on Android's misses dense PDF417, so it only gets a first, quick look.
 */
export const zxingOverrides = {
  locateFile: (path: string, prefix: string) => (path.endsWith(".wasm") ? `/${path}` : prefix + path),
};

/** What the camera reads with: `detect` an image, get back the barcodes' text. */
export type DiscReader = { name: "native" | "zxing"; detect: (img: CanvasImageSource) => Promise<{ rawValue: string }[]> };
let readers: DiscReader[] = [];

/** The readers, quick native one first: empty until prepareBarcodeReader has resolved. */
export const barcodeReaders = () => readers;

/** Resolves once barcodes can be read: ZXing's wasm fetched and compiled, plus the browser's own reader if it does
 * PDF417. Rejects when neither is there (the wasm blocked or missing, no native reader): Capture takes a photo. */
export async function prepareBarcodeReader(): Promise<void> {
  const found: DiscReader[] = [];
  const Native = (globalThis as any).BarcodeDetector;
  try {
    if (Native && (await Native.getSupportedFormats()).includes("pdf417")) {
      const native = new Native({ formats: ["pdf417"] });
      found.push({ name: "native", detect: (img) => native.detect(img) });
    }
  } catch (e) {
    console.warn("[scan] the browser's barcode reader isn't usable; reading with ZXing", e); // ZXing still loads below
  }
  try {
    const { BarcodeDetector, prepareZXingModule } = await import("barcode-detector/ponyfill");
    await prepareZXingModule({ overrides: zxingOverrides, fireImmediately: true });
    const zxing = new BarcodeDetector({ formats: ["pdf417"] }); // tries harder, rotated and inverted by default
    found.push({ name: "zxing", detect: (img) => zxing.detect(img as ImageBitmapSource) });
  } catch (e) {
    if (!found.length) throw e;
    console.warn("[scan] ZXing couldn't load; reading with the browser's own detector only", e);
  }
  readers = found;
}
