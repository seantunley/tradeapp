// Direct upload of a prebuilt Expo export. No Cloudflare build or npm dependency.
import { appendFile, readFile, readdir } from "node:fs/promises";
import { createHash } from "node:crypto";
import { extname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { execFileSync } from "node:child_process";

export const worker = "tradeapp-web-dev";
const types = {
  ".html":"text/html; charset=utf-8", ".js":"text/javascript; charset=utf-8", ".css":"text/css; charset=utf-8",
  ".json":"application/json", ".webmanifest":"application/manifest+json; charset=utf-8",
  ".wasm":"application/wasm", ".mp4":"video/mp4", ".vtt":"text/vtt", ".wav":"audio/wav", ".jpg":"image/jpeg",
  ".jpeg":"image/jpeg", ".png":"image/png", ".ico":"image/x-icon", ".svg":"image/svg+xml",
  ".webp":"image/webp", ".avif":"image/avif", ".gif":"image/gif", ".txt":"text/plain; charset=utf-8",
  ".ttf":"font/ttf", ".otf":"font/otf", ".woff":"font/woff", ".woff2":"font/woff2", ".xml":"application/xml"
};

export async function prepare(root) {
  const manifest = Object.create(null);
  const files = new Map();
  for (const entry of await readdir(root, { recursive: true, withFileTypes: true })) {
    if (entry.isDirectory()) continue;
    const path = join(entry.parentPath, entry.name);
    const key = path.slice(root.length).replaceAll("\\", "/");
    const ext = extname(path).toLowerCase();
    if (!entry.isFile() || !key.startsWith("/") || /\/(?:\.|_headers$|_redirects$|_worker\.js$|api\/)/i.test(key)
        || /\.(?:env|pem|key|map|p12|pfx)$/i.test(key)) throw new Error("Unexpected export path " + key);
    const bytes = await readFile(path);
    if (bytes.length > 25 * 1024 * 1024) throw new Error("Oversized asset " + key);
    // Deliberately follow Cloudflare's direct-upload SHA-256 example, not Wrangler's BLAKE3.
    // The manifest uses 32 hex characters and includes the extension for consistent MIME identity.
    const hash = createHash("sha256").update(bytes.toString("base64") + ext.slice(1)).digest("hex").slice(0, 32);
    manifest[key] = { hash, size: bytes.length };
    files.set(hash, { path, type: types[ext] || "application/octet-stream" });
  }
  for (const key of ["/index.html", "/helpdesk.html", "/manifest.webmanifest", "/helpdesk.webmanifest", "/sw.js", "/zxing_reader.wasm"]) {
    if (!manifest[key]?.size) throw new Error("Missing " + key);
  }
  if (!Object.keys(manifest).some(k => k.startsWith("/_expo/static/") && k.endsWith(".js"))) {
    throw new Error("Missing Expo bundle");
  }
  return { manifest, files };
}

// Only public, unambiguous route chunks from this release. Keep retained builds,
// dynamic IDs and large admin panels out of the navigation hints.
function navigationHints(manifest, verification) {
  const routes = ["login", "forgot-password", "history", "deal-outcomes", "submissions", "cover",
    "get-cover", "profile", "operations", "backups", "helpdesk"];
  const hints = {};
  for (const route of routes) {
    const prefix = "/_expo/static/js/web/" + route + "-";
    const files = Object.keys(manifest).filter(path => path.startsWith(prefix)
      && /^[a-f0-9]{32}\.js$/.test(path.slice(prefix.length)));
    const links = [];
    if (files.length === 1 && manifest[files[0]].size <= 160 * 1024) {
      links.push(`<${files[0]}>; rel=preload; as=script`);
    }
    if (verification && (route === "login" || route === "forgot-password")) {
      links.push("<https://challenges.cloudflare.com/turnstile/v0/api.js>; rel=preload; as=script");
    }
    if (links.length) hints["/" + route] = links.join(", ");
  }
  return hints;
}

export function config(policy, manifest, verification = false) {
  const security = { ...policy.routes[0].headers };
  if (!security["Content-Security-Policy"] || !security["Permissions-Policy"]) throw new Error("Missing web headers");
  security["Content-Security-Policy"] = security["Content-Security-Policy"].replace("connect-src 'self'",
    "connect-src 'self' https://tradeapp-test.infrastructure-040.workers.dev");
  const rule = (path, headers) => path + "\n" + Object.entries(headers).map(([k,v]) => "  " + k + ": " + v).join("\n");
  const immutable = { "Cache-Control": "public, max-age=31536000, immutable" };
  const headers = { ...security, "X-Robots-Tag": "noindex, nofollow, noarchive" };
  const cache = { "/sw.js":"no-cache, max-age=0, must-revalidate", "/manifest.webmanifest":"public, max-age=3600",
    "/helpdesk.webmanifest":"public, max-age=3600" };
  const video = {};
  for (const path of Object.keys(manifest).sort()) {
    if (!/^\/media\/[a-z0-9-]+\.[0-9a-f]{8}\.(mp4|vtt|jpg)$/.test(path)) continue;
    cache[path] = immutable["Cache-Control"];
    if (path.endsWith(".mp4")) video[path] = manifest[path].size;
  }
  // Exact Metro fingerprints only. Reserve rules for the shell and versioned media first.
  const fingerprinted = Object.keys(manifest).filter(path =>
    /^\/assets\/[A-Za-z0-9_@./-]+\.[a-f0-9]{32}\.(?:ttf|otf|woff2?|png|jpe?g|webp|avif|gif|svg|mp4|wav)$/.test(path)
    && path.length <= 2000);
  const remaining = 100 - 2 - Object.keys(cache).length;
  if (remaining < 0) throw new Error("Too many mandatory header rules");
  fingerprinted.sort((a,b) => manifest[b].size - manifest[a].size || a.localeCompare(b));
  for (const path of fingerprinted.slice(0,remaining)) cache[path] = immutable["Cache-Control"];
  const rules = [rule("/*",headers),rule("/_expo/static/*",immutable),
    ...Object.entries(cache).map(([path,value])=>rule(path,{"Cache-Control":value}))];
  return {
    policy:{ headers, cache, video, hints:navigationHints(manifest, verification), immutable:immutable["Cache-Control"] },
    assets:{ html_handling:"none", not_found_handling:"none", _headers:rules.join("\n\n") + "\n",
      run_worker_first:["/", "/api", "/api/*", "/index.html", "/helpdesk.html", ...Object.keys(video)] }
  };
}

// A tab can request a lazy chunk long after it downloaded the entry module, across many releases (#1284: about ten
// went out on 16 Dec, and one generation back crashed older tabs). The index lists every public hashed chunk this
// release serves, each with the time it was last part of a build; a chunk no build has used for 14 days ages out.
const marker = "// tradeapp-public-chunks-v1 ";
export const KEEP_MS = 14 * 24 * 3600 * 1000;
function chunks(manifest) {
  const out = Object.create(null);
  for (const [path, value] of Object.entries(manifest)) {
    if (!/^\/_expo\/static\/(?:js|css)\/web\/(?:[A-Za-z0-9_-]+-)?[a-f0-9]{32}\.(?:js|css)$/.test(path)
        || path.length > 250 || !/^[a-f0-9]{32}$/.test(value?.hash) || typeof value.hash !== "string"
        || !Number.isSafeInteger(value.size) || value.size <= 0 || value.size > 25 * 1024 * 1024) continue;
    out[path] = { hash: value.hash, size: value.size, ...(Number.isSafeInteger(value.since) ? { since: value.since } : {}) };
  }
  return out;
}

/** The previous release's chunks still inside the 14 days. An index from before #1284 has no times: from now. */
export function previousChunks(source, now = Date.now()) {
  const line = source.split(/\r?\n/).find(s => s.startsWith(marker));
  if (!line || line.length > 4000000) return {};
  let all;
  try { all = chunks(JSON.parse(line.slice(marker.length))); }
  catch { return {}; }
  const out = Object.create(null);
  for (const [path, item] of Object.entries(all)) {
    const since = item.since ?? now;
    if (since > now - KEEP_MS) out[path] = { hash: item.hash, size: item.size, since };
  }
  return out;
}

/** What the new release's index records: this build's chunks as of now, and the earlier ones it kept, as they were. */
export function chunkIndex(manifest, kept, now = Date.now()) {
  const own = Object.fromEntries(Object.entries(chunks(manifest)).map(([path, item]) => [path, { ...item, since: now }]));
  return { ...kept, ...own };
}

const bare = (m) => Object.fromEntries(Object.entries(m).map(([path, { hash, size }]) => [path, { hash, size }]));

/** Starts the upload with this build plus the earlier chunks still kept. `kept` on the result: the earlier chunks the
 *  release really serves (with their times), for the next index. */
export async function startUpload(manifest, previous, start) {
  const extra = Object.entries(previous).filter(([path]) => !Object.hasOwn(manifest, path));
  if (!extra.length) return Object.assign(await start(manifest), { kept: {} });
  const kept = Object.fromEntries(extra);
  const current = new Set(Object.values(manifest).map(item => item.hash));
  const session = await start(bare({ ...kept, ...manifest }));
  // A provider may evict an old object. Never publish a reference to bytes we cannot supply.
  const missing = new Set(session.buckets.flat().filter(hash => !current.has(hash)));
  if (!missing.size) return Object.assign(session, { kept });
  for (const [path, item] of extra) if (missing.has(item.hash)) delete kept[path];
  console.warn("Some previous public chunks expired. Rechecking the upload without them.");
  const retry = await start(bare({ ...kept, ...manifest }));
  if (retry.buckets.flat().some(hash => !current.has(hash))) throw new Error("Missing asset bytes");
  return Object.assign(retry, { kept });
}

export function workerModule(code, policy, manifest = {}) {
  return new Blob([code, "\n", marker, JSON.stringify(chunks(manifest)), "\nexport default createOrigin(" + JSON.stringify(policy) + ");\n"],
    {type:"application/javascript+module"});
}

// Every build setting baked into the bundle is part of the release's inputs: a change to any of them, with identical
// source trees, is a new release (#71: the web sign-in transport). The same settings again match and skip.
export function releaseTag(trees, env) {
  return "web-" + createHash("sha256").update(JSON.stringify([trees, env.PUBLIC_KEY, env.PUBLIC_API, env.ECONOMY,
    env.SESSION_COOKIE === "true"])).digest("hex").slice(0,32);
}

async function publish() {
  const { CLOUDFLARE_ACCOUNT_ID: account, CLOUDFLARE_WEB_DEV_TOKEN: token, GITHUB_SHA: sha } = process.env;
  if (!/^[a-f0-9]{32}$/.test(account || "") || !token || !/^[a-f0-9]{40}$/.test(sha || "")) {
    throw new Error("Missing development deployment settings");
  }
  const endpoint = "https://api.cloudflare.com/client/v4/accounts/" + account + "/workers";
  async function request(path, method, body, auth = token) {
    const headers = { Authorization: "Bearer " + auth };
    if (body && !(body instanceof FormData)) {
      headers["Content-Type"] = "application/json";
      body = JSON.stringify(body);
    }
    const response = await fetch(endpoint + path, { method, headers, body, redirect: "error", signal: AbortSignal.timeout(120000) });
    const data = await response.json();
    if (!response.ok || !data.success) throw new Error(method + " " + path + " returned " + response.status);
    return data.result;
  }
  const script = "/scripts/" + worker;
  // Compare the inputs of the last successful release, even after canceled or failed builds.
  const trees = execFileSync("git", ["rev-parse", "HEAD:mobile", "HEAD:infrastructure/cloudflare/web",
    "HEAD:.github/workflows/ci.yml"], { encoding:"utf8" });
  const tag = releaseTag(trees, process.env);
  if (process.env.GITHUB_EVENT_NAME !== "workflow_dispatch") {
    const workers = await request("/scripts", "GET");
    const deployed = workers.find(w => w.id === worker);
    if (deployed?.tags?.includes(tag)) {
      console.log("Development web inputs already deployed.");
      return;
    }
  }
  const { manifest, files } = await prepare(resolve("mobile/dist"));
  const settings = config(JSON.parse(await readFile(new URL("./policy.json", import.meta.url), "utf8")), manifest, !!process.env.PUBLIC_KEY);
  let previous = {};
  try {
    const response = await fetch(endpoint + script, { headers: { Authorization: "Bearer " + token },
      redirect: "error", signal: AbortSignal.timeout(10000) });
    if (response.ok) previous = previousChunks(await response.text());
  } catch { /* first release or the old manifest is unavailable */ }
  if (!Object.keys(previous).length) console.warn("No prior public chunk index. Publishing this build only.");
  const session = await startUpload(manifest, previous,
    entries => request(script + "/assets-upload-session", "POST", { manifest: entries }));
  let jwt = session.jwt;
  for (const bucket of session.buckets) {
    const form = new FormData();
    for (const hash of bucket) {
      const { path, type } = files.get(hash);
      form.set(hash, new Blob([(await readFile(path)).toString("base64")], { type }), hash);
    }
    const result = await request("/assets/upload?base64=true", "POST", form, session.jwt);
    jwt = result?.jwt;
  }
  if (!jwt) throw new Error("No completed asset upload");
  const meta = {
    tags:[tag], main_module:"origin.mjs", compatibility_date:"2026-12-03",
    bindings:[{ type:"assets", name:"ASSETS" }], assets:{ jwt, config:settings.assets },
    annotations:{ "workers/message":"TradeApp web dev " + sha }
  };
  const code = await readFile(new URL("./origin.mjs", import.meta.url));
  const form = new FormData();
  form.set("metadata", new Blob([JSON.stringify(meta)], { type:"application/json" }), "metadata.json");
  form.set("origin.mjs", workerModule(code, settings.policy, chunkIndex(manifest, session.kept)), "origin.mjs");
  // The repository is private (owner, 17 Dec 2026): read main's tip with the job's own token, passed through git's
  // environment config so it is never on a command line.
  const auth = process.env.GITHUB_TOKEN ? { GIT_CONFIG_COUNT:"1", GIT_CONFIG_KEY_0:"http.https://github.com/.extraheader",
    GIT_CONFIG_VALUE_0:"AUTHORIZATION: basic " + Buffer.from("x-access-token:" + process.env.GITHUB_TOKEN).toString("base64") } : {};
  const head = execFileSync("git", ["ls-remote", "https://github.com/seantunley/tradeapp.git", "refs/heads/main"],
    { encoding:"utf8", env:{ ...process.env, GIT_TERMINAL_PROMPT:"0", ...auth } }).split("\t")[0];
  if (head !== sha) throw new Error("A newer main commit exists. Refusing a stale deployment.");
  await request(script, "PUT", form);
  if (process.env.GITHUB_OUTPUT) await appendFile(process.env.GITHUB_OUTPUT, "published=true\n");
  console.log("Published", worker, sha, Object.keys(manifest).length, "assets, keeping", Object.keys(session.kept).length,
    "earlier screen files");
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await publish();
