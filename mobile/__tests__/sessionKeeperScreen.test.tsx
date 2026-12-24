/** #714 (owner, 9 Dec 2026): the session keeper on screen. Someone working is renewed quietly and sees nothing; someone
 *  gone quiet is asked "Stay signed in?" 5 minutes before the end and only signed out if they don't answer; nothing ends
 *  a session under a request that is still being answered. An admin's window is 30 minutes. */
import { afterEach, beforeEach, describe, expect, it, jest } from "@jest/globals";
import { act, fireEvent, render, screen } from "@testing-library/react-native";
import React from "react";
import { AppState, Text } from "react-native";

import { authGeneration, bumpAuthGeneration, personGeneration } from "@/src/context/authGeneration";
import { SessionKeeper } from "@/src/features/session/SessionKeeper";
import { IDLE_NOTICE } from "@/src/features/session/keeperRules";
import { offerClock } from "@/src/features/session/startClock";

const MIN = 60_000;
const mockApi = jest.fn<any>();
const mockRenewSession = jest.fn<any>();
const mockPrepare = jest.fn();
let mockInFlight = 0;
const mockExpire = jest.fn();
const mockLogout = jest.fn<any>();
const mockKeeperRender = jest.fn();
let mockUser: object | null = { id: "u1" };

jest.mock("@/src/api", () => ({
  apiFetch: (...a: unknown[]) => mockApi(...a),
  renewSession: (...a: unknown[]) => mockRenewSession(...a),
  requestsInFlight: () => mockInFlight,
  COOKIE_SESSION: false,
  prepareAccessOnResume: async () => mockPrepare(),
  setSessionFamily: () => undefined,
  storedToken: async () => "tok-old",
}));
jest.mock("@/src/context/AuthContext", () => ({
  useAuth: () => {
    mockKeeperRender();
    return { user: mockUser, expireSession: mockExpire, logout: mockLogout };
  },
}));

/** The server's answer for a session of `idle` minutes, ending `left` minutes from now. */
const info = (left: number, idle = 30) => ({ expires_at: Date.now() / 1000 + left * 60, server_time: Date.now() / 1000,
  idle_seconds: idle * 60, warn_seconds: 300 });

async function pass(minutes: number, { touch = false } = {}) {
  for (let i = 0; i < minutes; i++) {
    if (touch) await fireEvent(screen.getByTestId("session-keeper"), "touchStart"); // a touch: someone is working
    await act(async () => { jest.advanceTimersByTime(MIN); await Promise.resolve(); });
  }
}

async function start(idle = 30) {
  mockApi.mockImplementation(async (path: string) => {
    if (path === "/api/auth/session") return info(idle, idle);
    if (path === "/api/auth/renew") return { token: "t-new", ...info(idle, idle) };
    return {};
  });
  await render(<SessionKeeper><Text>the app</Text></SessionKeeper>);
  await act(async () => { await Promise.resolve(); });
}

const renewals = () => mockApi.mock.calls.filter(([p]) => p === "/api/auth/renew").length;

beforeEach(() => {
  jest.useFakeTimers();
  jest.setSystemTime(new Date("2026-12-09T10:00:00Z"));
  mockApi.mockReset(); mockRenewSession.mockReset(); mockExpire.mockReset(); mockLogout.mockReset();
  mockRenewSession.mockResolvedValue(true);                          // the new token was stored
  mockInFlight = 0;
  mockUser = { id: "u1" };
});
afterEach(() => { jest.useRealTimers(); });

it("prepares access only on an active return outside the idle warning", async () => {
  const listener = jest.mocked(AppState.addEventListener);
  listener.mockClear();
  try {
    await start();
    const change = listener.mock.calls.find(([event]) => event === "change")![1] as (s: string) => void;
    mockPrepare.mockClear();
    await act(async () => { change("background"); });
    expect(mockPrepare).not.toHaveBeenCalled();
    await act(async () => { change("active"); });
    expect(mockPrepare).toHaveBeenCalledTimes(1);
    await pass(26);
    await act(async () => { change("active"); });
    expect(mockPrepare).toHaveBeenCalledTimes(1);
    expect(renewals()).toBe(0);
  } finally { listener.mockClear(); }
});

it("starts from the sign-in clock, charges elapsed network time, and renews only after work", async () => {
  const stamp = Date.now() - MIN;
  offerClock({ info: { ...info(5.5), family: "F", user_id: "u1" }, asked: stamp }, authGeneration());
  await start();
  expect(mockApi).not.toHaveBeenCalled();
  expect(screen.getByTestId("session-warning-text").props.children).toContain("4:30");
  await fireEvent.press(screen.getByTestId("session-stay"));
  expect(renewals()).toBe(1);
  expect(mockExpire).not.toHaveBeenCalled();
});

it("never adopts the clock of an earlier sign-in, even for the same account", async () => {
  offerClock({ info: { ...info(1), family: "prior", user_id: "u1" }, asked: Date.now() }, authGeneration());
  bumpAuthGeneration();
  await start();
  expect(mockApi).toHaveBeenCalledWith("/api/auth/session", expect.anything());
  expect(screen.queryByTestId("session-warning")).toBeNull();
});

it("keeps checking a quiet session without rendering the hidden countdown", async () => {
  await start(30);
  mockKeeperRender.mockClear();
  await pass(1);
  expect(mockKeeperRender).not.toHaveBeenCalled();
  await pass(25);
  expect(screen.getByTestId("session-warning-text").props.children).toMatch(/signed out in [345]:\d\d/);
});

describe("someone who is working", () => {
  it("is renewed quietly, never warned and never signed out, for hours", async () => {
    await start(30);
    await pass(180, { touch: true }); // three hours of working
    expect(renewals()).toBeGreaterThanOrEqual(100);                    // renewed about once a minute while working
    expect(renewals()).toBeLessThanOrEqual(190);                       // and no faster: not on every look
    expect(mockRenewSession).toHaveBeenCalledWith("t-new", expect.any(Number), "tok-old"); // kept, under the session it was asked for
    expect(mockExpire).not.toHaveBeenCalled();
    expect(screen.queryByTestId("session-warning")).toBeNull();
    expect(screen.getByText("the app")).toBeTruthy();
  });
});

describe("someone who has gone quiet", () => {
  it("is asked to stay signed in 5 minutes before the end, and pressing it renews", async () => {
    await start(30);
    await pass(24);
    expect(screen.queryByTestId("session-warning")).toBeNull();        // plenty of time yet
    await pass(2);
    expect(screen.getByTestId("session-warning")).toBeTruthy();
    expect(screen.getByTestId("session-warning-text").props.children).toMatch(/signed out in [345]:\d\d/);
    expect(mockExpire).not.toHaveBeenCalled();
    await fireEvent.press(screen.getByTestId("session-stay"));
    await act(async () => { await Promise.resolve(); });
    expect(renewals()).toBe(1);
    expect(screen.queryByTestId("session-warning")).toBeNull();
    await pass(20);                                                    // and the new window is a whole one
    expect(mockExpire).not.toHaveBeenCalled();
  });

  it("is signed out, with the reason, only when the question goes unanswered to the end", async () => {
    await start(30);
    await pass(31);
    expect(mockExpire).toHaveBeenCalledTimes(1);
    expect(mockExpire).toHaveBeenCalledWith(IDLE_NOTICE);
    expect(screen.queryByTestId("session-warning")).toBeNull();
    await pass(10);
    expect(mockExpire).toHaveBeenCalledTimes(1);                      // once
  });

  it("is not signed out under a request that is still being answered, but is when it has finished", async () => {
    await start(30);
    mockInFlight = 1;                                                  // a write on its way
    await pass(35);
    expect(mockExpire).not.toHaveBeenCalled();
    mockInFlight = 0;
    await pass(1);
    expect(mockExpire).toHaveBeenCalledTimes(1);
  });

  it("any work during the warning renews and closes it, without pressing the button", async () => {
    await start(30);
    await pass(27);
    expect(screen.getByTestId("session-warning")).toBeTruthy();
    await pass(1, { touch: true });
    await pass(1, { touch: true });
    expect(screen.queryByTestId("session-warning")).toBeNull();
    expect(renewals()).toBeGreaterThanOrEqual(1);
    expect(mockExpire).not.toHaveBeenCalled();
  });

  it("can sign out on purpose from the warning", async () => {
    await start(30);
    await pass(27);
    await fireEvent.press(screen.getByTestId("session-signout"));
    expect(mockLogout).toHaveBeenCalledTimes(1);
  });
});

describe("hardening (the review of PR #717)", () => {
  it("reads the session's end again if the first read failed, instead of never warning", async () => {
    let calls = 0;
    mockApi.mockImplementation(async (path: string) => {
      if (path === "/api/auth/session") { calls += 1; if (calls === 1) throw new Error("offline"); return info(30, 30); }
      return {};
    });
    await render(<SessionKeeper><Text>the app</Text></SessionKeeper>);
    await act(async () => { await Promise.resolve(); });
    await pass(1);                                                     // the next look reads it
    expect(calls).toBe(2);
    await pass(26);
    expect(screen.getByTestId("session-warning")).toBeTruthy();       // and the warning still comes
  });

  it("drops a renewal answer that arrives after the sign-in changed, and reads the new session instead", async () => {
    let release: (v: unknown) => void = () => undefined;
    let sessions = 0;
    mockApi.mockImplementation(async (path: string) => {
      if (path === "/api/auth/session") { sessions += 1; return info(30, 30); }
      if (path === "/api/auth/renew") return new Promise((r) => { release = r; });
      return {};
    });
    await render(<SessionKeeper><Text>the app</Text></SessionKeeper>);
    await act(async () => { await Promise.resolve(); });
    await pass(2, { touch: true });                                    // working: a renewal is asked for and left waiting
    expect(renewals()).toBe(1);
    await act(async () => { bumpAuthGeneration(); await Promise.resolve(); }); // signed out and in again meanwhile
    expect(sessions).toBe(2);                                          // the new sign-in's own end is read
    await act(async () => { release({ token: "t-late", ...info(300, 300) }); await Promise.resolve(); });
    await pass(26);                                                    // had the late answer been taken the end would be 5 hours away
    expect(screen.getByTestId("session-warning")).toBeTruthy();
  });

  it("this tab's own new sign-in is one change, not two, so what the person is doing just then is kept (#725)", async () => {
    let family = "F1";
    mockApi.mockImplementation(async () => ({ ...info(30, 30), family, user_id: "u1" }));
    await render(<SessionKeeper><Text>the app</Text></SessionKeeper>);
    await act(async () => { await Promise.resolve(); });
    const before = authGeneration();
    family = "F2";                                                     // confirming with a passkey starts a new sign-in
    await act(async () => { bumpAuthGeneration(); await Promise.resolve(); });
    await pass(1);
    expect(authGeneration()).toBe(before + 1);
  });

  it.each([["u1", true], [undefined, false]])("their own new sign-in in another window (named %s) leaves an open form theirs: %s (#1499)", async (user_id, theirs) => {
    let family = "F1";
    mockApi.mockImplementation(async (path: string) => ({ ...(path === "/api/auth/renew" ? { token: "t-new" } : {}), ...info(30, 30), family, user_id }));
    await render(<SessionKeeper><Text>the app</Text></SessionKeeper>);
    await act(async () => { await Promise.resolve(); });
    const [before, person] = [authGeneration(), personGeneration()];
    family = "F2";
    await pass(27, { touch: true });                                   // working: the renewal answers with the new sign-in
    expect(authGeneration()).toBeGreaterThan(before);
    expect(personGeneration() === person).toBe(theirs);
  });

  it("starts again for another person signed in on the same screen", async () => {
    await start(30);
    const sessions = () => mockApi.mock.calls.filter(([p]) => p === "/api/auth/session").length;
    expect(sessions()).toBe(1);
    mockUser = { id: "u2" };
    await act(async () => { screen.rerender(<SessionKeeper><Text>the app</Text></SessionKeeper>); await Promise.resolve(); });
    expect(sessions()).toBe(2);
  });

  it("a renewal that could not be stored is not taken as renewed, and is retried no faster than every 30 seconds", async () => {
    mockRenewSession.mockResolvedValue(false);
    await start(30);
    await pass(26, { touch: true });                                   // working, but every renewal is refused locally
    expect(renewals()).toBeGreaterThanOrEqual(20);
    expect(renewals()).toBeLessThanOrEqual(55);                        // about one in 30 seconds, not one in every look
    expect(mockExpire).not.toHaveBeenCalled();                         // someone working is never ended by the app itself
  });
});

describe("renewals that don't get through (the 12 Dec review of PR #717)", () => {
  /** An hour's window; `online()` decides whether a renewal reaches the server. */
  async function startWith(online: () => boolean) {
    mockApi.mockImplementation(async (path: string) => {
      if (path === "/api/auth/session") return info(60, 60);
      if (path === "/api/auth/renew") { if (!online()) throw new Error("offline"); return { token: "t-new", ...info(60, 60) }; }
      return {};
    });
    await render(<SessionKeeper><Text>the app</Text></SessionKeeper>);
    await act(async () => { await Promise.resolve(); });
    await pass(1);
    await pass(1, { touch: true });                                    // one touch at minute 1, then nobody
  }

  it("offline since one touch: warned at 56 minutes, signed out by 61, and nothing is asked after that", async () => {
    await startWith(() => false);
    await pass(53);                                                    // minute 55
    expect(renewals()).toBeGreaterThan(50);
    expect(screen.queryByTestId("session-warning")).toBeNull();
    await pass(2);                                                     // minute 57
    expect(screen.getByTestId("session-warning")).toBeTruthy();
    expect(mockExpire).not.toHaveBeenCalled();
    await pass(5);                                                     // minute 62
    expect(mockExpire).toHaveBeenCalledTimes(1);
    expect(mockExpire).toHaveBeenCalledWith(IDLE_NOTICE);
    const tried = renewals();
    await pass(60);
    expect(renewals()).toBe(tried);
    expect(mockExpire).toHaveBeenCalledTimes(1);
  });

  it("back online before the warning: renewed, and still ends an hour after that touch", async () => {
    let online = false;
    await startWith(() => online);
    await pass(38);
    online = true;
    await pass(5);
    const tried = renewals();
    await pass(8);                                                     // renewed once: nothing more to renew
    expect(renewals()).toBe(tried);
    expect(mockRenewSession).toHaveBeenCalledTimes(1);
    await pass(5);
    expect(screen.getByTestId("session-warning")).toBeTruthy();
    await pass(5);
    expect(mockExpire).toHaveBeenCalledTimes(1);
  });

  it("back online during the warning: Stay signed in works, and the question closes at once", async () => {
    let online = false;
    await startWith(() => online);
    await pass(56);
    expect(screen.getByTestId("session-warning")).toBeTruthy();
    online = true;
    await fireEvent.press(screen.getByTestId("session-stay"));
    await act(async () => { await Promise.resolve(); });
    expect(screen.queryByTestId("session-warning")).toBeNull();
    expect(mockRenewSession).toHaveBeenCalledTimes(1);
    await pass(50);
    expect(mockExpire).not.toHaveBeenCalled();
  });

  it("someone working all along is never warned or ended by the app, however long it is offline", async () => {
    await startWith(() => false);
    await pass(120, { touch: true });
    expect(screen.queryByTestId("session-warning")).toBeNull();
    expect(mockExpire).not.toHaveBeenCalled();
  });

  it("a computer that slept past the end: the first touch back finds the session ended, it doesn't revive it", async () => {
    await start(30);
    jest.setSystemTime(Date.now() + 3 * 60 * MIN);                     // asleep: the timers did not run
    await fireEvent(screen.getByTestId("session-keeper"), "touchStart");
    expect(mockExpire).toHaveBeenCalledTimes(1);
    expect(renewals()).toBe(0);
  });
});

describe("the session's end can't be read (the 13 Dec review of PR #717)", () => {
  const reads = () => mockApi.mock.calls.filter(([p]) => p === "/api/auth/session").length;
  const HOUR = { idle_seconds: 3600, warn_seconds: 300 };
  /** Signed in with the window that came with the sign-in; `read` answers GET /api/auth/session. */
  async function startWith(read: () => Promise<unknown>, window: object | null = HOUR) {
    mockUser = { id: "u1", ...(window ? { session_window: window } : {}) };
    mockApi.mockImplementation(async (path: string) => {
      if (path === "/api/auth/session") return read();
      if (path === "/api/auth/renew") return { token: "t-new", ...info(60, 60) };
      return {};
    });
    await render(<SessionKeeper><Text>the app</Text></SessionKeeper>);
    await act(async () => { await Promise.resolve(); });
  }
  const fails = async () => { throw new Error("offline"); };
  const never = () => new Promise(() => undefined);

  it.each([["always fails", fails], ["is never answered", never]])("%s: an idle person is still warned and signed out on time, once", async (_name, read) => {
    await startWith(read);
    await pass(54);
    expect(screen.queryByTestId("session-warning")).toBeNull();
    await pass(2);                                                     // minute 56
    expect(screen.getByTestId("session-warning")).toBeTruthy();
    expect(mockExpire).not.toHaveBeenCalled();
    await pass(5);                                                     // minute 61
    expect(mockExpire).toHaveBeenCalledTimes(1);
    expect(mockExpire).toHaveBeenCalledWith(IDLE_NOTICE);
    const asked = reads();
    expect(asked).toBeGreaterThan(5);                                  // asked again, but ever less often
    expect(asked).toBeLessThanOrEqual(16);                             // not at each of the 366 looks
    await pass(60);
    expect(reads()).toBe(asked);
    expect(mockExpire).toHaveBeenCalledTimes(1);
  });

  it("a sign-in that didn't say its window gets the shortest one", async () => {
    await startWith(fails, null);
    await pass(26);
    expect(screen.getByTestId("session-warning")).toBeTruthy();
    await pass(5);
    expect(mockExpire).toHaveBeenCalledTimes(1);
  });

  it("the credentials changing, again and again, never moves the deadline or takes the question away", async () => {
    await startWith(fails);
    for (let i = 0; i < 5; i++) {
      await pass(10);
      await act(async () => { bumpAuthGeneration(); await Promise.resolve(); });
    }
    await pass(6);                                                     // minute 56
    expect(screen.getByTestId("session-warning")).toBeTruthy();
    await act(async () => { bumpAuthGeneration(); await Promise.resolve(); });
    expect(screen.getByTestId("session-warning")).toBeTruthy();
    await pass(5);
    expect(mockExpire).toHaveBeenCalledTimes(1);
  });

  it("a known end stays in force while a new sign-in's end can't be read", async () => {
    let online = true;
    await startWith(async () => { if (!online) throw new Error("offline"); return info(40, 60); }); // 40 minutes left of the hour
    online = false;
    await pass(20);
    await act(async () => { bumpAuthGeneration(); await Promise.resolve(); });
    await pass(16);                                                    // minute 36 of those 40
    expect(screen.getByTestId("session-warning")).toBeTruthy();
    await pass(5);
    expect(mockExpire).toHaveBeenCalledTimes(1);
  });

  it("read at last before the end: the server's end is used, and it is not asked for again", async () => {
    let online = false;
    await startWith(async () => { if (!online) throw new Error("offline"); return info(15, 60); });
    await pass(30);
    online = true;
    await pass(5);                                                     // the next try gets through: 15 minutes left from then
    const asked = reads();
    expect(mockExpire).not.toHaveBeenCalled();
    await pass(16);                                                    // minute 51, before the hour the sign-in gave
    expect(mockExpire).toHaveBeenCalledTimes(1);
    expect(reads()).toBe(asked);
  });

  it("an answer that took 20 minutes doesn't add those 20 minutes", async () => {
    let answer: (v: unknown) => void = () => undefined;
    let first = true;
    await startWith(() => { if (!first) return never(); first = false; return new Promise((r) => { answer = r; }); });
    const said = info(40, 60);                                         // as the server saw it at minute 0
    await pass(20);
    await act(async () => { answer(said); await Promise.resolve(); });
    await pass(16);
    expect(screen.getByTestId("session-warning")).toBeTruthy();       // minute 36 of 40
    await pass(5);
    expect(mockExpire).toHaveBeenCalledTimes(1);
  });

  it("someone working is renewed all the same, never warned and never ended", async () => {
    await startWith(fails);
    await pass(90, { touch: true });
    expect(renewals()).toBeGreaterThan(40);
    expect(screen.queryByTestId("session-warning")).toBeNull();
    expect(mockExpire).not.toHaveBeenCalled();
  });
});

describe("the window comes from the server", () => {
  it("an admin's shorter window is used: warned at 25 minutes of a 30-minute window", async () => {
    await start(30);
    await pass(26);
    expect(screen.getByTestId("session-warning")).toBeTruthy();
  });

  it("a 15-minute window would warn at 10 minutes", async () => {
    await start(15);
    await pass(9);
    expect(screen.queryByTestId("session-warning")).toBeNull();
    await pass(2);
    expect(screen.getByTestId("session-warning")).toBeTruthy();
  });

  it("does nothing while signed out", async () => {
    mockUser = null;
    await start(30);
    await pass(60);
    expect(mockApi).not.toHaveBeenCalled();
    expect(mockExpire).not.toHaveBeenCalled();
  });
});
