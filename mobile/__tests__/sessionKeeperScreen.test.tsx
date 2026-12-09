/** #714 (owner, 9 Dec 2026): the session keeper on screen. Someone working is renewed quietly and sees nothing; someone
 *  gone quiet is asked "Stay signed in?" 5 minutes before the end and only signed out if they don't answer; nothing ends
 *  a session under a request that is still being answered. An admin's window is 30 minutes. */
import { afterEach, beforeEach, describe, expect, it, jest } from "@jest/globals";
import { act, fireEvent, render, screen } from "@testing-library/react-native";
import React from "react";
import { Text } from "react-native";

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
  mockInFlight = 0;
  mockUser = { id: "u1" };
});
afterEach(() => { jest.useRealTimers(); });

describe("someone who is working", () => {
  it("is renewed quietly, never warned and never signed out, for hours", async () => {
    await start(30);
    await pass(180, { touch: true }); // three hours of working
    expect(renewals()).toBeGreaterThanOrEqual(10);                     // renewed about every 15 minutes
    expect(mockRenewSession).toHaveBeenCalledWith("t-new");            // the new token is kept (no auth generation move)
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
