import React from "react";
import { act, render } from "@testing-library/react-native";
import { afterEach, beforeEach, expect, jest, test } from "@jest/globals";
import { csv, exact, filterInvoices, fromSast, type Invoice, share, stamp } from "@/src/features/operations/billingWall/model";

type Props = React.ComponentProps<typeof import("@/src/features/operations/billingWall/BillingSurface").default>;
let mockSurface: Props;
const mockFetch = jest.fn<(path: string) => Promise<unknown>>();
jest.mock("@/src/api", () => ({ apiFetch: (path: string) => mockFetch(path) }));
jest.mock("@/src/context/AuthContext", () => ({ useAuth: () => ({ user: { id: "admin" } }) }));
jest.mock("@/src/features/operations/billingWall/BillingSurface", () => ({
  __esModule: true,
  default: (p: Props) => { mockSurface = p; return null; },
}));
const BillingHost = require("@/src/features/operations/billingWall/BillingHost").default;
const economy = process.env.EXPO_PUBLIC_APP_ECONOMY_MODE;
const base = "/api/operations/billing/wall?months_ago=";
beforeEach(() => {
  jest.useFakeTimers();
  process.env.EXPO_PUBLIC_APP_ECONOMY_MODE = "false";
  mockFetch.mockReset().mockImplementation(async path => ({
    enabled: true, today: "2026-12-14", ...(path.includes("details=true") ? { register: {} } : {}),
  }));
});
afterEach(() => {
  jest.useRealTimers();
  if (economy === undefined) delete process.env.EXPO_PUBLIC_APP_ECONOMY_MODE;
  else process.env.EXPO_PUBLIC_APP_ECONOMY_MODE = economy;
});
async function tick(ms: number) {
  await act(async () => { jest.advanceTimersByTime(ms); });
}
async function mount() {
  render(<BillingHost onExit={() => {}} />);
  await act(async () => {});
}

test("disabled billing checks once and never polls", async () => {
  mockFetch.mockResolvedValue({ enabled: false, today: "2026-12-14" });
  await mount();
  expect(mockSurface.input.data?.enabled).toBe(false);
  await tick(180000);
  expect(mockFetch.mock.calls).toEqual([[base + "0"]]);
});

test("only the summary refreshes, registers are dropped and cycles are bounded", async () => {
  await mount();
  await tick(59999);
  expect(mockFetch).toHaveBeenCalledTimes(1);
  await tick(1);
  expect(mockFetch).toHaveBeenCalledTimes(2);
  await act(async () => { await mockSurface.onDetails(true); });
  expect(mockFetch).toHaveBeenLastCalledWith(base + "0&details=true");
  expect(mockSurface.input.data).toHaveProperty("register");
  await tick(120000);
  expect(mockFetch).toHaveBeenCalledTimes(3);
  await act(async () => { await mockSurface.onDetails(false); });
  expect(mockSurface.input.data).not.toHaveProperty("register");
  expect(mockFetch).toHaveBeenLastCalledWith(base + "0");
  await act(async () => { await mockSurface.onCycle(2); });
  await act(async () => { await mockSurface.onCycle(12); });
  expect(mockFetch).toHaveBeenLastCalledWith(base + "2");
});

test("manual mode and failed readings wait for a deliberate retry", async () => {
  process.env.EXPO_PUBLIC_APP_ECONOMY_MODE = "true";
  await mount();
  await tick(180000);
  expect(mockFetch).toHaveBeenCalledTimes(1);
  mockFetch.mockRejectedValueOnce(new Error("503"));
  await act(async () => { await mockSurface.onRefresh(); });
  expect(mockSurface.input.failing).toBe(true);
  expect(mockSurface.input.data).toBeNull();
  await tick(180000);
  expect(mockFetch).toHaveBeenCalledTimes(2);
});

test("debt includes older balances but item and invoice lists respect the issue cycle", () => {
  const cycle = { selected: true, balance: 25, state: "partial", lines: [["trust_report", 1, 100]] } as Invoice;
  const old = { ...cycle, selected: false, age: "older" };
  expect(filterInvoices([cycle, old], "open")).toEqual([cycle, old]);
  expect(filterInvoices([cycle, old], "age/older")).toEqual([old]);
  expect(filterInvoices([cycle, old], "partial")).toEqual([cycle]);
  expect(filterInvoices([cycle, old], "item/trust_report")).toEqual([cycle]);
});

test("uses cents, SAST, no implied rate on an empty month and safe CSV text cells", () => {
  expect(fromSast("2027-01-31", 1)).toBe("2026-12");
  expect(stamp("2026-12-31T22:15:00Z")).toBe("1 Jan 2027 · 00:15");
  expect(exact(100025)).toBe("R 1 000.25");
  expect(share(0, 0)).toBe("—");
  expect(csv([["=1", "\t+2", "@cmd", "-3", 'A"B', 42]])).toBe('\ufeff"\'=1","\' +2","\'@cmd","\'-3","A""B","42"');
});
