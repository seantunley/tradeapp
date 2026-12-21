/**
 * @jest-environment jsdom
 *
 * The browser's tabs share one session clock (#714). The 12 Dec review of PR #717: a tab told something by another tab only
 * listens; writing back woke that tab again, and the two answered each other.
 */
import { afterEach, beforeEach, expect, it, jest } from "@jest/globals";
import { act, render } from "@testing-library/react-native";
import React from "react";
import { Platform, Text } from "react-native";

import { SessionKeeper } from "@/src/features/session/SessionKeeper";
import { SHARED_KEY } from "@/src/features/session/sharedClock";

const mockExpire = jest.fn();
const mockUser = { id: "u1" };
let mockReads = true; // GET /api/auth/session gets through
const mockAnswer = () => ({ expires_at: Date.now() / 1000 + 3600, server_time: Date.now() / 1000, idle_seconds: 3600, warn_seconds: 300, family: "F1", user_id: "u1" });
jest.mock("@/src/api", () => ({
  apiFetch: async () => { if (!mockReads) throw new Error("offline"); return mockAnswer(); },
  prepareAccessOnResume: async () => undefined,
  renewSession: async () => true, requestsInFlight: () => 0, COOKIE_SESSION: false, setSessionFamily: () => undefined, storedToken: async () => "t",
}));
jest.mock("@/src/context/AuthContext", () => ({ useAuth: () => ({ user: mockUser, expireSession: mockExpire, logout: jest.fn() }) }));

const os = Platform.OS;
let writes: string[] = [];
const store = new Map<string, string>();

beforeEach(() => {
  jest.useFakeTimers();
  Platform.OS = "web" as typeof Platform.OS;
  writes = []; store.clear(); mockExpire.mockReset(); mockReads = true;
  Object.defineProperty(globalThis, "localStorage", { configurable: true, value: {
    getItem: (k: string) => store.get(k) ?? null, removeItem: (k: string) => { store.delete(k); },
    setItem: (k: string, v: string) => { store.set(k, v); if (k === SHARED_KEY) writes.push(v); },
  } });
});
afterEach(() => { Platform.OS = os; jest.useRealTimers(); });

/** Another tab wrote `value`: the browser tells this one. */
async function otherTab(value: string | null) {
  if (value === null) store.delete(SHARED_KEY); else store.set(SHARED_KEY, value);
  const e = Object.assign(new Event("storage"), { key: SHARED_KEY, newValue: value });
  await act(async () => { window.dispatchEvent(e); });
}

it("another tab's update is taken in without writing back; this tab still publishes on its own look", async () => {
  await render(<SessionKeeper><Text>the app</Text></SessionKeeper>);
  await act(async () => { await Promise.resolve(); });
  await act(async () => { jest.advanceTimersByTime(10_000); });
  expect(writes).toHaveLength(1);                                      // its own look
  const mine = JSON.parse(writes[0]);

  await otherTab(JSON.stringify({ ...mine, at: Date.now() }));         // only the other tab's heartbeat moved
  expect(writes).toHaveLength(1);
  await otherTab(JSON.stringify({ ...mine, lastActivity: Date.now(), at: Date.now() })); // the other tab did some work
  expect(writes).toHaveLength(1);

  await act(async () => { window.dispatchEvent(new Event("focus")); });
  expect(writes).toHaveLength(2);                                      // one write for one focus
  expect(JSON.parse(writes[1]).lastActivity).toBeGreaterThan(mine.lastActivity); // and it had taken that work in
});

const record = (over: object = {}) => ({ uid: "u1", family: "F2", expiresAt: Date.now() + 3600_000, lastRenew: Date.now(), lastActivity: Date.now(), at: Date.now(), ...over });
const minutes = async (n: number) => { for (let i = 0; i < n; i++) await act(async () => { jest.advanceTimersByTime(60_000); await Promise.resolve(); }); };

it("a tab that can't read its session leaves a better informed tab's record alone, and counts that tab's work (13 Dec review)", async () => {
  mockReads = false;
  await render(<SessionKeeper><Text>the app</Text></SessionKeeper>);
  await act(async () => { await Promise.resolve(); });
  for (let i = 0; i < 8; i++) { await otherTab(JSON.stringify(record())); await minutes(10); } // someone works in the other tab
  expect(mockExpire).not.toHaveBeenCalled();                           // so this one doesn't sign them out
  const left = JSON.parse(writes[writes.length - 1]);
  expect(left.family).toBe("F2");                                      // nor does it replace what that tab knows
});

it("another sign-in of the person seen in the shared clock, with the server out of reach: still ends on time", async () => {
  await render(<SessionKeeper><Text>the app</Text></SessionKeeper>);
  await act(async () => { await Promise.resolve(); });                 // knows its own: F1
  mockReads = false;
  await otherTab(JSON.stringify(record()));
  await minutes(62);
  expect(mockExpire).toHaveBeenCalledTimes(1);
});

it("a shared record left by an older sign-in is put right once the server has answered", async () => {
  store.set(SHARED_KEY, JSON.stringify(record({ family: "F0" })));
  await render(<SessionKeeper><Text>the app</Text></SessionKeeper>);
  await act(async () => { await Promise.resolve(); });
  expect(JSON.parse(store.get(SHARED_KEY)!).family).toBe("F1");
});

it("a sign-out in another tab ends this one too", async () => {
  await render(<SessionKeeper><Text>the app</Text></SessionKeeper>);
  await act(async () => { await Promise.resolve(); });
  await otherTab(null);
  expect(mockExpire).toHaveBeenCalledTimes(1);
});
