/**
 * The web app as a PWA: the service worker never touches the API, another origin or a non-GET (nothing personal is
 * cached); the manifest is installable (icons exist at the sizes it names, maskable included, start_url in scope);
 * the page links the manifest; The web policy serves sw.js uncached and the manifest with its type; the CSP allows the worker.
 */
import { describe, expect, test } from "@jest/globals";
import fs from "fs";
import path from "path";
import vm from "vm";

const pub = (f: string) => path.join(__dirname, "..", "public", f);
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { strategyFor, storable, pushNotice, openFromNotification } = require("../public/sw.js");
const ORIGIN = "https://tradeapp-test.infrastructure-040.workers.dev";
const at = (u: string, method = "GET", mode = "cors") => strategyFor(new URL(u, ORIGIN), method, mode, ORIGIN);

describe("service worker routing", () => {
  test("the API, other origins and anything but GET are never handled", () => {
    expect(at("https://tradeapp-api-development.up.railway.app/api/auth/me")).toBe("network");
    expect(at("https://challenges.cloudflare.com/turnstile/v0/api.js")).toBe("network");
    expect(at("/api/anything")).toBe("network");
    expect(at("/api", "GET", "navigate")).toBe("network");
    expect(at("/assets/intro.mp4")).toBe("network");
    expect(at("/_expo/static/js/web/entry-abc.js", "POST")).toBe("network");
  });

  test("pages are network-first, hashed bundles cached, icons refreshed", () => {
    expect(at("/submit", "GET", "navigate")).toBe("page");
    expect(at("/_expo/static/js/web/entry-abc.js")).toBe("network");
    expect(at("/_expo/static/js/web/entry-" + "a".repeat(32) + ".js")).toBe("immutable");
    expect(at("/assets/fonts/Icons." + "f".repeat(32) + ".ttf")).toBe("immutable");
    expect(at("/assets/logo.png")).toBe("refresh");
    expect(at("/icons/icon-192.png")).toBe("refresh");
    expect(at("/manifest.webmanifest")).toBe("refresh");
    expect(at("/helpdesk.webmanifest")).toBe("refresh");
    expect(at("/robots.txt")).toBe("network");
  });

  test("only complete same-origin answers without no-store are kept", () => {
    const res = (ok: boolean, type: string, cc = "") => ({ status: ok ? 200 : 500, type, headers: { get: () => cc } });
    expect(storable(res(true, "basic"))).toBe(true);
    expect(storable(res(false, "basic"))).toBe(false);
    expect(storable(res(true, "opaque"))).toBe(false);
    expect(storable(res(true, "basic", "private, no-store"))).toBe(false);
    expect(storable(res(true, "basic", "private, no-cache"))).toBe(false);
    expect(storable({ ...res(true, "basic"), status: 206 })).toBe(false);
    expect(storable({ ...res(true, "basic"), redirected: true })).toBe(false);
  });
});

describe("the installed fetch handler", () => {
  function worker() {
    const handlers: Record<string, (event: unknown) => void> = {};
    const jobs: Promise<unknown>[] = [];
    const entries = new Map<string, unknown>();
    let downloads = 0;
    let offline = false;
    let release!: () => void;
    const writing = new Promise<void>(resolve => { release = resolve; });
    const cache = {
      match: (key: string) => entries.get(key),
      put: async (key: string, value: unknown) => {
        await writing;
        if (offline) throw Error("Quota exceeded");
        entries.set(key, value);
      },
      keys: () => [...entries.keys()],
    };
    const response = { type: "basic", status: 200, clone: () => "copy",
      headers: { get: (key: string) => key === "Content-Type" ? "text/html" : "" } };
    vm.runInNewContext(fs.readFileSync(pub("sw.js"), "utf8"), {
      URL, setTimeout, clearTimeout, caches: { open: () => cache },
      self: { location: { origin: ORIGIN }, addEventListener: (key: string, fn: typeof handlers[string]) => { handlers[key] = fn; } },
      fetch: async (req: { mode: string }) => {
        downloads++;
        if (offline) throw Error("Offline");
        return req.mode === "navigate" ? response : { ...response, headers: { get: () => "image/png" } };
      },
    });
    function load(pathname: string, mode = "cors", header = "") {
      let result: Promise<unknown> | undefined;
      handlers.fetch({
        request: { url: ORIGIN + pathname, method: "GET", mode, headers: { has: (k: string) => k === header } },
        waitUntil: (p: Promise<unknown>) => jobs.push(p),
        respondWith: (p: Promise<unknown>) => { result = p; },
      });
      return result;
    }
    return { entries, load, jobs, release, disconnect: () => { offline = true; }, downloads: () => downloads };
  }

  test("return the page before the write finishes, then open that shell offline", async () => {
    const w = worker();
    expect(await w.load("/home", "navigate")).toMatchObject({ status: 200 });
    expect(w.entries.size).toBe(0);
    w.release();
    await Promise.all(w.jobs);
    w.disconnect();
    expect(await w.load("/cars", "navigate")).toBe("copy");
  });

  test("the help desk's page is kept apart from TradeApp's, so neither opens offline as the other (#1554)", async () => {
    const w = worker();
    w.release();
    await w.load("/home", "navigate");
    await w.load("/helpdesk", "navigate");
    await Promise.all(w.jobs);
    expect([...w.entries.keys()]).toEqual(["/", "/helpdesk"]);
  });

  test("bundle delivery survives a failed cache write and sensitive requests bypass the handler", async () => {
    const w = worker();
    const path = "/_expo/static/js/web/entry-" + "b".repeat(32) + ".js";
    expect(w.load(path, "cors", "Authorization")).toBeUndefined();
    expect(w.load(path, "cors", "Range")).toBeUndefined();
    expect(w.load("/api", "navigate")).toBeUndefined();
    expect(await w.load(path)).toMatchObject({ status: 200 });
    w.disconnect();
    w.release();
    await Promise.all(w.jobs);
    expect(w.downloads()).toBe(1);
    expect(w.entries.size).toBe(0);
  });
});

describe("installable", () => {
  const read = (name: string) => JSON.parse(fs.readFileSync(pub(name), "utf8"));

  test.each(["manifest.webmanifest", "helpdesk.webmanifest"])("%s names existing icons, a maskable one, and a start_url inside its scope", (name) => {
    const manifest = read(name);
    expect(manifest.display).toBe("standalone");
    expect(manifest.start_url.startsWith(manifest.scope)).toBe(true);
    for (const icon of manifest.icons) {
      const file = pub(icon.src.slice(1));
      expect(fs.existsSync(file)).toBe(true);
      const buf = fs.readFileSync(file);  // PNG width and height from the IHDR chunk
      expect(`${buf.readUInt32BE(16)}x${buf.readUInt32BE(20)}`).toBe(icon.sizes);
    }
    expect(manifest.icons.some((i: { purpose?: string }) => i.purpose === "maskable")).toBe(true);
  });

  test("the help desk is a second app, not a copy of the first: its own id, scope, name and icons (#1554)", () => {
    const [main, desk] = [read("manifest.webmanifest"), read("helpdesk.webmanifest")];
    expect(desk).toMatchObject({ id: "/helpdesk", scope: "/helpdesk", name: "TradeApp Helpdesk", short_name: "Helpdesk" });
    for (const key of ["id", "scope", "name", "short_name", "start_url"]) expect(desk[key]).not.toBe(main[key]);
    for (const icon of desk.icons) expect(icon.src).toMatch(/^\/icons\/helpdesk\//);
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { helpdeskPage } = require("../scripts/helpdesk-page");
    const html = helpdeskPage(fs.readFileSync(pub("index.html"), "utf8"));
    for (const [, file] of html.matchAll(/(?:href|src)="(\/icons\/[^"]+)"/g)) {
      expect(file).toMatch(/^\/icons\/helpdesk\//);
      expect(fs.existsSync(pub(file.slice(1)))).toBe(true);
    }
    expect(html).not.toMatch(/tyres|bonnet|Loading TradeApp/);
    expect(() => helpdeskPage("<html></html>")).toThrow(/update scripts\/helpdesk-page/);
    expect(JSON.parse(fs.readFileSync(path.join(__dirname, "..", "package.json"), "utf8")).scripts["build:web"]).toContain("scripts/helpdesk-page.js dist");
  });

  test("notification icons: the Android status-bar icon and the web badge are white on transparent", () => {
    // Android paints both as a silhouette: any colour would show as a white square. The full-colour logo goes in the
    // notification itself (web `icon`, Android push `image`).
    const app = JSON.parse(fs.readFileSync(path.join(__dirname, "..", "app.json"), "utf8")).expo;
    const plugin = app.plugins.find((p: unknown) => Array.isArray(p) && p[0] === "expo-notifications");
    expect(plugin?.[1]).toEqual({ icon: "./assets/images/notification-icon.png", color: "#22C78A" }); // the green brand (8 Dec 2026)
    const sw = fs.readFileSync(pub("sw.js"), "utf8");
    expect(sw).toContain('badge: "/icons/badge-96.png"');
    for (const file of [path.join(__dirname, "..", "assets", "images", "notification-icon.png"), pub("icons/badge-96.png")]) {
      const buf = fs.readFileSync(file);
      expect(`${buf.readUInt32BE(16)}x${buf.readUInt32BE(20)}`).toBe("96x96");
      expect(buf[25]).toBe(6); // colour type 6: RGBA, so the background is transparent
    }
  });

  test("the page links the manifest and the Apple icon, and keeps the app root", () => {
    const html = fs.readFileSync(pub("index.html"), "utf8");
    expect(html).toContain('<link rel="manifest" href="/manifest.webmanifest" />');
    expect(html).toContain('rel="apple-touch-icon"');
    // An iPhone icon added with black-translucent opens short of the screen, over an empty strip (#1338).
    expect(html).toContain('name="apple-mobile-web-app-status-bar-style" content="black" />');
    expect(html).toContain('<div id="root">');
    expect(html).not.toMatch(/<script/);  // the CSP allows no inline script: the worker registers from the bundle
  });

  test("the loading screen (#747) turns the logo in 3D and rotates one-liners, in pure CSS, quiet for screen readers and reduced motion", () => {
    const html = fs.readFileSync(pub("index.html"), "utf8");
    const boot = html.slice(html.indexOf('<div class="boot"'), html.indexOf("</body>"));
    expect(html).toMatch(/perspective: \d+px/);
    expect(html).toMatch(/@keyframes boot-turn/);
    expect(html).toMatch(/@keyframes boot-line/);
    expect(boot).toContain('<span class="sr">Loading TradeApp</span>');
    expect(boot).toContain('<div class="lines" aria-hidden="true">');
    expect(boot).toContain('<div class="stage" aria-hidden="true">');
    expect(boot).toContain('src="/icons/icon-192.png" width="104" height="104" alt=""');
    const lines = boot.match(/<div class="lines" aria-hidden="true">([\s\S]*?)<\/div>/)?.[1] ?? "";
    expect([...lines.matchAll(/<span>(.*?)<\/span>/g)].map((m) => m[1])).toEqual([
      "Loading TradeApp…", "Kicking the tyres…", "Haggling with the numbers…",
      "Polishing the bonnet…", "Checking the spare wheel…", "Warming up the showroom…",
    ]);
    expect(boot).not.toMatch(/\sstyle=/); // no inline style attributes required
    expect(html).toContain('.boot .strip { animation: boot-line 13.2s steps(6) infinite; }');
    expect(html).toContain('@keyframes boot-line { to { transform: translateY(-100%); } }');
    expect(html).not.toMatch(/\.boot \.lines span[^{}]*\{[^}]*animation:/);
    expect(html).toContain("--accent: #22C78A");
    expect(html).toContain("--accent: #087A53");
    expect(html).toContain("background: var(--accent)");
    const reduced = html.slice(html.indexOf("prefers-reduced-motion: reduce) {"));
    expect(reduced).toMatch(/\.boot \.tile, \.boot \.tile::after, \.boot \.floor \{ animation: none; \}/);
    expect(reduced).toMatch(/\.boot \.bar::after \{ animation: none; transform: translateX\(75%\); \}/);
    expect(reduced).toContain('.boot .strip { animation: none; }');
    expect(reduced).toContain('.boot .lines span:not(:first-child) { display: none; }');
    expect(boot).not.toMatch(/\b(AI|OpenAI|Claude|Kredo|OutVIN|CarTrust|TransUnion)\b/);               // nothing a dealer shouldn't see
    expect(html).not.toMatch(/<script|@import|url\(http/);                                              // no extra requests, no scripts
    expect(Buffer.byteLength(html)).toBeLessThan(10_000);                                               // it exists to cover the bundle's load: keep it tiny
  });

  test("Hold to pass suppresses iOS selection only on picker surfaces and their contents (#1341)", () => {
    const html = fs.readFileSync(pub("index.html"), "utf8");
    const target = ':is([data-testid="pick-area"], [data-testid^="make-row-"])';
    const rule = html.replace(/\s+/g, " ").split(target + ", " + target + " * {")[1]?.split("}")[0];
    expect(rule).toContain("-webkit-touch-callout: none");
    expect(rule).toContain("-webkit-user-select: none");
    expect(rule).toContain(" user-select: none");
    expect(rule).toContain("-webkit-user-drag: none");
  });

  test("the web polish ships in the page the build uses (app/+html.tsx was ignored by the single-page build)", () => {
    const html = fs.readFileSync(pub("index.html"), "utf8");
    expect(html).toContain('<style id="web-polish">');
    expect(html).toMatch(/\*:focus-visible \{ outline: 2px solid/);  // keyboard focus is visible
    expect(html).toMatch(/outline-offset: -2px !important/);  // and drawn inside the item, where nothing covers it (#1003)
    expect(html).toMatch(/\[role="button"\][^{]*\{\s*cursor: pointer/);
    expect(fs.existsSync(path.join(__dirname, "..", "app", "+html.tsx"))).toBe(false);
  });

  test("The web policy serves sw.js uncached, the manifest with its type, and the CSP allows the worker", () => {
    const routes = JSON.parse(fs.readFileSync(path.join(__dirname, "..", "..", "infrastructure", "cloudflare", "web", "policy.json"), "utf8")).routes;
    const headers = (src: string) => routes.find((r: { src?: string }) => r.src === src)?.headers ?? {};
    expect(headers("/sw.js")["Cache-Control"]).toMatch(/no-cache/);
    expect(headers("/manifest.webmanifest")["Content-Type"]).toMatch(/application\/manifest\+json/);
    expect(headers("/helpdesk.webmanifest")).toEqual(headers("/manifest.webmanifest"));
    expect(headers("/(.*)")["Content-Security-Policy"]).toMatch(/worker-src 'self'/);
    // Safari applies the page's frame-ancestors to the Trust Report's in-memory PDF: 'none' leaves the preview blank (#879).
    expect(headers("/(.*)")["Content-Security-Policy"]).toMatch(/frame-ancestors 'self'/);
    expect(headers("/(.*)")["Content-Security-Policy"]).toMatch(/object-src 'none'/);
    expect(headers("/(.*)")["X-Frame-Options"]).toBe("DENY");  // other sites still can't frame the app
  });

  test("public media is cached for a year only under a name that carries its own content hash (#1109)", () => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const crypto = require("crypto");
    const routes = JSON.parse(fs.readFileSync(path.join(__dirname, "..", "..", "infrastructure", "cloudflare", "web", "policy.json"), "utf8")).routes;
    const media = routes.find((r: { src?: string }) => r.src?.startsWith("/media/"));
    expect(media.headers["Cache-Control"]).toBe("public, max-age=31536000, immutable");
    const re = new RegExp(`^${media.src}$`);
    const dir = path.join(__dirname, "..", "public", "media");
    const files = fs.readdirSync(dir);
    expect(files.length).toBeGreaterThan(0);
    for (const name of files) {
      expect(re.test(`/media/${name}`)).toBe(true);
      // A changed file must get a new name, or browsers keep the old copy for a year.
      const hash = crypto.createHash("sha256").update(fs.readFileSync(path.join(dir, name))).digest("hex").slice(0, 8);
      expect(name.split(".").at(-2)).toBe(hash);
    }
    expect(re.test("/media/tradeapp-intro.mp4")).toBe(false);
  });

  test("crawlers (#436): every page but the public three says noindex, and robots.txt refuses AI crawlers", () => {
    const routes = JSON.parse(fs.readFileSync(path.join(__dirname, "..", "..", "infrastructure", "cloudflare", "web", "policy.json"), "utf8")).routes;
    const noindex = routes.find((r: { headers?: Record<string, string> }) => r.headers?.["X-Robots-Tag"]);
    expect(noindex.headers["X-Robots-Tag"]).toMatch(/noindex/);
    const re = new RegExp(`^${noindex.src}$`);
    for (const page of ["/", "/login", "/vehicle/abc", "/cover", "/operations", "/kredo-api/docs"]) expect(re.test(page)).toBe(true);
    for (const page of ["/why", "/privacy", "/support"]) expect(re.test(page)).toBe(false);
    const robots = fs.readFileSync(path.join(__dirname, "..", "public", "robots.txt"), "utf8");
    for (const bot of ["GPTBot", "ClaudeBot", "CCBot", "Google-Extended", "PerplexityBot", "Bytespider"]) expect(robots).toContain(`User-agent: ${bot}`);
    expect(robots).toMatch(/User-agent: \*\nAllow: \/why\nAllow: \/privacy\nAllow: \/support\nDisallow: \/\n/);
  });
});

describe("Android browsers that can only add a badged shortcut (#251)", () => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { androidWithoutInstall } = require("../src/pwa/pwa");
  const chrome = "Mozilla/5.0 (Linux; Android 14; SM-A546B) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36";
  test("Brave (same user agent as Chrome) and the others are sent to Chrome; Chrome and Samsung Internet install", () => {
    expect(androidWithoutInstall(chrome, true)).toBe(true);  // Brave: navigator.brave
    expect(androidWithoutInstall("Mozilla/5.0 (Android 14; Mobile; rv:133.0) Gecko/133.0 Firefox/133.0", false)).toBe(true);
    expect(androidWithoutInstall(chrome + " EdgA/131.0", false)).toBe(true);
    expect(androidWithoutInstall(chrome, false)).toBe(false);  // Chrome installs a real app
    expect(androidWithoutInstall(chrome.replace("Chrome/131.0.0.0", "SamsungBrowser/27.0 Chrome/125.0.0.0"), false)).toBe(false);
    expect(androidWithoutInstall("Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) Safari/604.1", true)).toBe(false);
  });
});

describe("web push notifications (#178)", () => {
  test("shows the server's generic message with its event id", () => {
    const n = pushNotice({ title: "TradeApp", body: "You have a new update. Open TradeApp to see it.", event_id: "aB3_-x9" });
    expect(n.title).toBe("TradeApp");
    expect(n.options.body).toBe("You have a new update. Open TradeApp to see it.");
    expect(n.options.data).toEqual({ event_id: "aB3_-x9", desk: false });
    expect(n.options.tag).toBe("aB3_-x9");
  });

  test("anything odd falls back to the generic message and drops a malformed id", () => {
    for (const bad of [null, "text", 42, {}, { event_id: "../../admin" }, { event_id: "<script>" }, { title: 7, body: [] }]) {
      const n = pushNotice(bad);
      expect(n.title).toBe("TradeApp");
      expect(n.options.body).toMatch(/new update/);
      expect(n.options.data.event_id).toMatch(/^[\w-]*$/);
    }
    expect(pushNotice({ event_id: "../../admin" }).options.data.event_id).toBe("");
    expect(pushNotice({ body: "x".repeat(500) }).options.body).toHaveLength(200);
  });

  test("a help desk notification shows and opens the help desk's app, any other opens TradeApp (#1562)", async () => {
    const g = globalThis as any, was = g.self;
    const opened: string[] = [];
    const tap = async (payload: object, ...open: string[]) => {
      opened.length = 0;
      const windows = open.map((p) => ({ url: ORIGIN + p, focus: async () => { opened.push("focus " + p); }, postMessage: () => {} }));
      g.self = { location: { origin: ORIGIN }, clients: { matchAll: async () => windows, openWindow: async (u: string) => { opened.push("new " + u); } } };
      const { options } = pushNotice(payload);
      await openFromNotification({ data: options.data, close: () => {} });
      return [...opened];
    };
    const desk = { event_id: "e1", app: "helpdesk" };
    expect(pushNotice(desk).options.icon).toBe("/icons/helpdesk/icon-192.png");
    expect(pushNotice({ event_id: "e1", app: "other" }).options.icon).toBe("/icons/icon-192.png");
    try {
      expect(await tap(desk, "/vehicle/v1", "/helpdesk")).toEqual(["focus /helpdesk"]);
      expect(await tap(desk, "/vehicle/v1")).toEqual(["new /helpdesk?push_event=e1"]);
      expect(await tap({ event_id: "e1" }, "/helpdesk", "/vehicle/v1")).toEqual(["focus /vehicle/v1"]);
      expect(await tap({ event_id: "e1" }, "/helpdesk")).toEqual(["new /?push_event=e1"]);
      expect(await tap({ app: "helpdesk" })).toEqual(["new /helpdesk"]);
    } finally { g.self = was; }
  });
});
