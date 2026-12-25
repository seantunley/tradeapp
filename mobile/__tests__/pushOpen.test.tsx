/** A tapped notification is kept on the device and opened once the app is ready, for the session that looked it up:
 *  never for another account, never after a sign-out or switch midway, never when superseded or cleared, never twice,
 *  never older than a day or dated in the future, and only to the paths the server sends. Transient failures are kept
 *  and tried again with the first time. */
import { beforeEach, describe, expect, it, jest } from "@jest/globals";
import AsyncStorage from "@react-native-async-storage/async-storage";
import fs from "fs";
import path from "path";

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
  KEEP_MS, clearPendingPush, noteLaunchTap, notePushTap, noteResponse, openPendingPushEvent, safeTarget, usePushOpen,
} from "@/src/features/notifications/pushOpen";
import { storage } from "@/src/utils/storage";
/* eslint-enable import/first */

const KEY = "tradeapp.push.pendingOpen";
const err = (status?: number) => Object.assign(new Error("x"), status ? { status } : {});
const answer = (fn: (path: string) => Promise<any>) => { mockAnswer = fn; };
const kept = async () => { const raw = await storage.getItem<string>(KEY, ""); return raw ? JSON.parse(raw) : null; };
const flush = () => new Promise((r) => setTimeout(r, 0));
let n = 0;
const ev = () => `e${++n}`; // a fresh event id per tap (an id noted in the last day isn't noted again)
const response = (id: string) => ({ notification: { request: { content: { data: { event_id: id } } } } });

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
    answer(async () => ({ action_url: "/vehicle/v1" }));
    await openPendingPushEvent(go);
    expect(go).toHaveBeenCalledWith("/vehicle/v1");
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

  it("a 404 answered to the old session after a switch is not the new session's answer: kept", async () => {
    await notePushTap(ev());
    const opening = openPendingPushEvent(jest.fn());
    await flush();
    bumpAuthGeneration(); // the account it may belong to signs in
    mockCalls[0].settle.fail(err(404));
    await opening;
    expect(await kept()).not.toBeNull();
  });

  it("an account switch between the answer and navigating opens nothing; the new session looks it up itself", async () => {
    await notePushTap(ev());
    const go = jest.fn();
    const opening = openPendingPushEvent(go);
    await flush();
    bumpAuthGeneration();
    mockCalls[0].settle.ok({ action_url: "/rewards" });
    await opening;
    expect(go).not.toHaveBeenCalled();
    expect(await kept()).not.toBeNull();
    answer(async () => { throw err(404); });
    await openPendingPushEvent(go);
    expect(mockCalls).toHaveLength(2);
    expect(go).not.toHaveBeenCalled();
    expect(await kept()).toBeNull();
  });

  it("a switch while the claim removes the tap: nothing opens and the tap is put back", async () => {
    answer(async () => ({ action_url: "/cover" }));
    await notePushTap(ev());
    const before = await kept();
    const remove = storage.removeItem.bind(storage);
    const spy = jest.spyOn(storage, "removeItem").mockImplementationOnce(async (k: string) => {
      bumpAuthGeneration(); // signed out while the removal was being written
      return remove(k);
    });
    const go = jest.fn();
    await openPendingPushEvent(go);
    spy.mockRestore();
    expect(go).not.toHaveBeenCalled();
    expect(await kept()).toEqual(before);
  });

  it("navigation runs in the same tick as the claim's last check: a switch queued right after it can't come between", async () => {
    answer(async () => ({ action_url: "/cover" }));
    await notePushTap(ev());
    const looked = authGeneration();
    let armed = false;
    const remove = storage.removeItem.bind(storage);
    const spy = jest.spyOn(storage, "removeItem").mockImplementationOnce(async (k: string) => {
      const done = await remove(k);
      armed = true; // from the last check on, every check queues a switch
      return done;
    });
    const ready = () => {
      if (armed) void Promise.resolve().then(() => bumpAuthGeneration());
      return true;
    };
    let seen = -1;
    await openPendingPushEvent(() => { seen = authGeneration(); }, ready);
    spy.mockRestore();
    expect(seen).toBe(looked); // opened in the session that looked it up, before the switch
    expect(authGeneration()).toBe(looked + 1);
  });

  it("a switch while a 404 reads the tap, or removes it: the tap stays for the new session", async () => {
    answer(async () => { throw err(404); });
    const get = storage.getItem.bind(storage) as any;
    const remove = storage.removeItem.bind(storage) as any;
    const switching = (fn: any) => async (...a: any[]) => {
      const r = await fn(...a);
      bumpAuthGeneration();
      return r;
    };
    const spies = [
      () => (jest.spyOn(storage, "getItem") as any).mockImplementationOnce(get).mockImplementationOnce(switching(get)),
      () => (jest.spyOn(storage, "removeItem") as any).mockImplementationOnce(switching(remove)),
    ];
    for (const spyOn of spies) {
      await notePushTap(ev());
      const before = await kept();
      const spy = spyOn();
      await openPendingPushEvent(jest.fn());
      spy.mockRestore();
      expect(await kept()).toEqual(before);
    }
  });

  it("an old lookup that succeeds after a newer tap was kept opens nothing; the newer one opens once", async () => {
    await notePushTap(ev());
    const go = jest.fn();
    const first = openPendingPushEvent(go);
    await flush();
    const newer = ev();
    await notePushTap(newer);
    mockCalls[0].settle.ok({ action_url: "/rewards" }); // the older one: fine, but superseded
    await first;
    expect(go).not.toHaveBeenCalled();
    expect((await kept()).id).toBe(newer);
    answer(async () => ({ action_url: "/covers/c1" }));
    await openPendingPushEvent(go);
    expect(go).toHaveBeenCalledTimes(1);
    expect(go).toHaveBeenCalledWith("/covers/c1");
  });

  it("a deliberate sign-out while the lookup is on its way: nothing opens", async () => {
    await notePushTap(ev());
    const go = jest.fn();
    const opening = openPendingPushEvent(go);
    await flush();
    await clearPendingPush(); // AuthContext.logout
    mockCalls[0].settle.ok({ action_url: "/rewards" });
    await opening;
    expect(go).not.toHaveBeenCalled();
    expect(await kept()).toBeNull();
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

  it("the same event noted twice, even across a restart, and overlapping opens: one lookup, one navigation", async () => {
    answer(async () => ({ action_url: "/history" }));
    const id = ev();
    expect(await notePushTap(id)).toBe(true);
    expect(await notePushTap(id)).toBe(false); // the launch response for the same tap
    const go = jest.fn();
    await Promise.all([openPendingPushEvent(go), openPendingPushEvent(go)]);
    expect(mockCalls).toHaveLength(1);
    expect(go).toHaveBeenCalledTimes(1);
    expect(await notePushTap(id)).toBe(false); // the record is on the device: a later launch reporting it again
  });

  it("the record of noted events stays small", async () => {
    for (let i = 0; i < 25; i++) await notePushTap(ev());
    const noted = JSON.parse((await storage.getItem<string>("tradeapp.push.noted", "")) as string);
    expect(noted).toHaveLength(20);
  });

  it("signing out on purpose drops the kept tap", async () => {
    await notePushTap(ev());
    await clearPendingPush();
    await openPendingPushEvent(jest.fn());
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
    answer(async () => ({ action_url: "/rewards" }));
    const go = jest.fn();
    await openPendingPushEvent(go); // the app came back to the foreground
    expect(go).toHaveBeenCalledWith("/rewards");
  });

  it("only the paths the server sends are opened", async () => {
    for (const url of ["https://evil.example/x", "https://app.tradeapp.co.za/help", "//evil.example", "javascript:alert(1)",
      "/(auth)/login", "/rewards/../../x", "/vehicle/", "/vehicle/a/b", "/status/x", "/operations", "/submissions", "/cover?x=1"]) {
      expect(safeTarget(url)).toBeNull();
    }
    for (const url of ["/cover", "/history", "/rewards", "/status", "/admin/rewards", "/covers/abc-1", "/vehicle/0b9f_2", "/cover/abc-1"]) {
      expect(safeTarget(url)).toBe(url);
    }
    answer(async () => ({ action_url: "https://evil.example/phish" }));
    await notePushTap(ev());
    const go = jest.fn();
    await openPendingPushEvent(go);
    expect(go).not.toHaveBeenCalled();
    expect(await kept()).toBeNull();
  });

  it("every address the backend puts in a notification is opened (#1499)", () => {
    const backend = path.join(__dirname, "../../backend");
    const files = ["core", "routes", "services"].flatMap((dir) => fs.readdirSync(path.join(backend, dir), { recursive: true })
      .map((f) => path.join(backend, dir, String(f)))).filter((f) => f.endsWith(".py"));
    const sent: string[] = [], unread: string[] = [];
    // f"/cover/{sub_id}" and "/cover/" + sub_id, with an id in place of the value.
    const filled = (text: string, more: boolean) => text.replace(/\{[^}]*\}/g, "id-1") + (more ? (text.endsWith("ticket=") ? "HD-0123456789ABCDEF" : "id-1") : "");
    for (const file of files) {
      const code = fs.readFileSync(file, "utf8");
      if (!code.includes('"action_url":')) continue;
      for (const [, value] of code.matchAll(/"action_url":\s*(.+)/g)) {
        const text = /^f?"([^"]*)"(\s*\+)?/.exec(value);
        if (text) sent.push(filled(text[1], !!text[2]));
        // Set further up as `path` or `link`: every address in that file. `data.get`, `action_url` and a query on it
        // (`{"$ne": ...}`) pass on one that is checked where it was made; `1` is a field read from the database.
        else if (/^(path|link)\b/.test(value)) for (const [, p, plus] of code.matchAll(/"(\/[^"]*)"(\s*\+)?/g)) sent.push(filled(p, !!plus));
        else if (!/^(data\.get\(|action_url\b|\{"\$ne"|1\b)/.test(value)) unread.push(`${path.basename(file)}: ${value}`);
      }
    }
    expect(unread).toEqual([]); // written another way: teach this test to read it
    expect(sent).toEqual(expect.arrayContaining(["/vin-reports", "/cover/id-1", "/vehicle/id-1", "/history", "/status", "/support?ticket=HD-0123456789ABCDEF", "/helpdesk?ticket=HD-0123456789ABCDEF"]));
    expect([...new Set(sent)].filter((url) => safeTarget(url) !== url)).toEqual([]);
  });

  it("storage and navigation failures never throw into the app", async () => {
    const setItem = AsyncStorage.setItem as unknown as jest.Mock<any>;
    setItem.mockRejectedValueOnce(new Error("disk full"));
    const warn = jest.spyOn(console, "warn").mockImplementation(() => {});
    await expect(notePushTap(ev())).resolves.toBe(false);
    answer(async () => ({ action_url: "/rewards" }));
    await notePushTap(ev());
    await expect(openPendingPushEvent(() => { throw new Error("no navigator yet"); })).resolves.toBeUndefined();
    warn.mockRestore();
  });

  it("a tap that couldn't be stored isn't marked as noted, and its response isn't consumed", async () => {
    const setItem = AsyncStorage.setItem as unknown as jest.Mock<any>;
    setItem.mockRejectedValueOnce(new Error("disk full"));
    const warn = jest.spyOn(console, "warn").mockImplementation(() => {});
    const id = ev();
    const clear = jest.fn(async () => {});
    await noteResponse(response(id), { getLastNotificationResponseAsync: async () => response(id), clearLastNotificationResponseAsync: clear });
    warn.mockRestore();
    expect(clear).not.toHaveBeenCalled();
    expect(await kept()).toBeNull();
    expect(await notePushTap(id)).toBe(true); // reported again at the next start: kept this time
  });

  it("a damaged record of noted events is ignored", async () => {
    await storage.setItem("tradeapp.push.noted", JSON.stringify({ not: "a list" }));
    expect(await notePushTap(ev())).toBe(true);
    await storage.setItem("tradeapp.push.noted", JSON.stringify([null, 3, { id: 1, at: "x" }]));
    expect(await notePushTap(ev())).toBe(true);
  });
});

describe("when it opens (RootNavigation) and taps from the notification centre", () => {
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

  it("a live tap and the launching tap are each kept once, then consumed; a newer tap's response is left", async () => {
    const id = ev();
    const clear = jest.fn(async () => {});
    const lastIs = (r: any) => ({ getLastNotificationResponseAsync: async () => r, clearLastNotificationResponseAsync: clear });
    await noteResponse(response(id), lastIs(response(id)));
    expect(clear).toHaveBeenCalledTimes(1); // the live listener's tap: consumed once it is kept
    await noteLaunchTap(lastIs(response(id)));
    expect(clear).toHaveBeenCalledTimes(2); // already noted: consumed
    await noteResponse(response(id), lastIs(response("a-newer-tap")));
    expect(clear).toHaveBeenCalledTimes(2); // a newer tap is the last response now: left for its own listener
    answer(async () => ({ action_url: "/history" }));
    const go = jest.fn();
    await openPendingPushEvent(go);
    await openPendingPushEvent(go);
    expect(mockCalls).toHaveLength(1);
    expect(go).toHaveBeenCalledTimes(1);
    await noteLaunchTap({ getLastNotificationResponseAsync: async () => null, clearLastNotificationResponseAsync: clear });
    expect(clear).toHaveBeenCalledTimes(2); // nothing launched it: nothing to consume
  });
});
