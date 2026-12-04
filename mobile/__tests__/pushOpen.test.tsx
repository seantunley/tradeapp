/** A tapped notification is kept on the device and opened once the app is ready, for the session that looked it up:
 *  never for another account, never after a sign-out or switch midway, never twice, never older than a day or dated
 *  in the future, and only to the app's own places. Transient failures are kept and tried again with the first time. */
import { beforeEach, describe, expect, it, jest } from "@jest/globals";
import AsyncStorage from "@react-native-async-storage/async-storage";

type Call = { path: string; generation?: number; settle: { ok: (v: unknown) => void; fail: (e: unknown) => void } };
const mockCalls: Call[] = [];
let mockAnswer: ((path: string) => Promise<any>) | null = null; // when set, answers at once; otherwise deferred
jest.mock("@/src/api", () => ({
  apiFetch: (path: string, init?: { generation?: number }) => {
    if (mockAnswer) {
      mockCalls.push({ path, generation: init?.generation, settle: { ok: () => {}, fail: () => {} } });
      return mockAnswer(path);
    }
    return new Promise((ok, fail) => { mockCalls.push({ path, generation: init?.generation, settle: { ok, fail } }); });
  },
}));

/* eslint-disable import/first */
import { act, renderHook } from "@testing-library/react-native";
import { AppState } from "react-native";
import { authGeneration, bumpAuthGeneration } from "@/src/context/authGeneration";
import {
  KEEP_MS, clearPendingPush, noteLaunchTap, notePushTap, openPendingPushEvent, safeTarget, usePushOpen,
} from "@/src/features/notifications/pushOpen";
import { storage } from "@/src/utils/storage";
/* eslint-enable import/first */

const KEY = "tradeapp.push.pendingOpen";
const err = (status?: number) => Object.assign(new Error("x"), status ? { status } : {});
const answer = (fn: (path: string) => Promise<any>) => { mockAnswer = fn; };
const kept = async () => { const raw = await storage.getItem<string>(KEY, ""); return raw ? JSON.parse(raw) : null; };
const flush = () => new Promise((r) => setTimeout(r, 0));
let n = 0;
const ev = () => `e${++n}`; // a fresh event id per tap (the same id within a minute counts once)

beforeEach(async () => {
  mockCalls.length = 0;
  mockAnswer = null;
  await AsyncStorage.clear();
});

describe("opening a tapped notification", () => {
  it("opens it when ready, for this session's lookup", async () => {
    answer(async () => ({ action_url: "/rewards" }));
    await notePushTap(ev());
    const go = jest.fn();
    await openPendingPushEvent(go);
    expect(mockCalls[0].path).toMatch(/^\/api\/push\/events\/e\d+$/);
    expect(mockCalls[0].generation).toBe(authGeneration());
    expect(go).toHaveBeenCalledWith("/rewards");
    expect(await kept()).toBeNull();
  });

  it("keeps a tap made signed out and opens it after the sign-in, once", async () => {
    answer(async () => { throw err(401); });
    await notePushTap(ev());
    const go = jest.fn();
    await openPendingPushEvent(go);
    expect(go).not.toHaveBeenCalled();
    bumpAuthGeneration(); // signed in
    answer(async () => ({ action_url: "/(app)/vehicle/v1" }));
    await openPendingPushEvent(go);
    expect(go).toHaveBeenCalledWith("/(app)/vehicle/v1");
    go.mockClear();
    await openPendingPushEvent(go);
    expect(go).not.toHaveBeenCalled();
  });

  it("opens nothing for another account, and forgets it", async () => {
    answer(async () => { throw err(404); });
    await notePushTap(ev());
    const go = jest.fn();
    await openPendingPushEvent(go);
    expect(go).not.toHaveBeenCalled();
    expect(await kept()).toBeNull();
  });

  it("an account switch between the answer and navigating opens nothing; the new session looks it up itself", async () => {
    await notePushTap(ev());
    const go = jest.fn();
    const opening = openPendingPushEvent(go);
    await flush();
    bumpAuthGeneration(); // signed out and another account signed in while the answer was on its way
    mockCalls[0].settle.ok({ action_url: "/rewards" });
    await opening;
    expect(go).not.toHaveBeenCalled();
    expect(await kept()).not.toBeNull(); // kept: the next session asks the server again (another account's: 404)
    answer(async () => { throw err(404); });
    await openPendingPushEvent(go);
    expect(mockCalls).toHaveLength(2);
    expect(go).not.toHaveBeenCalled();
  });

  it("not ready by the answer (left the app screens): not opened, kept", async () => {
    answer(async () => ({ action_url: "/cover" }));
    await notePushTap(ev());
    const go = jest.fn();
    await openPendingPushEvent(go, () => false);
    expect(go).not.toHaveBeenCalled();
    expect(await kept()).not.toBeNull();
    await openPendingPushEvent(go, () => true);
    expect(go).toHaveBeenCalledWith("/cover");
  });

  it("the same tap twice (live listener and launch response) and overlapping opens: one lookup, one navigation", async () => {
    answer(async () => ({ action_url: "/history" }));
    const id = ev();
    await notePushTap(id);
    await notePushTap(id); // the cold-start response for the same tap
    const go = jest.fn();
    await Promise.all([openPendingPushEvent(go), openPendingPushEvent(go)]);
    expect(mockCalls).toHaveLength(1);
    expect(go).toHaveBeenCalledTimes(1);
  });

  it("a newer tap kept while an older one is looked up is never removed by the older one", async () => {
    await notePushTap(ev());
    const go = jest.fn();
    const first = openPendingPushEvent(go);
    await flush();
    const newer = ev();
    await notePushTap(newer);
    mockCalls[0].settle.fail(err(404)); // the older one: not this account's
    await first;
    expect((await kept()).id).toBe(newer); // still there
    answer(async () => ({ action_url: "/covers/c1" }));
    await openPendingPushEvent(go); // RootNavigation is told of the newer tap and opens it
    expect(mockCalls.map((c) => c.path).pop()).toBe(`/api/push/events/${newer}`);
    expect(go).toHaveBeenCalledWith("/covers/c1");
    expect(await kept()).toBeNull();
  });

  it("signing out on purpose drops the kept tap", async () => {
    await notePushTap(ev());
    await clearPendingPush();
    const go = jest.fn();
    await openPendingPushEvent(go);
    expect(mockCalls).toHaveLength(0);
  });

  it("drops a kept tap older than a day, or dated in the future", async () => {
    await notePushTap(ev());
    const now = Date.now();
    const spy = jest.spyOn(Date, "now").mockReturnValue(now + KEEP_MS + 1000);
    await openPendingPushEvent(jest.fn());
    spy.mockRestore();
    expect(await kept()).toBeNull();
    await storage.setItem(KEY, JSON.stringify({ tap: "t1", id: "ef", at: Date.now() + 60 * 60 * 1000 }));
    await openPendingPushEvent(jest.fn());
    expect(mockCalls).toHaveLength(0);
    expect(await kept()).toBeNull();
  });

  it("offline, busy (429) or failing (5xx): kept with its first time and tried again", async () => {
    for (const failure of [err(), err(429), err(503)]) {
      await notePushTap(ev());
      const first = (await kept()).at;
      answer(async () => { throw failure; });
      await openPendingPushEvent(jest.fn());
      expect((await kept()).at).toBe(first); // the day counts from the tap, not from the retry
    }
    answer(async () => ({ action_url: "/submissions" }));
    const go = jest.fn();
    await openPendingPushEvent(go); // the app came back to the foreground
    expect(go).toHaveBeenCalledWith("/submissions");
  });

  it("only the app's own places are opened", async () => {
    for (const url of ["https://evil.example/x", "http://app.tradeapp.co.za/", "//evil.example", "javascript:alert(1)",
      "/(auth)/login", "https://tradeapp.co.za@evil.example/", "/rewards/../../x"]) {
      expect(safeTarget(url)).toBeNull();
    }
    for (const url of ["/rewards", "/(app)/vehicle/v1", "/covers/abc-1", "/cover", "https://app.tradeapp.co.za/help"]) {
      expect(safeTarget(url)).toBe(url);
    }
    answer(async () => ({ action_url: "https://evil.example/phish" }));
    await notePushTap(ev());
    const go = jest.fn();
    await openPendingPushEvent(go);
    expect(go).not.toHaveBeenCalled();
    expect(await kept()).toBeNull();
  });
});

describe("when it opens (RootNavigation) and the tap that launched the app", () => {
  it("only once signed in on an app screen, however slow the sign-in; again on a new tap and on the foreground", async () => {
    let foreground: (s: string) => void = () => {};
    const spy = jest.spyOn(AppState, "addEventListener").mockImplementation((_e: any, fn: any) => {
      foreground = fn;
      return { remove: () => {} } as any;
    });
    answer(async () => { throw err(503); }); // the server is busy at first
    await notePushTap(ev());
    const go = jest.fn();
    const hook = await renderHook(({ ready, user }: { ready: boolean; user?: string }) => usePushOpen(ready, user, go),
      { initialProps: { ready: false, user: undefined as string | undefined } });
    await act(async () => { await flush(); });
    expect(mockCalls).toHaveLength(0); // on the sign-in screen: nothing looked up
    await act(async () => { await hook.rerender({ ready: true, user: "u1" }); await flush(); }); // signed in, in the app
    expect(mockCalls).toHaveLength(1);
    expect(go).not.toHaveBeenCalled(); // 503: kept
    answer(async () => ({ action_url: "/rewards" }));
    await act(async () => { foreground("active"); await flush(); });
    expect(go).toHaveBeenCalledWith("/rewards");
    answer(async () => ({ action_url: "/cover" }));
    await act(async () => { await notePushTap(ev()); await flush(); }); // a new tap while in the app opens at once
    expect(go).toHaveBeenLastCalledWith("/cover");
    await act(async () => { await hook.rerender({ ready: false, user: undefined }); });
    spy.mockRestore();
  });

  it("the launching tap is kept once and consumed, even when the live listener reports it too", async () => {
    const id = ev();
    const response = { notification: { request: { content: { data: { event_id: id } } } } };
    const clear = jest.fn();
    const launch = { getLastNotificationResponseAsync: async () => response, clearLastNotificationResponse: clear };
    await notePushTap(id); // the live listener got it first
    await noteLaunchTap(launch);
    expect(clear).toHaveBeenCalledTimes(1);
    answer(async () => ({ action_url: "/history" }));
    const go = jest.fn();
    await openPendingPushEvent(go);
    await openPendingPushEvent(go);
    expect(mockCalls).toHaveLength(1);
    expect(go).toHaveBeenCalledTimes(1);
    await noteLaunchTap({ getLastNotificationResponseAsync: async () => null, clearLastNotificationResponse: clear });
    expect(clear).toHaveBeenCalledTimes(1); // nothing launched it: nothing to consume
  });
});
