/** #71, #320. The browser can install a cookie before a callback runs. Only a checked, accepted
 * reference selects a session, and only a 401 for the selected session can end it. */
import { afterEach, describe, expect, jest, test } from "@jest/globals";

const first = `web:${"a".repeat(32)}:${"1".repeat(32)}`;
const rotated = `web:${"a".repeat(32)}:${"2".repeat(32)}`;
const other = `web:${"b".repeat(32)}:${"3".repeat(32)}`;
const paired = first.replace("web:", "web2:");
const pairedNext = rotated.replace("web:", "web2:");
const key = "app.auth.token";
const pending = "app.auth.pendingLogout";
const originalFetch = globalThis.fetch;
const flush = () => new Promise((r) => setTimeout(r, 0));
const session = (ref: string) => ({ token: null, session: "cookie", session_ref: ref });
const answer = (status: number, body = {}) => ({ status, ok: status < 400, text: async () => JSON.stringify(body) });

function load(stored = "", os: "web" | "ios" = "web", cookie = true) {
  process.env.EXPO_PUBLIC_WEB_SESSION_COOKIE = cookie ? "true" : "";
  jest.resetModules();
  const store = new Map<string, string>([[key, stored]]);
  jest.doMock("react-native", () => ({ Platform: { OS: os, select: (o: any) => o[os] ?? o.default } }));
  jest.doMock("@/src/utils/storage", () => ({
    storage: {
      secureGet: async (k: string) => store.get(k) || "",
      secureSet: async (k: string, value: string) => { store.set(k, value); return true; },
      secureRemove: async (k: string) => { store.delete(k); return true; },
    },
  }));
  jest.doMock("expo-file-system/legacy", () => ({}));
  jest.doMock("expo-sharing", () => ({}));
  const send = jest.fn(async (_url: string, _init: any): Promise<any> => answer(200));
  (globalThis as any).fetch = send;
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const api = require("@/src/api");
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { authGeneration } = require("@/src/context/authGeneration");
  return { api, authGeneration, store, send };
}

afterEach(() => {
  delete process.env.EXPO_PUBLIC_WEB_SESSION_COOKIE;
  globalThis.fetch = originalFetch;
});

describe("short access and rotating refresh proofs", () => {
  const startup = { user: { id: "u" }, session_info: { user_id: "u", family: "f", idle_seconds: 1800, warn_seconds: 300,
    expires_at: 2500, server_time: 1000 } };
  const pair = { token: "test.refresh.proof", access_token: "test.access.proof", access_seconds: 120 };

  test("a native sign-in keeps only the refresh proof in secure storage, including on rotation and logout", async () => {
    const { api, send, store, authGeneration } = load("", "ios");
    send.mockResolvedValueOnce(answer(200, { ...startup, ...pair }));
    const login = await api.apiFetch("/api/auth/login", { method: "POST" });
    expect(send.mock.calls[0][0]).toMatch(/login\?startup=1&split=1$/);
    expect(login.access_token).toBeUndefined();
    await api.keepSession(login.token);
    expect(store.get(key)).toBe("refresh:" + pair.token);
    expect((await api.withSession()).headers.Authorization).toBe("Bearer " + pair.access_token);
    expect(send).toHaveBeenCalledTimes(1);
    send.mockResolvedValueOnce(answer(200, { ...pair, token: "test.next.refresh", access_token: "test.next.access" }));
    const rotated = await api.apiFetch("/api/auth/renew", { method: "POST" });
    expect(send.mock.calls[1][1].headers.Authorization).toBe("Bearer " + pair.token);
    expect(await api.renewSession(rotated.token, authGeneration(), login.token)).toBe(true);
    expect((await api.withSession()).headers.Authorization).toBe("Bearer test.next.access");
    await api.endSession();
    await flush();
    expect(send.mock.calls[2][1].headers.Authorization).toBe("Bearer test.next.refresh");
    expect(store.has(key)).toBe(false);
    expect((await api.withSession()).headers.Authorization).toBeUndefined();
  });

  test("cold native restore validates, receives the user and gets access in one request", async () => {
    const { api, send } = load("refresh:" + pair.token, "ios");
    send.mockResolvedValueOnce(answer(200, { ...startup, access_token: pair.access_token, access_seconds: 120 }));
    expect((await api.apiFetch("/api/auth/me?startup=1")).user).toEqual(startup.user);
    expect(send.mock.calls[0][0]).toMatch(/access\?startup=1$/);
    expect(send.mock.calls[0][1]).toMatchObject({ method: "POST", headers: { Authorization: "Bearer " + pair.token } });
    expect((await api.withSession()).headers.Authorization).toBe("Bearer " + pair.access_token);
    expect(send).toHaveBeenCalledTimes(1);
  });

  test("concurrent requests share an exchange but no response or idle renewal", async () => {
    const { api, send } = load("refresh:" + pair.token, "ios");
    send.mockResolvedValueOnce(answer(200, { access_token: pair.access_token, access_seconds: 120 }));
    await Promise.all([api.apiFetch("/api/cars"), api.apiFetch("/api/save", { method: "POST" }), api.withSession()]);
    expect(send.mock.calls[0][0]).toMatch(/auth\/access$/);
    expect(send.mock.calls.map(([url]) => url.split("/api/")[1]).sort()).toEqual(["auth/access", "cars", "save"]);
    for (const [, req] of send.mock.calls.slice(1)) expect(req.headers.Authorization).toBe("Bearer " + pair.access_token);
  });

  test("resume shares one expired access exchange with a tap and skips switched sessions", async () => {
    const { api, send, store } = load(paired);
    const now = jest.spyOn(Date, "now").mockReturnValue(1_800_000_000_000);
    try {
      send.mockResolvedValueOnce(answer(200, { ...startup, access_seconds: 120 }));
      await api.apiFetch("/api/auth/me?startup=1");
      await api.prepareAccessOnResume();
      expect(send).toHaveBeenCalledTimes(1);
      now.mockReturnValue(1_800_000_125_000);
      send.mockResolvedValueOnce(answer(200, { access_seconds: 120 }));
      await Promise.all([api.prepareAccessOnResume(), api.prepareAccessOnResume(), api.apiFetch("/api/cars")]);
      expect(send.mock.calls.map(([url]) => url.split("/api/")[1])).toEqual(["auth/access?startup=1", "auth/access", "cars"]);
      now.mockReturnValue(1_800_000_250_000);
      store.set(key, pairedNext);
      await api.prepareAccessOnResume();
      expect(send).toHaveBeenCalledTimes(3);
    } finally { now.mockRestore(); }
  });

  test("expired access is exchanged before a write and a rejected write is never replayed", async () => {
    const { api, send } = load(paired);
    const now = jest.spyOn(Date, "now").mockReturnValue(1_800_000_000_000);
    try {
      send.mockResolvedValueOnce(answer(200, { ...startup, access_seconds: 120 }));
      await api.apiFetch("/api/auth/me?startup=1");
      now.mockReturnValue(1_800_000_110_000);
      send.mockResolvedValueOnce(answer(200, { access_seconds: 120 })).mockResolvedValueOnce(answer(401));
      await expect(api.apiFetch("/api/save", { method: "POST" })).rejects.toMatchObject({ status: 401 });
      expect(send.mock.calls.map(([url]) => url.split("/api/")[1])).toEqual(["auth/access?startup=1", "auth/access", "save"]);
      for (const [, req] of send.mock.calls) {
        expect(req.headers["X-Session-Reference"]).toBe(paired);
        expect(req.headers.Authorization).toBeUndefined();
        expect(req.credentials).toBe("include");
      }
    } finally { now.mockRestore(); }
  });

  test("a revoked cookie cannot fall back to sending a mutation or to a bearer", async () => {
    const { api, send } = load(paired);
    const ended = jest.fn();
    api.setUnauthorizedHandler(ended);
    send.mockResolvedValueOnce(answer(401));
    await expect(api.apiFetch("/api/save", { method: "POST" })).rejects.toMatchObject({ status: 401, notSent: true });
    expect(ended).toHaveBeenCalledTimes(1);
    expect(send).toHaveBeenCalledTimes(1);
  });

  test("an exchange interrupted by another tab rotating cannot authorize a queued write or end the tab", async () => {
    const { api, send, store } = load(paired);
    const ended = jest.fn();
    api.setUnauthorizedHandler(ended);
    let release!: (response: unknown) => void;
    send.mockImplementationOnce(() => new Promise(resolve => { release = resolve; }));
    const save = api.apiFetch("/api/save", { method: "POST" });
    await flush();
    store.set(key, pairedNext);
    release(answer(401));
    await expect(save).rejects.toMatchObject({ cancelled: true });
    expect(ended).not.toHaveBeenCalled();
    expect(send).toHaveBeenCalledTimes(1);
  });

  test("logout during a native access exchange drops the result without sending the original mutation", async () => {
    const { api, send, store } = load("refresh:" + pair.token, "ios");
    let release!: (response: unknown) => void;
    send.mockImplementationOnce(() => new Promise(resolve => { release = resolve; }));
    const save = api.apiFetch("/api/save", { method: "POST" });
    await flush();
    await api.endSession();
    release(answer(200, { access_token: pair.access_token, access_seconds: 120 }));
    await expect(save).rejects.toMatchObject({ cancelled: true });
    expect(send.mock.calls.map(([url]) => url.split("/api/")[1])).toEqual(["auth/access", "auth/logout"]);
    expect(store.has(key)).toBe(false);
  });

  test("a 401 for an expired access proof cannot end a successfully exchanged session", async () => {
    const { api, send } = load(paired);
    const ended = jest.fn();
    api.setUnauthorizedHandler(ended);
    const now = jest.spyOn(Date, "now").mockReturnValue(1_800_000_000_000);
    try {
      send.mockResolvedValueOnce(answer(200, { ...startup, access_seconds: 120 }));
      await api.apiFetch("/api/auth/me?startup=1");
      let release!: (response: unknown) => void;
      send.mockImplementationOnce(() => new Promise(resolve => { release = resolve; }));
      const read = api.apiFetch("/api/cars");
      await flush();
      now.mockReturnValue(1_800_000_125_000);
      send.mockResolvedValueOnce(answer(200, { access_seconds: 120 }));
      await api.withSession();
      release(answer(401));
      await expect(read).rejects.toMatchObject({ cancelled: true });
      expect(ended).not.toHaveBeenCalled();
    } finally { now.mockRestore(); }
  });

  test("browser split answers reject a leaked access proof and missing expiry", async () => {
    const { api, send, store } = load();
    send.mockResolvedValueOnce(answer(200, { ...session(paired), access_token: pair.access_token, access_seconds: 120 }));
    await expect(api.apiFetch("/api/auth/login", { method: "POST" })).rejects.toThrow("Web sign-in is unavailable");
    send.mockResolvedValueOnce(answer(200, session(paired)));
    await expect(api.apiFetch("/api/auth/login", { method: "POST" })).rejects.toThrow("Could not verify");
    expect(store.get(key)).toBe("");
  });

  test("legacy browser builds do not opt in and a signed out launch sends nothing", async () => {
    const { api, send } = load("", "web", false);
    await expect(api.apiFetch("/api/auth/me?startup=1")).rejects.toMatchObject({ cancelled: true });
    expect(send).not.toHaveBeenCalled();
    await api.apiFetch("/api/auth/login", { method: "POST" });
    expect(send.mock.calls[0][0]).toMatch(/login\?startup=1$/);
  });

  test("private launch hands off exactly once, including when the response beats the first render", async () => {
    const { send, authGeneration } = load(paired);
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { warmSession, launchRead } = require("@/src/features/session/launch");
    send.mockResolvedValue(answer(200, { ...startup, access_seconds: 120 }));
    warmSession();
    await flush();
    expect(send).toHaveBeenCalledTimes(1);
    expect((await launchRead(authGeneration())).user).toEqual(startup.user);
    expect(send).toHaveBeenCalledTimes(1);
    await launchRead(authGeneration());
    expect(send).toHaveBeenCalledTimes(2);
  });

  test("a sign-out before mount invalidates the warm profile", async () => {
    const { api, send, authGeneration } = load(paired);
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { warmSession, launchRead } = require("@/src/features/session/launch");
    send.mockResolvedValueOnce(answer(200, { ...startup, access_seconds: 120 }));
    warmSession();
    await flush();
    await api.endSession();
    await expect(launchRead(authGeneration())).rejects.toMatchObject({ cancelled: true });
    expect(send.mock.calls.filter(([url]) => url.endsWith("/auth/access?startup=1"))).toHaveLength(1);
  });

  test("a newer selector cannot use another tab's warm profile even in the same family", async () => {
    const { authGeneration, store, send } = load(paired);
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { warmSession, launchRead } = require("@/src/features/session/launch");
    send.mockResolvedValueOnce(answer(200, { ...startup, access_seconds: 120 }))
      .mockResolvedValueOnce(answer(200, { ...startup, access_seconds: 120, updated: true }));
    warmSession();
    await flush();
    store.set(key, pairedNext);
    expect((await launchRead(authGeneration())).updated).toBe(true);
    expect(send).toHaveBeenCalledTimes(2);
  });
});

describe("credentials on each request", () => {
  test("native and legacy web clients keep the bearer transport", async () => {
    for (const [os, enabled] of [["ios", true], ["web", false]] as const) {
      const { api } = load("native", os, enabled);
      const init = await api.withSession();
      expect(api.COOKIE_SESSION).toBe(false);
      expect(init.headers.Authorization).toBe("Bearer native");
      expect(init.credentials).toBeUndefined();
    }
  });

  test("cookie builds discard a legacy bearer and never save an unexpected bearer response", async () => {
    const { api, send, store } = load("legacy");
    const init = await api.withSession();
    expect(init.credentials).toBe("include");
    expect(init.headers).toEqual({ "X-Session-Transport": "cookie" });
    await flush();
    expect(send.mock.calls[0][0]).toMatch(/auth\/logout$/);
    expect(send.mock.calls[0][1].credentials).toBe("omit");
    send.mockResolvedValueOnce(answer(200, { token: "legacy-answer" }));
    await expect(api.apiFetch("/api/auth/login", { method: "POST" })).rejects.toThrow("Web sign-in is unavailable");
    await expect(api.keepSession(null)).rejects.toMatchObject({ cancelled: true });
    await expect(api.keepSession(first)).rejects.toMatchObject({ cancelled: true });
    expect(store.has(key)).toBe(false);
    expect(store.has(pending)).toBe(false);
  });

  test("an offline first launch removes legacy logout proofs from persistent storage", async () => {
    const { api, send, store } = load();
    store.set(pending, JSON.stringify(["legacy-proof", first]));
    send.mockRejectedValue(new Error("Offline"));
    expect(await api.storedToken()).toBe("");
    await flush();
    expect(JSON.parse(store.get(pending)!)).toEqual([first]);
    expect(send.mock.calls.map(([, request]) => request.headers.Authorization)).toContain("Bearer legacy-proof");
  });

  test("issue, renew without changing generation, send the family, and leave grants alone", async () => {
    const { api, send, store, authGeneration } = load();
    send.mockResolvedValueOnce(answer(200, session(first)));
    const data = await api.apiFetch("/api/auth/login?startup=1", { method: "POST" });
    expect(await api.storedToken()).toBe("");
    await api.keepSession(data.token);
    const gen = authGeneration();
    expect(store.get(key)).toBe(first);
    api.setSessionFamily("family");
    send.mockResolvedValueOnce(answer(200, session(rotated)));
    const next = await api.apiFetch("/api/auth/renew", { method: "POST", generation: gen });
    const headers = send.mock.calls[1][1].headers;
    expect(headers).toMatchObject({ "X-Session-Reference": first, "X-Session-Family": "family", "X-Session-Transport": "cookie" });
    expect(headers.Authorization).toBeUndefined();
    expect(await api.renewSession(next.token, gen, first)).toBe(true);
    expect(authGeneration()).toBe(gen);
    expect(store.get(key)).toBe(rotated);
    send.mockResolvedValueOnce(answer(200, { token: "grant" }));
    expect((await api.apiFetch("/api/auth/download-grant", { method: "POST" })).token).toBe("grant");
    expect(send.mock.calls[2][1].headers["X-Session-Reference"]).toBe(rotated);
  });

  test("a late renewal or logout cannot replace another tab's new sign-in", async () => {
    const { api, store, send, authGeneration } = load(first);
    const gen = authGeneration();
    send.mockResolvedValueOnce(answer(200, session(rotated)));
    const response = await api.apiFetch("/api/auth/renew", { method: "POST" });
    store.set(key, other);
    expect(await api.renewSession(response.token, gen, first)).toBe(false);
    await api.endSession();
    await flush();
    expect(send.mock.calls[1][1].headers["X-Session-Reference"]).toBe(first);
    expect(store.get(key)).toBe(other);
  });

  test("a delayed sign-in callback cannot restore a signed-out session", async () => {
    const { api, send, store } = load();
    send.mockResolvedValueOnce(answer(200, session(first)));
    const data = await api.apiFetch("/api/auth/login", { method: "POST" });
    await api.endSession();
    await expect(api.keepSession(data.token)).rejects.toMatchObject({ cancelled: true });
    expect(store.get(key)).toBeUndefined();
  });

  test("an unconfirmed cookie logout retries its reference without signing the page back in", async () => {
    const { api, send, store } = load(first);
    send.mockResolvedValueOnce(answer(503));
    await api.endSession();
    await flush();
    expect(JSON.parse(store.get(pending)!)).toEqual([first]);
    expect(store.get(key)).toBeUndefined();
    await api.apiFetch("/api/app-config");
    await flush();
    expect(send.mock.calls[1][1].headers["X-Session-Reference"]).toBeUndefined();
    expect(send.mock.calls[2][1].headers["X-Session-Reference"]).toBe(first);
    expect(store.has(pending)).toBe(false);
  });
});

describe("cookie mode sign-out notices", () => {
  test("an in-flight 401 from before sign-out and a signed-out read are both quiet", async () => {
    const { api, send } = load(first);
    const ended = jest.fn();
    api.setUnauthorizedHandler(ended);
    let release!: (response: unknown) => void;
    send.mockImplementationOnce(() => new Promise(resolve => { release = resolve; }));
    const late = api.apiFetch("/api/cars").catch((e: any) => e);
    await flush();
    await api.endSession();
    await flush();
    release(answer(401));
    expect(await late).toMatchObject({ status: 401, cancelled: true });
    send.mockResolvedValueOnce(answer(401));
    await expect(api.apiFetch("/api/cars")).rejects.toMatchObject({ status: 401, cancelled: true });
    expect(ended).not.toHaveBeenCalled();
  });

  test("a genuine expiry still signs out with the server's reason", async () => {
    const { api, send } = load(first);
    const ended = jest.fn();
    api.setUnauthorizedHandler(ended);
    send.mockResolvedValueOnce(answer(401, { detail: "Sign in again." }));
    await expect(api.apiFetch("/api/cars")).rejects.toMatchObject({ status: 401 });
    expect(ended).toHaveBeenCalledWith("Sign in again.");
  });
});
