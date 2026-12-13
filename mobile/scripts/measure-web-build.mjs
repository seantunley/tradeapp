#!/usr/bin/env node
/** Measure actual exported web bytes, not network timings. No network access or application data. */
import { readdir, readFile, stat } from "node:fs/promises";
import { resolve, relative } from "node:path";
import { gzipSync, brotliCompressSync, constants } from "node:zlib";

const root = resolve(process.argv[2] || "dist");
if (!(await stat(root)).isDirectory()) throw new Error("Run the Expo web export before measuring.");
const files = [];
async function walk(dir) {
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const path = resolve(dir, entry.name);
    if (entry.isDirectory()) await walk(path);
    else if (entry.isFile()) {
      const name = relative(root, path).replaceAll("\\", "/");
      const bytes = await readFile(path);
      const category = /\.(?:js|mjs)$/.test(name) ? "javascript" : /\.css$/.test(name) ? "css" :
        /\.html$/.test(name) ? "html" : /\.(?:woff2?|ttf|otf)$/.test(name) ? "fonts" :
        /\.(?:png|jpe?g|webp|svg|gif|avif)$/.test(name) ? "images" : /\.wasm$/.test(name) ? "wasm" : "other";
      const text = ["javascript", "css", "html"].includes(category);
      files.push({ name, category, raw: bytes.length, gzip: text ? gzipSync(bytes, { level: 6 }).length : null,
        brotli: text ? brotliCompressSync(bytes, { params: { [constants.BROTLI_PARAM_QUALITY]: 5 } }).length : null });
    }
  }
}
await walk(root);
if (!files.some(f => f.category === "javascript") || !files.some(f => f.category === "html")) throw new Error("Incomplete Expo web export");
const totals = {};
for (const f of files) {
  const total = totals[f.category] ??= { files: 0, raw: 0, gzip: 0, brotli: 0 };
  total.files++;
  total.raw += f.raw;
  total.gzip += f.gzip ?? 0;
  total.brotli += f.brotli ?? 0;
}
console.log(JSON.stringify({
  schema: 1, release: process.env.GITHUB_SHA || process.env.VERCEL_GIT_COMMIT_SHA || null,
  note: "Exported bytes. Text compression estimates only, not measured HTTP transfer or route startup.",
  totals, largest: files.sort((a,b) => b.raw - a.raw || a.name.localeCompare(b.name)).slice(0, 25),
}, null, 2));
