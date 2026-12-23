import React from "react";
import { act, render } from "@testing-library/react-native";
import { afterEach, beforeEach, expect, jest, test } from "@jest/globals";
import { followUp, oldestRefusal } from "@/src/features/operations/billingWall/followUp";
import { change, conflictText, csv, exact, exceptions, filterInvoices, fromSast, type Invoice, labels, lineDifference, type Reading, share, stamp, topItems, usage } from "@/src/features/operations/billingWall/model";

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
test("payment and check queues keep signed differences and exclude older balances", () => {
  const pending = { selected: true, net: 1234, lines: [["subscription", 1, 1200]], settlement_pending: true } as Invoice;
  const checking = { ...pending, net: 1166, settlement_pending: false, check_pending: true };
  const rows = [pending, checking, { ...pending, net: 1200, settlement_pending: false },
    { ...pending, selected: false, check_pending: true }];
  expect(filterInvoices(rows, "settling")).toEqual([pending]);
  expect(filterInvoices(rows, "checking")).toEqual([checking]);
  expect(filterInvoices(rows, "difference").map(lineDifference)).toEqual([34, -34]);
});

test("billing recovery distinguishes invoice month, all-month refusals and missing history", () => {
  const reading = {
    cycle: "2026-12", jobs: { webhook_ready: true }, hooks: { available: false }, charges: [{ rejected: 1 }],
    backlog: { rejected: 3, exhausted: 2, oldest_rejected: "2026-10-31T22:02:00Z" },
    marks: { refused: 1 },
  } as unknown as Reading;
  expect(followUp("rejected", reading)?.scope).toBe("3 refused across all months · 1 captured in Dec 2026");
  expect(oldestRefusal(reading)).toBe("1 Nov 2026 · 00:02");
  expect(followUp("marks", reading)?.action).toContain("receipt");
  expect(followUp("hooks", reading)?.scope).toContain("unavailable");
  reading.backlog.rejected = 0;
  expect(followUp("rejected", reading)).toBeNull();
});
test("an unpaid credit bundle's invoice says it never leads to a hold", () => {
  const row = { number: "N-1", payer: "dlr-a", issued: "2026-12-01", due: "2026-12-08", selected: true, net: 100, vat: 15, total: 115, paid: 0,
    balance: 115, trigger: false, state: "unpaid", age: "current", hold_on: null, pdf: "sealed", lines: [["other", 1, 100]] } as unknown as Invoice;
  const { Ledger } = require("@/src/features/operations/billingWall/Register");
  const { renderToStaticMarkup } = require("react-dom/server");
  const html = (credit: boolean) => renderToStaticMarkup(<Ledger web cycle="2026-12" page="invoice/0" open={() => {}}
    data={{ people: [], receipts: [], invoices: [{ ...row, credit }] }} />);
  expect(html(true)).toContain("Never, a credit bundle");
  expect(html(false)).not.toContain("Never");
});
test("every item has a name, and the breakdown keeps the six that brought in most", () => {
  const d = { mix: [{ code: "tyres_recall", units: 1, amount: 900 }, { code: "subscription", units: 1, amount: 500 }] } as unknown as Reading;
  expect(labels.finance_history).toBe("Finance history");
  expect(topItems(d)).toEqual(["tyres_recall", "subscription", "trust_report", "ownership_report", "vin_report", "accident_report"]);
  expect(usage({ charges: [{ total: 1, credits: 2 }, { total: 1 }] } as unknown as Reading, "credits")).toBe(2);
});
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
  const root = await render(<BillingHost onExit={() => {}} />);
  await act(async () => {});
  return root;
}

test("disabled billing checks once and never polls", async () => {
  mockFetch.mockResolvedValue({ enabled: false, today: "2026-12-14" });
  const root = await mount();
  expect(mockSurface.input.data?.enabled).toBe(false);
  await tick(180000);
  expect(mockFetch.mock.calls).toEqual([[base + "0"]]);
  await root.unmount();
});

test("only the summary refreshes, registers are dropped and cycles are bounded", async () => {
  const root = await mount();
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
  await root.unmount();
});

test("a failed read keeps the last figures, says so and recovers on its own", async () => {
  const root = await mount();
  const { data, receivedAt } = mockSurface.input;
  mockFetch.mockRejectedValueOnce(new Error("503")).mockRejectedValueOnce(new Error("503"));
  await tick(60000);
  expect(mockSurface.input).toMatchObject({ failing: true, data, receivedAt });
  await tick(60000);
  expect(mockFetch).toHaveBeenCalledTimes(3);
  expect(mockSurface.input.failing).toBe(true);
  await tick(60000);
  expect(mockSurface.input.failing).toBe(false);
  expect(mockSurface.input.receivedAt).toBeGreaterThan(receivedAt!);
  mockFetch.mockRejectedValueOnce(Object.assign(new Error("Denied"), { status: 403 }));
  await tick(60000);
  expect(mockSurface.input).toMatchObject({ failing: true, data: null });  // lost access never leaves figures behind
  await root.unmount();
});

test("a failed first read is tried again, and pausing stops the retries", async () => {
  mockFetch.mockRejectedValueOnce(new Error("503"));
  const root = await mount();
  expect(mockSurface.input).toMatchObject({ failing: true, data: null });
  await tick(60000);
  expect(mockSurface.input.data?.enabled).toBe(true);
  await act(async () => { await mockSurface.onPause(); });
  await tick(180000);
  expect(mockFetch).toHaveBeenCalledTimes(2);
  await root.unmount();
});

test("a running month is compared with the same day last month", () => {
  const history = [0, 0, 0, 0, 1000, 400].map(collected => ({ month: "2026-11", gross: 1000, collected, count: 1 }));
  const running = { history, base: { day: "2026-11-09", gross: 800, collected: 320 } } as unknown as Reading;
  expect(change(running, "collected")).toEqual({ by: 0.25, label: "9 Nov" });
  expect(change(running, "gross")).toEqual({ by: 0.25, label: "9 Nov" });
  expect(change({ ...running, base: { day: "2026-11-09", gross: 800, collected: null } }, "collected")).toBeNull();
  expect(change({ ...running, base: undefined }, "collected")).toEqual({ by: -0.6, label: "Nov" });
});

test("manual mode waits for a deliberate retry and keeps the last figures", async () => {
  process.env.EXPO_PUBLIC_APP_ECONOMY_MODE = "true";
  const root = await mount();
  await tick(180000);
  expect(mockFetch).toHaveBeenCalledTimes(1);
  mockFetch.mockRejectedValueOnce(new Error("503"));
  await act(async () => { await mockSurface.onRefresh(); });
  expect(mockSurface.input.failing).toBe(true);
  expect(mockSurface.input.data?.enabled).toBe(true);
  await tick(180000);
  expect(mockFetch).toHaveBeenCalledTimes(2);
  await root.unmount();
});

test("debt includes older balances but item and invoice lists respect the issue cycle", () => {
  const cycle = { selected: true, balance: 25, state: "partial", lines: [["trust_report", 1, 100]] } as Invoice;
  const old = { ...cycle, selected: false, age: "older" };
  expect(filterInvoices([cycle, old], "open")).toEqual([cycle, old]);
  expect(filterInvoices([cycle, old], "age/older")).toEqual([old]);
  expect(filterInvoices([cycle, old], "partial")).toEqual([cycle]);
  expect(filterInvoices([cycle, old], "item/trust_report")).toEqual([cycle]);
  const flagged = { ...cycle, state: "paid" as const, pdf: "blocked", settlement_refused: true, check_incomplete: true };
  const waiting = { ...cycle, pdf: "waiting" };
  const rows = [cycle, flagged, { ...flagged, selected: false }, waiting, { ...waiting, selected: false }];
  for (const key of ["refused", "blocked", "incomplete"]) expect(filterInvoices(rows, key)).toEqual([flagged]);
  expect(filterInvoices(rows, "waiting")).toEqual([waiting]);
});

test("conflict alert only reports the count and the register explains affected payers", () => {
  const data = { anomalies: 2, jobs: { sync: {}, checks: {}, seller_ready: true, webhook_ready: true },
    debt: { buckets: { unknown: { count: 0 } } }, backlog: {}, pdf: {}, marks: {}, checks: {}, mail: {},
    hooks: { available: true } } as unknown as Reading;
  expect(exceptions(data)).toEqual([["conflicts", "rose", "CircleAlert", "Billing client conflict",
    "Review affected payers", "2"]]);
  const payer = { id: "grp-gone", name: "Sample", sites: [], held: true, since: null, risk: 0, balance: 0 };
  expect(conflictText({ ...payer, conflicts: ["missing_group", "missing_held_group"] })).toContain("count unknown");
  expect(conflictText({ ...payer, conflicts: ["duplicate_payer"] })).toContain("Duplicate fee excluded");
  expect(exceptions({ ...data, anomalies: 0 })).toEqual([]);
});

test("uses cents, SAST, no implied rate on an empty month and safe CSV text cells", () => {
  expect(fromSast("2027-01-31", 1)).toBe("2026-12");
  expect(stamp("2026-12-31T22:15:00Z")).toBe("1 Jan 2027 · 00:15");
  expect(exact(100025)).toBe("R 1 000.25");
  expect(share(0, 0)).toBe("—");
  expect(csv([["=1", "\t+2", "@cmd", "-3", 'A"B', 42]])).toBe('\ufeff"\'=1","\' +2","\'@cmd","\'-3","A""B","42"');
});
