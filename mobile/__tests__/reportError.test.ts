/**
 * Nothing fails silently (#290): a request that fails or a server error is reported, once, without the query string
 * or any body; a report never throws; and a failing report never reports itself.
 */
import { afterEach, beforeEach, describe, expect, jest, test } from "@jest/globals";

function loadApi(fetchImpl: any, os = "ios") {
  jest.resetModules();
  jest.doMock("react-native", () => ({ Dimensions: { get: () => ({ width: 390, height: 844 }) }, Platform: { OS: os, select: (o: any) => o[os] ?? o.default } }));
  jest.doMock("@/src/utils/storage", () => ({ storage: { secureGet: async () => "tok", secureSet: async () => true, secureRemove: async () => true } }));
  jest.doMock("expo-file-system/legacy", () => ({}));
  jest.doMock("expo-sharing", () => ({}));
  (globalThis as any).fetch = fetchImpl;
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  return { api: require("@/src/api"), report: require("@/src/utils/reportError") };
}
const answer = (status: number, body: any, headers: Record<string, string> = {}) =>
  ({ ok: status < 400, status, text: async () => JSON.stringify(body), headers: { get: (k: string) => headers[k.toLowerCase()] ?? null } });
const reports = (fetchMock: any) => fetchMock.mock.calls.filter((c: any[]) => String(c[0]).endsWith("/api/client-errors")).map((c: any[]) => JSON.parse(c[1].body));
const settle = () => new Promise((r) => setTimeout(r, 0));

describe("app error reports", () => {
  let warn: any;
  beforeEach(() => { warn = jest.spyOn(console, "warn").mockImplementation(() => {}); });
  afterEach(() => { warn.mockRestore(); });

  test("a server error is reported with its request id, and still thrown to the screen", async () => {
    const fetchMock = jest.fn(async (url: any) => String(url).endsWith("/api/client-errors") ? answer(202, { ok: true })
      : answer(500, { detail: "Something went wrong. Reference: abc" }, { "x-request-id": "abc" }));
    const { api, report } = loadApi(fetchMock);
    report.setReportContext({ app_version: "1.0.7", screen: "/(app)/cover" });
    await expect(api.apiFetch("/api/cover/queue?vin=SECRETVIN", { method: "GET" })).rejects.toThrow("Something went wrong");
    await settle();
    expect(reports(fetchMock)).toEqual([expect.objectContaining({
      kind: "request", platform: "ios", status: 500, request_id: "abc", action: "GET /api/cover/queue",
      app_version: "1.0.7", screen: "/(app)/cover" })]);
    expect(JSON.stringify(reports(fetchMock))).not.toContain("SECRETVIN");
  });

  test("reportCaught reports a caught error with what was being done, and hands back the fallback (#323)", async () => {
    const fetchMock = jest.fn(async () => answer(202, { ok: true }));
    const { report } = loadApi(fetchMock);
    await expect(Promise.reject(new Error("no handler for this link")).catch(report.reportCaught("open a listing"))).resolves.toBeUndefined();
    await expect(Promise.reject(new Error("storage gone")).catch(report.reportCaught("read the scanned licence disc", null))).resolves.toBeNull();
    await settle();
    expect(reports(fetchMock).map((r: any) => [r.kind, r.action, r.message])).toEqual([
      ["unhandled", "open a listing", "no handler for this link"],
      ["unhandled", "read the scanned licence disc", "storage gone"]]);
  });

  test("no answer at all is reported as status 0; a refusal (403) and a cancelled request are not", async () => {
    const abort = Object.assign(new Error("Aborted"), { name: "AbortError" });
    const fetchMock = jest.fn(async (url: any) => {
      const u = String(url);
      if (u.endsWith("/api/client-errors")) return answer(202, { ok: true });
      if (u.includes("/down")) throw new TypeError("Network request failed");
      if (u.includes("/cancelled")) throw abort;
      return answer(403, { detail: "Not yours" });
    });
    const { api } = loadApi(fetchMock);
    await expect(api.apiFetch("/api/down")).rejects.toThrow("Network request failed");
    await expect(api.apiFetch("/api/cancelled")).rejects.toThrow("Aborted");
    await expect(api.apiFetch("/api/forbidden")).rejects.toThrow("Not yours");
    await settle();
    expect(reports(fetchMock)).toEqual([expect.objectContaining({ kind: "request", status: 0, action: "GET /api/down" })]);
  });

  test("the same failure is reported once a minute, and at most ten reports go out a minute", async () => {
    const fetchMock = jest.fn(async (url: any) => String(url).endsWith("/api/client-errors") ? answer(202, {}) : answer(503, { detail: "Busy" }));
    const { api, report } = loadApi(fetchMock);
    for (let i = 0; i < 3; i++) await api.apiFetch("/api/same").catch(() => null);
    for (let i = 0; i < 15; i++) report.reportError("crash", new Error(`boom ${i}`));
    await settle();
    const sent = reports(fetchMock);
    expect(sent.filter((r: any) => r.action === "GET /api/same")).toHaveLength(1);
    expect(sent).toHaveLength(10);
  });

  test("a report that can't be sent never throws and never reports itself", async () => {
    const fetchMock = jest.fn(async () => { throw new TypeError("offline"); });
    const { api, report } = loadApi(fetchMock);
    await expect(api.apiFetch("/api/anything")).rejects.toThrow("offline");
    await settle();
    expect(fetchMock.mock.calls.filter((c: any[]) => String(c[0]).endsWith("/api/client-errors"))).toHaveLength(1);
    expect(warn).toHaveBeenCalled();
    expect(report.errorReportBacklog()).toEqual({ waiting: 1, givenUp: 0 });  // kept, not dropped
    report.resetErrorReports();
  });

  test("a report made while offline is sent once a request gets through, with nothing sent twice", async () => {
    let online = false;
    const fetchMock = jest.fn(async (url: any) => {
      if (!online) throw new TypeError("Network request failed");
      return String(url).endsWith("/api/client-errors") ? answer(202, {}) : answer(200, { ok: true });
    });
    const { api, report } = loadApi(fetchMock);
    await expect(api.apiFetch("/api/cover/queue")).rejects.toThrow("Network request failed");
    report.reportError("crash", new Error("render failed while offline"));
    await settle();
    expect(report.errorReportBacklog().waiting).toBe(2);
    online = true;
    await api.apiFetch("/api/me");  // any request getting through is the signal that sending works again
    await settle(); await settle();
    const calls = fetchMock.mock.calls.filter((c: any[]) => String(c[0]).endsWith("/api/client-errors")).map((c: any[]) => JSON.parse(c[1].body).message);
    expect(calls).toEqual(["Network request failed", "render failed while offline",   // the two failed sends
      "Network request failed", "render failed while offline"]);                       // then each once, oldest first
    expect(report.errorReportBacklog()).toEqual({ waiting: 0, givenUp: 0 });
    report.resetErrorReports();
  });

  test("waiting reports go out again on a timer that backs off, and a report is given up after its tries", async () => {
    jest.useFakeTimers();
    try {
      const fetchMock = jest.fn(async (_body?: any) => answer(503, { detail: "Busy" }));  // the report endpoint itself is failing
      const { report } = loadApi(fetchMock);
      report.configureErrorReports(async (body: any) => {
        const res: any = await fetchMock(body);
        if (!res.ok) throw Object.assign(new Error("refused"), { status: res.status });
      }, "ios");
      report.reportError("crash", new Error("boom"));
      await jest.advanceTimersByTimeAsync(0);
      expect(fetchMock).toHaveBeenCalledTimes(1);
      const waits = report.RETRY_AFTER_MS as number[];
      await jest.advanceTimersByTimeAsync(waits[0] - 1);
      expect(fetchMock).toHaveBeenCalledTimes(1);  // not before the first wait
      await jest.advanceTimersByTimeAsync(1);
      expect(fetchMock).toHaveBeenCalledTimes(2);
      await jest.advanceTimersByTimeAsync(waits[1]);
      expect(fetchMock).toHaveBeenCalledTimes(3);  // the second wait is longer
      await jest.advanceTimersByTimeAsync(waits[2] + waits[3] * 3);
      // MAX_TRIES sends of the report. After that only the count of what was given up is left, and it keeps being
      // tried on the slowest timer until it gets through: the loss is never dropped quietly, and never grows by itself.
      const afterGivingUp = fetchMock.mock.calls.length;
      expect(afterGivingUp).toBeGreaterThanOrEqual(report.MAX_TRIES + 1);
      expect(report.errorReportBacklog()).toEqual({ waiting: 0, givenUp: 1 });
      await jest.advanceTimersByTimeAsync(waits[3] * 3);
      expect(fetchMock.mock.calls.length).toBe(afterGivingUp + 3);  // one attempt per five minutes, no faster
      expect(report.errorReportBacklog()).toEqual({ waiting: 0, givenUp: 1 });
      report.resetErrorReports();
    } finally {
      jest.useRealTimers();
    }
  });

  test("a malformed report is not retried; over the cap the oldest give way; the count given up is itself reported", async () => {
    let mode: "offline" | "refuse" | "ok" = "refuse";
    const sent: any[] = [];
    const { report } = loadApi(jest.fn());
    report.configureErrorReports(async (body: any) => {
      if (mode === "offline") throw new TypeError("offline");
      if (mode === "refuse") throw Object.assign(new Error("refused"), { status: 422 });
      sent.push(body);
    }, "android");
    const realNow = Date.now;
    let clock = realNow();
    Date.now = () => clock;
    try {
      report.reportError("crash", new Error("malformed"));
      await settle();
      expect(report.errorReportBacklog()).toEqual({ waiting: 0, givenUp: 1 });  // a 422 would be refused again
      mode = "offline";
      for (let i = 0; i < report.MAX_WAITING + 3; i++) {
        clock += 61_000;  // a new minute each time, so the per-minute limit isn't what is being tested
        report.reportError("crash", new Error(`boom ${i}`));
        await settle();
      }
      expect(report.errorReportBacklog()).toEqual({ waiting: report.MAX_WAITING, givenUp: 4 });
      mode = "ok";
      expect(await report.retryErrorReports()).toBe(report.MAX_WAITING);
      expect(sent.slice(0, 2).map((b) => b.message)).toEqual(["boom 3", "boom 4"]);  // oldest kept first, in order
      expect(sent[sent.length - 1].message).toBe("4 error report(s) could not be sent and were given up");
      expect(report.errorReportBacklog()).toEqual({ waiting: 0, givenUp: 0 });
    } finally {
      Date.now = realNow;
      report.resetErrorReports();
    }
  });

  test("two retry passes at once send each waiting report once", async () => {
    let online = false;
    const sent: string[] = [];
    const { report } = loadApi(jest.fn());
    report.configureErrorReports(async (body: any) => {
      if (!online) throw new TypeError("offline");
      await settle();
      sent.push(body.message);
    }, "ios");
    report.reportError("crash", new Error("one"));
    report.reportError("unhandled", new Error("two"));
    await settle();
    online = true;
    await Promise.all([report.retryErrorReports(), report.retryErrorReports()]);
    expect(sent).toEqual(["one", "two"]);
    report.resetErrorReports();
  });

  test("uncaught errors and unhandled rejections are reported, and the previous handler still runs", async () => {
    const fetchMock = jest.fn(async () => answer(202, {}));
    const { report } = loadApi(fetchMock);
    const listeners: Record<string, any> = {};
    const previous = jest.fn();
    (globalThis as any).window = { addEventListener: (name: string, fn: any) => { listeners[name] = fn; }, location: { pathname: "/scan" } };
    let handler: any = previous;
    (globalThis as any).ErrorUtils = { getGlobalHandler: () => handler, setGlobalHandler: (h: any) => { handler = h; } };
    try {
      report.installGlobalErrorReports();
      listeners.unhandledrejection({ reason: new Error("promise failed") });
      handler(new Error("render failed"), true);
      await settle();
    } finally {
      delete (globalThis as any).window;
      delete (globalThis as any).ErrorUtils;
    }
    expect(reports(fetchMock).map((r: any) => [r.kind, r.message, r.screen])).toEqual([
      ["unhandled", "promise failed", "/scan"], ["crash", "render failed", "/scan"]]);
    expect(previous).toHaveBeenCalledTimes(1);
  });

  test("on the web, the miss before an on-demand screen loads is not a crash; other errors and phones still report (#1238)", async () => {
    const run = async (os: string) => {
      const fetchMock = jest.fn(async () => answer(202, {}));
      const { report } = loadApi(fetchMock, os);
      const previous = jest.fn((e: unknown) => { throw e; }); // the default handler rethrows: the import's catch loads the chunk
      let handler: any = previous;
      (globalThis as any).window = { addEventListener: () => {}, location: { pathname: "/" } };
      (globalThis as any).ErrorUtils = { getGlobalHandler: () => handler, setGlobalHandler: (h: any) => { handler = h; } };
      try {
        report.installGlobalErrorReports();
        expect(() => handler(new Error('Requiring unknown module "2389".'), true)).toThrow("Requiring unknown module");
        expect(() => handler(new Error("render failed"), true)).toThrow("render failed");
        await settle();
      } finally {
        delete (globalThis as any).window;
        delete (globalThis as any).ErrorUtils;
        report.resetErrorReports();
      }
      expect(previous).toHaveBeenCalledTimes(2);
      return reports(fetchMock).map((r: any) => r.message);
    };
    expect(await run("web")).toEqual(["render failed"]);
    expect(await run("ios")).toEqual(['Requiring unknown module "2389".', "render failed"]);
  });

  test("a report kept from one person's session is never sent under the next person's", async () => {
    let online = false;
    let token = "token-of-A";
    const fetchMock = jest.fn(async (url: any, init: any) => {
      if (!online) throw new TypeError("Network request failed");
      return String(url).endsWith("/api/client-errors") ? answer(202, {}) : answer(200, { ok: true });
    });
    jest.resetModules();
    jest.doMock("react-native", () => ({ Platform: { OS: "ios", select: (o: any) => o.ios ?? o.default } }));
    jest.doMock("@/src/utils/storage", () => ({ storage: { secureGet: async (k: string) => (k === "app.auth.token" ? token : ""), secureSet: async (k: string, v: string) => { if (k === "app.auth.token") token = v; return true; },
      secureRemove: async (k: string) => { if (k === "app.auth.token") token = ""; return true; } } }));
    jest.doMock("expo-file-system/legacy", () => ({}));
    jest.doMock("expo-sharing", () => ({}));
    (globalThis as any).fetch = fetchMock;
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const api = require("@/src/api");
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const report = require("@/src/utils/reportError");
    report.setReportContext({ screen: "/(app)/cover" });
    await expect(api.apiFetch("/api/cover/queue")).rejects.toThrow("Network request failed");  // A's screen fails, offline
    await settle();
    expect(report.errorReportBacklog().waiting).toBe(1);
    await api.endSession();              // A signs out
    await api.keepSession("token-of-B");  // B signs in on the same phone
    online = true;
    await api.apiFetch("/api/me");        // B's first request gets through: the kept report is sent now
    await settle(); await settle();
    const sends = fetchMock.mock.calls.filter((c: any[]) => String(c[0]).endsWith("/api/client-errors"));
    const late = sends[sends.length - 1][1];
    expect(JSON.parse(late.body)).toMatchObject({ action: "GET /api/cover/queue", screen: "/(app)/cover" });
    expect(late.headers.Authorization).toBeUndefined();   // not B's session, and not A's old one: none
    expect(late.credentials).toBe("omit");                // and no cookie either
    expect(sends[0][1].headers.Authorization).toBe("Bearer token-of-A");  // the first try, while A was signed in, was A's
    // a report B's own screen makes is sent as B
    await expect(api.apiFetch("/api/broken").catch((e: any) => { throw e; })).resolves.toBeDefined();
    report.reportError("crash", new Error("B's screen crashed"));
    await settle();
    const own = fetchMock.mock.calls.filter((c: any[]) => String(c[0]).endsWith("/api/client-errors")).pop() as any[];
    expect(own[1].headers.Authorization).toBe("Bearer token-of-B");
    report.resetErrorReports();
  });

  test("reports that don't fit back in the queue are counted, and a count with nothing else waiting is still sent later", async () => {
    jest.useFakeTimers();
    try {
      let mode: "offline" | "ok" = "offline";
      const sent: string[] = [];
      const { report } = loadApi(jest.fn());
      report.configureErrorReports(async (body: any) => {
        if (mode === "offline") throw new TypeError("offline");
        sent.push(body.message);
      }, "ios");
      const realNow = Date.now;
      let clock = realNow();
      Date.now = () => clock;
      try {
        const make = async (label: string) => { clock += 61_000; report.reportError("crash", new Error(label)); await jest.advanceTimersByTimeAsync(0); };
        for (let i = 0; i < report.MAX_WAITING; i++) await make(`old ${i}`);        // the queue is full
        expect(report.errorReportBacklog()).toEqual({ waiting: report.MAX_WAITING, givenUp: 0 });
        // a retry pass is running (its first send fails) while three more reports arrive
        const pass = report.retryErrorReports();
        for (let i = 0; i < 3; i++) { clock += 61_000; report.reportError("crash", new Error(`new ${i}`)); }
        await jest.advanceTimersByTimeAsync(0);
        await pass;
        await jest.advanceTimersByTimeAsync(0);
        const after = report.errorReportBacklog();
        expect(after.waiting).toBe(report.MAX_WAITING);
        expect(after.givenUp).toBe(3);                    // every report that did not fit is counted, none vanish
      } finally {
        Date.now = realNow;
      }
      // only a count is left: give up everything that waits, then see the count itself still go out on the timer
      report.resetErrorReports();
      let refuse = true;
      report.configureErrorReports(async (body: any) => {
        if (refuse) throw Object.assign(new Error("refused"), { status: 422 });
        sent.push(body.message);
      }, "ios");
      report.reportError("crash", new Error("malformed"));
      await jest.advanceTimersByTimeAsync(0);
      expect(report.errorReportBacklog()).toEqual({ waiting: 0, givenUp: 1 });
      refuse = false;
      await jest.advanceTimersByTimeAsync((report.RETRY_AFTER_MS as number[])[3]);
      expect(sent).toContain("1 error report(s) could not be sent and were given up");
      expect(report.errorReportBacklog()).toEqual({ waiting: 0, givenUp: 0 });
      report.resetErrorReports();
    } finally {
      jest.useRealTimers();
    }
  });

  test("a request sent as A that fails after B has signed in is reported without B's session", async () => {
    let token = "token-of-A";
    let fail: (e: any) => void = () => {};
    const fetchMock = jest.fn((url: any) => {
      if (String(url).endsWith("/api/client-errors")) return Promise.resolve(answer(202, {}));
      if (String(url).endsWith("/api/slow")) return new Promise((_res, rej) => { fail = rej; });  // A's request, still in flight
      return Promise.resolve(answer(200, { ok: true }));
    });
    jest.resetModules();
    jest.doMock("react-native", () => ({ Platform: { OS: "ios", select: (o: any) => o.ios ?? o.default } }));
    jest.doMock("@/src/utils/storage", () => ({ storage: { secureGet: async (k: string) => (k === "app.auth.token" ? token : ""), secureSet: async (k: string, v: string) => { if (k === "app.auth.token") token = v; return true; },
      secureRemove: async (k: string) => { if (k === "app.auth.token") token = ""; return true; } } }));
    jest.doMock("expo-file-system/legacy", () => ({}));
    jest.doMock("expo-sharing", () => ({}));
    (globalThis as any).fetch = fetchMock;
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const api = require("@/src/api");
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const report = require("@/src/utils/reportError");
    const slow = api.apiFetch("/api/slow");
    await settle();
    await api.endSession();
    await api.keepSession("token-of-B");      // B signs in while A's request is still waiting
    fail(new TypeError("Network request failed"));
    await expect(slow).rejects.toThrow("Network request failed");
    await settle(); await settle();
    const sent = fetchMock.mock.calls.filter((c: any[]) => String(c[0]).endsWith("/api/client-errors")) as any[];
    expect(sent).toHaveLength(1);
    expect(JSON.parse(sent[0][1].body)).toMatchObject({ action: "GET /api/slow" });
    expect(sent[0][1].headers.Authorization).toBeUndefined();   // A's failure, not sent as B
    expect(sent[0][1].credentials).toBe("omit");
    report.resetErrorReports();
  });

  test("on the web with cookie sessions, a report from an old session carries no cookie", async () => {
    let session = 1;
    const sent: any[] = [];
    const before = process.env.EXPO_PUBLIC_WEB_SESSION_COOKIE;
    process.env.EXPO_PUBLIC_WEB_SESSION_COOKIE = "true";
    try {
      jest.resetModules();
      jest.doMock("react-native", () => ({ Platform: { OS: "web", select: (o: any) => o.web ?? o.default } }));
      jest.doMock("@/src/utils/storage", () => ({ storage: { secureGet: async () => "", secureSet: async () => true, secureRemove: async () => true } }));
      jest.doMock("expo-file-system/legacy", () => ({}));
      jest.doMock("expo-sharing", () => ({}));
      (globalThis as any).fetch = jest.fn(async (url: any, init: any) => { sent.push({ url: String(url), init }); return answer(202, {}); });
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const api = require("@/src/api");
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const report = require("@/src/utils/reportError");
      expect(api.COOKIE_SESSION).toBe(true);
      report.reportError("crash", new Error("from this session"));
      await settle();
      expect(sent[sent.length - 1].init.credentials).toBe("include");   // the current session sends its cookie
      report.reportError("crash", new Error("from an earlier session"), { session: session - 1 - 1000 });
      await settle();
      expect(sent[sent.length - 1].init.credentials).toBe("omit");      // an old one sends none
      expect(sent[sent.length - 1].init.headers["X-Session-Transport"]).toBeUndefined();
      report.resetErrorReports();
      session += 1;
    } finally {
      if (before === undefined) delete process.env.EXPO_PUBLIC_WEB_SESSION_COOKIE; else process.env.EXPO_PUBLIC_WEB_SESSION_COOKIE = before;
    }
  });
});
