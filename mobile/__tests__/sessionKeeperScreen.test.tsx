/** #714 (owner, 9 Dec 2026): the session keeper on screen. Someone working is renewed quietly and sees nothing; someone
 *  gone quiet is asked "Stay signed in?" 5 minutes before the end and only signed out if they don't answer; nothing ends
 *  a session under a request that is still being answered. An admin's window is 30 minutes. */
import { afterEach, beforeEach, describe, expect, it, jest } from "@jest/globals";
import { act, fireEvent, render, screen } from "@testing-library/react-native";
import React from "react";
import { Text } from "react-native";

import { bumpAuthGeneration } from "@/src/context/authGeneration";
import { SessionKeeper } from "@/src/features/session/SessionKeeper";
import { IDLE_NOTICE } from "@/src/features/session/keeperRules";

const MIN = 60_000;
const mockApi = jest.fn<any>();
const mockRenewSession = jest.fn<any>();
let mockInFlight = 0;
const mockExpire = jest.fn();
const mockLogout = jest.fn<any>();
let mockUser: object | null = { id: "u1" };

jest.mock("@/src/api", () => ({
  apiFetch: (...a: unknown[]) => mockApi(...a),
  renewSession: (...a: unknown[]) => mockRenewSession(...a),
  requestsInFlight: () => mockInFlight,
  COOKIE_SESSION: false,
  setSessionFamily: () => undefined,
  storedToken: async () => "tok-old",
}));
jest.mock("@/src/context/AuthContext", () => ({ useAuth: () => ({ user: mockUser, expireSession: mockExpire, logout: mockLogout }) }));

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
