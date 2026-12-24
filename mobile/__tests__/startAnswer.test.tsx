/** #1444: what came with the session answer is used at once, so no screen waits for three more requests; an answer for
 *  another session or dealership, or none, falls back to asking. */
import React from "react";
import { act, renderHook } from "@testing-library/react-native";
import { beforeEach, expect, jest, test } from "@jest/globals";
import { AppState } from "react-native";

import { authGeneration, bumpAuthGeneration } from "@/src/context/authGeneration";
import { applyStart } from "@/src/features/session/start";
import { useUnreadAlerts } from "@/src/features/alerts/alerts";
import { TradingDeskAccess, useTradingDeskAccess } from "@/src/redesign/trading-desk/access";
import { useFeatures } from "@/src/utils/features";

const mockAsked: string[] = [];
jest.mock("@/src/api", () => ({
  apiFetch: async (path: string) => {
    mockAsked.push(path);
    return path.endsWith("/access") ? { receiving: false, giving: false } : { unread: 9 };
  },
}));
jest.mock("@/src/context/AuthContext", () => ({ useAuth: () => ({ user: { role: "dealer", id: "one" } }) }));
jest.mock("@/src/redesign/useScopeKey", () => ({ useScopeKey: () => "one|shop" }));

const START = { features: { rewards: false, trading_desk: true, feed_days: true, billing: true }, desk: { receiving: true, giving: false }, unread: 4 };
const screen = () => renderHook(() => ({ desk: useTradingDeskAccess(), unread: useUnreadAlerts(), features: useFeatures() }), {
  wrapper: ({ children }: { children: React.ReactNode }) => <TradingDeskAccess>{children}</TradingDeskAccess>,
});

let front: ((s: string) => void)[] = [];
beforeEach(() => {
  mockAsked.length = 0;
  front = [];
  jest.spyOn(AppState, "addEventListener").mockImplementation(((_: string, fn: (s: string) => void) => {
    front.push(fn);
    return { remove: () => { front = front.filter(f => f !== fn); } };
  }) as never);
  (globalThis as any).fetch = jest.fn(async () => ({ ok: true, json: async () => { mockAsked.push("app-config"); return { features: START.features }; } }));
});

test("the first screen has its switches, desk and count without asking, and asks again on return", async () => {
  applyStart(START, authGeneration());
  const { result, unmount } = await screen();
  expect(result.current.desk).toMatchObject({ receiving: true, giving: false, loading: false, error: false });
  expect(result.current.unread).toBe(4);
  expect(result.current.features).toMatchObject({ tradingDesk: true, feedDays: true, billingOff: false, loaded: true });
  expect(mockAsked).toEqual([]);
  await act(async () => { front.forEach(fn => fn("active")); });
  expect(mockAsked).toContain("/api/trading-desk/access");
  expect(result.current.desk.receiving).toBe(false); // the server's newer word wins
  await unmount();
});

test("an answer for another session is not used, and a change of session asks again", async () => {
  const old = authGeneration();
  await act(() => bumpAuthGeneration());
  applyStart(START, old);
  const { result } = await screen();
  expect(mockAsked).toEqual(expect.arrayContaining(["/api/trading-desk/access", "/api/alerts/unread"]));
  expect(result.current.desk.receiving).toBe(false);
  mockAsked.length = 0;
  await act(async () => { bumpAuthGeneration(); });
  expect(mockAsked).toEqual(expect.arrayContaining(["/api/trading-desk/access", "/api/alerts/unread"]));
});
