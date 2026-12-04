// Copies the ZXing WebAssembly that barcode-detector (expo-camera's web barcode reader) pins into public/, so the web
// app serves it itself instead of fetching it from a CDN (see src/redesign/scan/zxingWasm.web.ts). Runs on install.
// `--check <file>` (run after the web export) only verifies <file>. Either way a missing file, or one that isn't
// WebAssembly, fails with a non-zero exit, so an install or build can't go green without the reader.
const fs = require("fs");
const path = require("path");

/** WebAssembly starts with the magic bytes \0asm (then a version). */
const isWasm = (buf) => buf.length >= 8 && buf[0] === 0 && buf[1] === 0x61 && buf[2] === 0x73 && buf[3] === 0x6d;

function run(argv) {
  const check = argv[0] === "--check";
  const from = check ? argv[1] : require.resolve("zxing-wasm/reader/zxing_reader.wasm", { paths: [path.dirname(require.resolve("barcode-detector"))] });
  if (!from || !isWasm(fs.readFileSync(from))) throw new Error(`${from} is not WebAssembly`);
  if (!check) fs.copyFileSync(from, path.join("public", "zxing_reader.wasm")); // run from mobile/, as install scripts are
}

module.exports = { isWasm, run };
if (require.main === module) {
  try {
    run(process.argv.slice(2));
  } catch (e) {
    console.error("[copy-zxing-wasm] the web barcode reader's wasm is missing or invalid:", e.message);
    process.exit(1);
  }
}
