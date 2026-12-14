import React from "react";
import { AppState } from "react-native";
import { act, renderHook } from "@testing-library/react-native";
import { expect, jest, test } from "@jest/globals";
import { bumpAuthGeneration } from "@/src/context/authGeneration";
import { TradingDeskAccess, useTradingDeskAccess } from "@/src/redesign/trading-desk/access";

const mockPending: { signal: AbortSignal; resolve: (data: unknown) => void; reject: (e: unknown) => void }[] = [];
jest.mock("@/src/api", () => ({
  apiFetch: (_path: string, init: { signal: AbortSignal }) => new Promise((resolve, reject) => {
    mockPending.push({ signal: init.signal, resolve, reject });
  }),
}));
jest.mock("@/src/context/AuthContext", () => ({ useAuth: () => ({ user: { role: "dealer", id: "one" } }) }));
jest.mock("@/src/utils/features", () => ({ useFeatures: () => ({ tradingDesk: true, loaded: true }) }));
jest.mock("@/src/redesign/useScopeKey", () => ({ useScopeKey: () => "one|shop" }));

test("overlapping active events join only until logout, background, retry or settlement", async () => {
  const listeners = new Set<(s: string) => void>();
  const spy = jest.spyOn(AppState, "addEventListener").mockImplementation(((_: string, fn: (s: string) => void) => {
    listeners.add(fn);
    return { remove: () => listeners.delete(fn) };
  }) as never);
  const change = (state: string) => act(() => listeners.forEach(fn => fn(state)));
  try {
    const { result } = await renderHook(() => useTradingDeskAccess(), {
      wrapper: ({ children }: { children: React.ReactNode }) => <TradingDeskAccess>{children}</TradingDeskAccess>,
    });
    await change("active");
    await change("active");
    expect(mockPending).toHaveLength(1);
    await change("background");
    await change("active");
    expect(mockPending[0].signal.aborted).toBe(true);
    expect(mockPending).toHaveLength(2);
    await act(async () => { mockPending[1].resolve({ receiving: true, giving: true }); });
    expect(result.current.receiving).toBe(true);
    await change("active");
    expect(mockPending).toHaveLength(3);
    await act(() => bumpAuthGeneration());
    expect(result.current.receiving).toBe(false);
    expect(mockPending[2].signal.aborted).toBe(true);
    await act(async () => { mockPending[2].resolve({ receiving: true }); });
    expect(result.current.receiving).toBe(false);
    await act(async () => { mockPending[3].reject({ status: 403 }); });
    expect(result.current.error).toBe(true);
    expect(result.current.giving).toBe(false);
    await act(() => result.current.retry());
    expect(mockPending).toHaveLength(5);
  } finally {
    spy.mockRestore();
  }
});
