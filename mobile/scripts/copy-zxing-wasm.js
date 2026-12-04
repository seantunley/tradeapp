// Copies the ZXing WebAssembly that barcode-detector (expo-camera's web barcode reader) pins into public/, so the web
// app serves it itself instead of fetching it from a CDN (see src/redesign/scan/zxingWasm.web.ts). Runs on install.
const fs = require("fs");
const path = require("path");

try {
  const from = require.resolve("zxing-wasm/reader/zxing_reader.wasm", { paths: [path.dirname(require.resolve("barcode-detector"))] });
  fs.copyFileSync(from, path.join("public", "zxing_reader.wasm")); // run from mobile/, as install scripts are
} catch (e) {
  console.warn("[copy-zxing-wasm] not copied; the web barcode fallback won't load:", e.message);
}
