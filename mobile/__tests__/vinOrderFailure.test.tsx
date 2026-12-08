/** #509/#510: a failed VIN report order shows TradeAPP's own reason (never a generic "the provider has no record"),
 * and a lost answer (5xx, network) is looked up by its request key before anything final is said. */
import { beforeEach, describe, expect, it, jest } from "@jest/globals";
import { act, renderHook, waitFor } from "@testing-library/react-native";

import { ambiguous, refusal } from "@/src/redesign/vin/model";
import { useVinReports } from "@/src/redesign/vin/useVinReports";

const NO_RECORDS = "No Service History records were found for this VIN. Nothing was charged.";
const UNAVAILABLE = "Service History couldn't be fetched just now. Nothing was charged. Please order it again in a few minutes; if it keeps failing, contact TradeAPP.";

let mockOrder: () => Promise<unknown> = () => Promise.resolve({});
let mockLookup: () => Promise<unknown> = () => Promise.reject({ status: 404 });
const mockToastError = jest.fn();
const mockToastSuccess = jest.fn();
const mockApiFetch = jest.fn((path: string): Promise<unknown> => {
  if (path.startsWith("/api/vin-reports/mine")) return Promise.resolve({ orders: [] });
  if (path.startsWith("/api/vin-reports/makes")) return Promise.resolve({ makes: ["BMW"] });
  if (path.startsWith("/api/vin-reports/available")) return Promise.resolve({ reports: [{ id: "kredo_service_history", label: "Service History" }] });
  if (path === "/api/vin-reports/order") return mockOrder();
  if (path.startsWith("/api/vin-reports/request/")) return mockLookup();
  return Promise.resolve({});
});

jest.mock("@/src/api", () => ({ apiFetch: (path: string) => mockApiFetch(path) }));
jest.mock("@/src/context/AuthContext", () => ({ useAuth: () => ({ user: { id: "u1", role: "dealer" } }) }));
jest.mock("@/src/features/groups/DealershipSwitcher", () => ({ useActingDealership: () => null }));
jest.mock("@/src/features/scan/discScan", () => ({ takeScannedDisc: () => Promise.resolve(null) }));
jest.mock("@/src/utils/vinReportPdf", () => ({ openVinReportPdf: () => Promise.resolve() }));
jest.mock("@/src/components/feedback/toast", () => ({
  toast: { error: (...a: unknown[]) => mockToastError(...a), warning: jest.fn(), success: (...a: unknown[]) => mockToastSuccess(...a) },
}));
jest.mock("expo-router", () => {
  const { useEffect } = jest.requireActual<typeof import("react")>("react");
  return { useRouter: () => ({ push: jest.fn(), replace: jest.fn(), setParams: jest.fn() }), useLocalSearchParams: () => ({}), useFocusEffect: (fn: () => void) => useEffect(fn, [fn]) };
});

async function ready() {
  const h = await renderHook(() => useVinReports());
  await act(async () => { h.result.current.setMake("BMW"); h.result.current.setVin("WBA8E9C50GK000001"); });
  await waitFor(() => expect(h.result.current.canOrder).toBe(true));
  return h;
}

beforeEach(() => { mockToastError.mockClear(); mockToastSuccess.mockClear(); mockApiFetch.mockClear(); });

describe("a refused or failed order says why, in TradeAPP's words", () => {
  it("shows the server's no-records message on a 404, not a generic provider line", async () => {
    mockOrder = () => Promise.reject({ status: 404, message: NO_RECORDS });
    const h = await ready();
    await act(async () => { h.result.current.order(); });
    await waitFor(() => expect(h.result.current.failed).toBe(NO_RECORDS)); // said under the form (#499)
    expect(mockApiFetch.mock.calls.some(([p]) => String(p).startsWith("/api/vin-reports/request/"))).toBe(false);
  });

  it("looks a 502 up by its key and shows the failed order's own message", async () => {
    mockOrder = () => Promise.reject({ status: 502, message: UNAVAILABLE });
    mockLookup = () => Promise.resolve({ order: { id: "o1", status: "failed", error: UNAVAILABLE } });
    const h = await ready();
    await act(async () => { h.result.current.order(); });
    await waitFor(() => expect(h.result.current.failed).toContain(UNAVAILABLE));
    expect(h.result.current.unsure).toBe(false);
  });

  it("finds an order whose answer was lost and shows it as placed", async () => {
    mockOrder = () => Promise.reject(new Error("Network request failed"));
    mockLookup = () => Promise.resolve({ order: { id: "o2", status: "pending" } });
    const h = await ready();
    await act(async () => { h.result.current.order(); });
    await waitFor(() => expect(mockToastSuccess).toHaveBeenCalled());
    expect(h.result.current.unsure).toBe(false);
    expect(h.result.current.failed).toBeNull();
  });

  it("stays unsure, never 'failed', while a lost answer can't be found", async () => {
    mockOrder = () => Promise.reject(new Error("Network request failed"));
    mockLookup = () => Promise.reject({ status: 404 });
    const h = await ready();
    await act(async () => { h.result.current.order(); });
    await waitFor(() => expect(h.result.current.unsure).toBe(true));
    expect(h.result.current.failed).toBeNull();
  });
});

describe("the shared helpers the classic screen uses too", () => {
  it("refusal keeps the server's words and has a plain fallback", () => {
    expect(refusal({ status: 404, message: NO_RECORDS })).toEqual(["No report available", NO_RECORDS]);
    expect(refusal({ status: 400, message: "" })[1]).toBe("The order was refused. Nothing was charged.");
  });
  it("only 5xx, 408 and no answer are looked up", () => {
    expect([ambiguous({ status: 502 }), ambiguous({ status: 408 }), ambiguous(new Error("x")), ambiguous({ status: 404 })])
      .toEqual([true, true, true, false]);
  });
});
