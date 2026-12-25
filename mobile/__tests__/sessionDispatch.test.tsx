/**
 * #252 re-review: a request goes out under the session (and dealership) it was asked for, or not at all. A switch
 * while the token is being read stops it; a change decided under an earlier session (A → B, A → B → A) is refused;
 * a late 401 from an old session never signs out the new one; a confirmation answered just before a switch
 * dispatches nothing.
 */
import { beforeEach, describe, expect, jest, test } from "@jest/globals";

let mockToken = "tokA";
let mockRead: Promise<void> | null = null; // when set, reading the token waits for it
jest.mock("@/src/utils/storage", () => ({
  storage: {
    secureGet: async () => { if (mockRead) await mockRead; return mockToken; },
    secureSet: async (_k: string, v: string) => { mockToken = v; return true; },
    secureRemove: async () => { mockToken = ""; return true; },
  },
}));
jest.mock("expo-file-system/legacy", () => ({}));
jest.mock("expo-sharing", () => ({}));

/* eslint-disable @typescript-eslint/no-require-imports */
const api = require("@/src/api");
const { authGeneration } = require("@/src/context/authGeneration");
const { dialog } = require("@/src/components/feedback/dialog");
const { describeError, toast, subscribeToasts } = require("@/src/components/feedback/toast");
/* eslint-enable @typescript-eslint/no-require-imports */
const { Alert, Dimensions, Platform } = require("react-native");

type Reply = { status: number; body: unknown; retryAfter?: string };
let replies: ((r: Reply) => void)[] = [];
const sent: { url: string; headers: Record<string, string> }[] = [];
const fetchMock = jest.fn((url: string, init: any) => {
  sent.push({ url, headers: init.headers });
  return new Promise((resolve) => {
    replies.push((r) => resolve({ ok: r.status < 400, status: r.status, text: async () => JSON.stringify(r.body),
      headers: { get: (name: string) => name.toLowerCase() === "retry-after" ? r.retryAfter : null } }));
  });
});
(globalThis as any).fetch = fetchMock;

const deferRead = () => {
  let open: () => void = () => {};
  mockRead = new Promise<void>((r) => { open = r; });
  return () => { mockRead = null; open(); };
};
const flush = () => new Promise((r) => setTimeout(r, 0));
const signIn = (token: string) => api.keepSession(token);

beforeEach(async () => {
  sent.length = 0;
  replies = [];
  fetchMock.mockClear();
  mockRead = null;
  await signIn("tokA");
});

describe("requests go out under the session they were asked for", () => {
  test.each(["ios", "android", "web"])("only native API traffic needs a platform header (%s)", async (os) => {
    const original = Platform.OS;
    try {
      Platform.OS = os;
      const result = api.apiFetch("/api/stock");
      await flush();
      expect(sent[0].headers["X-TradeApp-Platform"]).toBe(os === "web" ? undefined : os);
      replies.shift()!({ status: 200, body: {} });
      await result;
    } finally {
      Platform.OS = original;
    }
  });

  test.each([
    ["ios", false, 390, "phone"], ["ios", true, 820, "tablet"], ["android", false, 412, "phone"], ["android", false, 800, "tablet"], ["web", false, 390, undefined],
  ] as [string, boolean, number, string | undefined][])("the app says whether it is on a phone or a tablet, at sign-in and renewal too (%s, iPad %s, %s wide)", async (os, pad, short, says) => {
    const original = Platform.OS;
    const wasPad = Object.getOwnPropertyDescriptor(Platform, "isPad");
    const screen = jest.spyOn(Dimensions, "get").mockReturnValue({ width: 1180, height: short, scale: 2, fontScale: 1 }); // on its side
    try {
      Platform.OS = os;
      Object.defineProperty(Platform, "isPad", { configurable: true, value: pad });
      for (const path of ["/api/auth/login", "/api/auth/renew"]) {
        sent.length = 0;
        const result = api.apiFetch(path, { method: "POST" });
        await flush();
        expect(sent[0].headers["X-TradeApp-Device"]).toBe(says);
        replies.shift()!({ status: 200, body: {} });
        await result;
      }
    } finally {
      Platform.OS = original;
      screen.mockRestore();
      if (wasPad) Object.defineProperty(Platform, "isPad", wasPad); else delete (Platform as { isPad?: boolean }).isPad;
    }
  });

  test("a refusal's code and wait reach the caller, so it can tell one turned away before handling (#1023 review)", async () => {
    const upload = api.apiFetch("/api/photo-uploads", { method: "POST", body: "bytes" });
    await flush();
    replies.shift()!({ status: 503, body: { detail: "busy", code: "NOT_ADMITTED" }, retryAfter: "5" });
    await expect(upload).rejects.toMatchObject({ status: 503, retryAfterMs: 5_000, data: { code: "NOT_ADMITTED" } });
  });

  test("a retry deadline pauses repeated polls in this session without replaying requests", async () => {
    const now = jest.spyOn(Date, "now").mockReturnValue(1_800_000_000_000);
    try {
      const first = api.apiFetch("/api/stock?page=1");
      await flush();
      replies.shift()!({ status: 429, body: {}, retryAfter: "60" });
      const refused: any = await first.catch((e: unknown) => e);
      expect(refused).toMatchObject({ status: 429, retryAfterMs: 60_000 });
      expect(refused.notSent).toBeUndefined(); // it was sent: only its answer says whether anything was stored
      // #1023 review: one held back by the deadline says it was never sent, so a photo upload may try it again later
      await expect(api.apiFetch("/api/stock?page=2")).rejects.toMatchObject({ status: 429, notSent: true });
      expect(sent).toHaveLength(1);
      now.mockReturnValue(1_800_000_060_000);
      const next = api.apiFetch("/api/stock");
      await flush();
      expect(sent).toHaveLength(2);
      replies.shift()!({ status: 429, body: {}, retryAfter: new Date(Date.now() + 30_000).toUTCString() });
      await expect(next).rejects.toMatchObject({ retryAfterMs: 30_000 });
      await signIn("tokB");
      const other = api.apiFetch("/api/stock");
      await flush();
      expect(sent).toHaveLength(3);
      replies.shift()!({ status: 200, body: { ok: true } });
      await expect(other).resolves.toEqual({ ok: true });
    } finally {
      now.mockRestore();
    }
  });
  test("a scan measurement (#261) whose credentials are read across a sign-in is not sent under the new account", async () => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { recordScan } = require("@/src/features/scan/scanEvents");
    const release = deferRead();
    recordScan({ result: "cancelled", ms_to_result: 10 }, { generation: authGeneration() });
    await signIn("tokB"); // B signs in while A's measurement reads the token
    release();
    await flush();
    expect(sent).toEqual([]);
    recordScan({ result: "live", ms_to_result: 10 }, { generation: authGeneration() }); // B's own goes out, as B
    await flush();
    expect(sent.map((s) => [s.url.endsWith("/api/scan-events"), s.headers.Authorization])).toEqual([[true, "Bearer tokB"]]);
  });

  test("a sign-in of another account while the token is read: nothing is sent", async () => {
    const release = deferRead();
    const request = api.apiFetch("/api/admin/dealers/d1/archive", { method: "POST" });
    await signIn("tokB"); // B signs in on this device meanwhile
    release();
    await expect(request).rejects.toMatchObject({ name: "SessionChanged", cancelled: true });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  test("a dealership switch while the token is read: nothing is sent with the wrong dealership", async () => {
    api.setActingDealership("DA");
    const release = deferRead();
    const request = api.apiFetch("/api/submissions/s1/deal", { method: "PATCH", body: "{}" });
    api.setActingDealership("DB");
    release();
    await expect(request).rejects.toMatchObject({ name: "SessionChanged" });
    expect(fetchMock).not.toHaveBeenCalled();
    api.setActingDealership(null);
  });

  test("a change decided under A is refused after A → B, and after A → B → A", async () => {
    const decided = authGeneration();
    await signIn("tokB");
    await expect(api.apiFetch("/api/drafts/x", { method: "DELETE", generation: decided })).rejects.toMatchObject({ name: "SessionChanged" });
    await signIn("tokA"); // the same account again: still a later session
    await expect(api.apiFetch("/api/drafts/x", { method: "DELETE", generation: decided })).rejects.toMatchObject({ name: "SessionChanged" });
    expect(fetchMock).not.toHaveBeenCalled();

    const now = authGeneration(); // decided under the current session: sent, with its token
    const ok = api.apiFetch("/api/drafts/x", { method: "DELETE", generation: now });
    await flush();
    expect(sent[0].headers.Authorization).toBe("Bearer tokA");
    replies[0]({ status: 200, body: { ok: true } });
    await expect(ok).resolves.toEqual({ ok: true });
  });

  test("a late 401 from an old session never signs out the new one; a current 401 does", async () => {
    const signOut = jest.fn();
    api.setUnauthorizedHandler(signOut);
    const old = api.apiFetch("/api/auth/me");
    await flush(); // sent with A's token
    await signIn("tokB");
    replies[0]({ status: 401, body: { detail: "Session ended" } });
    await expect(old).rejects.toMatchObject({ status: 401 });
    expect(signOut).not.toHaveBeenCalled();

    const current = api.apiFetch("/api/auth/me");
    await flush();
    replies[1]({ status: 401, body: { detail: "Session ended" } });
    await expect(current).rejects.toMatchObject({ status: 401 });
    expect(signOut).toHaveBeenCalledWith("Session ended");
    api.setUnauthorizedHandler(null);
  });

  test("a confirmation answered just before a switch dispatches nothing", async () => {
    let buttons: any[] = [];
    const spy = jest.spyOn(Alert, "alert").mockImplementation((_t: any, _m: any, b: any) => { buttons = b ?? []; });
    const generation = authGeneration(); // taken when asking, as the destructive confirms do
    const answer = dialog.confirm({ title: "Revoke access?", destructive: true });
    buttons[1].onPress(); // confirmed under A
    expect(await answer).toBe(true);
    await signIn("tokB"); // and B signs in before the change goes out
    await expect(api.apiFetch("/api/admin/partner-clients/p1/revoke", { method: "POST", generation }))
      .rejects.toMatchObject({ name: "SessionChanged" });
    expect(fetchMock).not.toHaveBeenCalled();
    spy.mockRestore();
  });

  test("a request stopped by a session change is quiet: no error toast", () => {
    let shown: unknown[] = [];
    const stop = subscribeToasts((l: unknown[]) => { shown = l; });
    toast.error("Couldn't revoke the API key", new api.SessionChanged());
    expect(shown).toHaveLength(0);
    expect(describeError(new api.SessionChanged()).detail).toMatch(/session changed/);
    stop();
  });

  test("a screen reloading as its user signs out gets a quiet 401; a failed sign-in still reports", async () => {
    let shown: unknown[] = [];
    const stop = subscribeToasts((l: unknown[]) => { shown = l; });
    await api.endSession(); // signed out: no token from here on
    await flush();
    expect(sent[0].url).toMatch(/\/api\/auth\/logout$/);  // the server is told (#717 review): the family is revoked
    replies.shift()!({ status: 200, body: { ok: true } });
    await flush();
    sent.length = 0;
    const board = api.apiFetch("/api/submissions/my").catch((e: any) => e);
    await flush();
    replies.shift()!({ status: 401, body: { detail: "Missing or invalid Authorization header" } });
    const quiet = await board;
    expect(sent[0].headers.Authorization).toBeUndefined();
    expect(quiet.status).toBe(401);
    expect(quiet.cancelled).toBe(true);
    toast.error("Couldn't load your submissions", quiet);
    expect(shown).toHaveLength(0);
    const signIn = api.apiFetch("/api/auth/login", { method: "POST", body: "{}" }).catch((e: any) => e);
    await flush();
    replies.shift()!({ status: 401, body: { detail: "Invalid email or password" } });
    const failed = await signIn;
    expect(failed.cancelled).toBeUndefined();
    toast.error("Couldn't sign in", failed);
    expect(shown).toHaveLength(1);
    stop();
  });
});
