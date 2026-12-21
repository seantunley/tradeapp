// TradeAPP local runner. Everything runs on this machine: no Docker, no cloud database.
//
//   npm run dev          Postgres + backend (http://localhost:8001) + web app (http://localhost:3000)
//   npm run dev -- --lan the same, reachable from a phone on this Wi-Fi in Expo Go (see the warning it prints)
//   npm run build:web    production web export into mobile/dist (arg: public URL, default www.tradeapp.co.za)
//   npm start            production layout: one server for API + web app (HOST/PORT env, default 127.0.0.1:8001)
//   npm run db           Postgres only (prints the connection URL)
//   npm run import-data  load a MongoDB JSON export (db-export/*.json) into Postgres
//   npm run test:backend run backend/tests_docstore against a throwaway database
//
// Postgres is a real PostgreSQL 18 server shipped as an npm package (embedded-postgres), data in .data/pg.
// Set DATABASE_URL in backend/.env to use any other Postgres instead.
import { spawn } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { networkInterfaces } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import EmbeddedPostgres from "embedded-postgres";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const mode = process.argv.slice(2).find((a) => !a.startsWith("--")) || "dev"; // flags such as --lan are not modes
const isWin = process.platform === "win32";
const python = join(root, "backend", ".venv", isWin ? "Scripts/python.exe" : "bin/python");

function readEnv(file) {
  const out = {};
  if (!existsSync(file)) return out;
  for (const line of readFileSync(file, "utf8").split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/);
    if (m) out[m[1]] = m[2].replace(/^(['"])(.*)\1$/, "$2");
  }
  return out;
}

const backendEnv = readEnv(join(root, "backend", ".env"));
const env = { ...process.env };
// Local runs are not production: test bypasses from backend/.env are allowed here (never in production).
if (mode === "dev" || mode === "test") env.APP_ENV ||= mode === "test" ? "test" : "development";
// Headless Chromium for the backend's Playwright features (the code's default is /pw-browsers).
env.PLAYWRIGHT_BROWSERS_PATH ||= join(root, ".data", "pw-browsers");
let pg;

async function startPostgres() {
  if (mode === "test") {
    // Tests create and drop schemas: never point them at DATABASE_URL (which may be production).
    // Use TEST_DATABASE_URL if given, otherwise the throwaway embedded database below.
    if (env.TEST_DATABASE_URL) {
      env.DATABASE_URL = env.TEST_DATABASE_URL;
      return;
    }
    delete env.DATABASE_URL;
  } else if (backendEnv.DATABASE_URL || env.DATABASE_URL) {
    env.DATABASE_URL ||= backendEnv.DATABASE_URL;
    return;
  }
  const port = Number(env.PG_PORT || 5433);
  const dir = join(root, ".data", "pg");
  pg = new EmbeddedPostgres({
    databaseDir: dir, port, user: "postgres", password: "postgres", persistent: true, onLog: () => {},
    // UTF-8 always (Windows would otherwise pick WIN1252 and reject non-Latin text); C collation = byte order.
    initdbFlags: ["--encoding=UTF8", "--locale=C"],
  });
  if (!existsSync(join(dir, "PG_VERSION"))) await pg.initialise();
  await pg.start();
  const dbName = mode === "test" ? "tradeapp_test" : "tradeapp";
  await pg.createDatabase(dbName).catch((e) => {
    if (!String(e?.message ?? e).includes("already exists")) throw e;
  });
  env.DATABASE_URL = `postgresql://postgres:postgres@127.0.0.1:${port}/${dbName}`;
  // The throwaway local database is never production (a configured DATABASE_URL is, unless .env says otherwise).
  if (mode === "import") env.APP_ENV ||= "development";
  console.log(`[db] PostgreSQL on 127.0.0.1:${port} (data in .data/pg)`);
}

const children = [];
/** This machine's address on the local network: a Wi-Fi or Ethernet adapter, never a VPN or virtual one. */
function lanAddress() {
  const skip = /tailscale|zerotier|vethernet|wsl|hyper-v|virtualbox|vmware|docker|loopback|vpn/i;
  const found = [];
  for (const [name, addrs] of Object.entries(networkInterfaces())) {
    if (skip.test(name)) continue;
    for (const a of addrs || []) if (a.family === "IPv4" && !a.internal) found.push({ name, address: a.address });
  }
  const preferred = found.find((f) => /wi-?fi|wlan|wireless|ethernet|en\d/i.test(f.name));
  return (preferred || found[0])?.address || null;
}

function run(cmd, args, opts = {}) {
  const child = spawn(cmd, args, { env, stdio: "inherit", ...opts });
  children.push(child);
  return child;
}
const exited = (child) => new Promise((resolve) => child.on("exit", (code) => resolve(code ?? 0)));

async function shutdown(code = 0) {
  for (const c of children) if (c.exitCode === null) c.kill();
  await pg?.stop().catch(() => {});
  process.exit(code);
}
process.on("SIGINT", () => shutdown(0));
process.on("SIGTERM", () => shutdown(0));

if (!existsSync(python)) {
  console.error("backend/.venv is missing. Create it first:\n  cd backend && uv venv .venv --python 3.11 && uv pip install --python .venv -r requirements-dev.txt");
  process.exit(1);
}

if (mode === "build-web") {
  // Production web export, then verify the intended API host really is baked into the bundle.
  const url = (process.argv[3] || env.PUBLIC_URL || "https://www.tradeapp.co.za").replace(/\/$/, "");
  const mobileEnv = readEnv(join(root, "mobile", ".env"));
  env.EXPO_PUBLIC_BACKEND_URL = url;
  env.EXPO_PUBLIC_TURNSTILE_SITE_KEY ||= mobileEnv.EXPO_PUBLIC_TURNSTILE_SITE_KEY || "";
  console.log(`[web] exporting with EXPO_PUBLIC_BACKEND_URL=${url}`);
  const code = await exited(run(isWin ? "npx.cmd" : "npx", ["expo", "export", "--platform", "web", "--output-dir", "dist", "--clear"],
    { cwd: join(root, "mobile"), shell: isWin }));
  if (code === 0) {
    const preload = await exited(run(process.execPath, ["scripts/preload-layouts.mjs", "dist"], { cwd: join(root, "mobile") }));
    if (preload !== 0) process.exit(preload);
    const { readdirSync } = await import("node:fs");
    const dir = join(root, "mobile", "dist", "_expo", "static", "js", "web");
    const host = new URL(url).host;
    const hits = readdirSync(dir).filter((f) => f.endsWith(".js")).filter((f) => readFileSync(join(dir, f), "utf8").includes(host)).length;
    if (!hits) { console.error(`[web] FATAL: ${host} not found in the exported bundle`); process.exit(1); }
    console.log(`[web] OK: ${host} baked into ${hits} bundle file(s). Output: mobile/dist`);
  }
  process.exit(code);
}

await startPostgres();

if (mode === "start") {
  // Production layout: one process serves the API (/api) and the web app (mobile/dist) on one origin.
  if (!existsSync(join(root, "mobile", "dist", "index.html"))) {
    console.error("mobile/dist is missing. Build the web app first: npm run build:web -- https://your.domain");
    await shutdown(1);
  }
  const host = env.HOST || "127.0.0.1", port = env.PORT || "8001";
  console.log(`[app] TradeAPP on http://${host}:${port}`);
  const api = run(python, ["-m", "uvicorn", "server:app", "--host", host, "--port", port, "--proxy-headers"], { cwd: join(root, "backend") });
  exited(api).then((code) => shutdown(code));
} else if (mode === "db") {
  console.log(`[db] DATABASE_URL=${env.DATABASE_URL}\n[db] Ctrl+C to stop.`);
} else if (mode === "import") {
  const code = await exited(run(python, ["scripts/import_mongo_export.py", ...process.argv.slice(3)], { cwd: join(root, "backend") }));
  await shutdown(code);
} else if (mode === "test") {
  const code = await exited(run(python, ["-m", "pytest", "-q", "tests_docstore", ...process.argv.slice(3)], { cwd: join(root, "backend") }));
  await shutdown(code);
} else {
  // `npm run dev -- --lan`: a phone on the same Wi-Fi can use the app in Expo Go. The API listens on the network and the
  // app is pointed at this machine's Wi-Fi address (LAN_HOST overrides it). Anyone on that network can then reach the
  // local API, so it is off unless asked for, and says so while it runs.
  const lan = process.argv.includes("--lan");
  const lanHost = lan ? env.LAN_HOST || lanAddress() : null;
  if (lan && !lanHost) {
    console.error("[lan] No Wi-Fi or Ethernet address found. Set LAN_HOST to this machine's address on the phone's network.");
    await shutdown(1);
  }
  if (lan) {
    env.EXPO_PUBLIC_BACKEND_URL = `http://${lanHost}:8001`; // beats mobile/.env: Expo never overrides the process env
    env.REACT_NATIVE_PACKAGER_HOSTNAME = lanHost;            // the address Expo Go is given in the QR code
    env.CORS_ALLOWED_ORIGINS ||= `http://localhost:3000,http://127.0.0.1:3000,http://${lanHost}:3000`;
    console.warn(`[lan] API on http://${lanHost}:8001 and app on exp://${lanHost}:3000. Anyone on this network can reach `
      + "the local API while this runs (two-factor may be off locally). Stop it when you're done.");
  }
  // Local URLs win over any hosted ones in backend/.env (process env beats load_dotenv).
  env.CORS_ALLOWED_ORIGINS ||= "http://localhost:3000,http://localhost:8081,http://127.0.0.1:3000";
  env.APP_BASE_URL ||= "http://localhost:3000";
  env.APP_PUBLIC_URL ||= "http://localhost:3000";
  env.PUBLIC_BASE_URL ||= "http://localhost:3000";
  env.EXPO_PUBLIC_BACKEND_URL ||= "http://localhost:8001";
  // No --reload: on Windows uvicorn's reloader forces an event loop that can't start subprocesses,
  // which breaks the Playwright (headless Chromium) features. Restart `npm run dev` after backend edits.
  const api = run(python, ["-m", "uvicorn", "server:app", "--host", lan ? "0.0.0.0" : "127.0.0.1", "--port", "8001"], { cwd: join(root, "backend") });
  const web = run(isWin ? "npx.cmd" : "npx", ["expo", "start", "--web", "--port", "3000"], { cwd: join(root, "mobile"), shell: isWin });
  Promise.race([exited(api), exited(web)]).then((code) => shutdown(code));
}
