#!/usr/bin/env node
/** Measure actual exported web bytes, not network timings. No network access or application data. */
import { readdir, readFile, stat } from "node:fs/promises";
import { resolve, relative } from "node:path";
import { gzipSync, brotliCompressSync, constants } from "node:zlib";

const root = resolve(process.argv[2] || "dist");
if (!(await stat(root)).isDirectory()) throw new Error("Run the Expo web export before measuring.");
const files = [];
const entryScripts = new Set();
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
      if (name === "index.html") {
        for (const match of bytes.toString("utf8").matchAll(/<script\b[^>]*?\ssrc\s*=\s*["']([^"']+)["']/gi)) {
          const url = new URL(match[1], "https://export.invalid/");
          if (url.origin === "https://export.invalid") entryScripts.add(url.pathname.slice(1));
        }
      }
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
function sizes(scripts) {
  return scripts.reduce((out, item) => ({
    files: out.files + 1, raw: out.raw + item.raw, gzip: out.gzip + item.gzip, brotli: out.brotli + item.brotli,
  }), { files: 0, raw: 0, gzip: 0, brotli: 0 });
}
const scripts = files.filter(f => f.category === "javascript");
const linked = scripts.filter(f => entryScripts.has(f.name));
const entry = linked.length && linked.length === entryScripts.size ? sizes(linked) : null;
const otherScripts = entry ? sizes(scripts.filter(f => !entryScripts.has(f.name))) : null;
const summary = process.argv.includes("--summary");
const report = {
  schema: 2, release: process.env.GITHUB_SHA || process.env.VERCEL_GIT_COMMIT_SHA || null,
  note: "Exported bytes and compression estimates. Entry counts scripts linked by index.html. Browser transfer may differ.",
  entry, otherScripts, totals,
  ...(!summary && { largest: files.sort((a,b) => b.raw - a.raw || a.name.localeCompare(b.name)).slice(0, 25) }),
};
console.log(summary ? "Web export " + JSON.stringify(report) : JSON.stringify(report, null, 2));
