/**
 * Nothing fails silently (#290): a request that fails or a server error is reported, once, without the query string
 * or any body; a report never throws; and a failing report never reports itself.
 */
import { afterEach, beforeEach, describe, expect, jest, test } from "@jest/globals";

function loadApi(fetchImpl: any) {
  jest.resetModules();
  jest.doMock("react-native", () => ({ Platform: { OS: "ios", select: (o: any) => o.ios ?? o.default } }));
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
    const { api } = loadApi(fetchMock);
    await expect(api.apiFetch("/api/anything")).rejects.toThrow("offline");
    await settle();
    expect(fetchMock.mock.calls.filter((c: any[]) => String(c[0]).endsWith("/api/client-errors"))).toHaveLength(1);
    expect(warn).toHaveBeenCalled();  // the console is the last place left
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
});
