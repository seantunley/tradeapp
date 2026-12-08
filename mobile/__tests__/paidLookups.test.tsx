/**
 * Paid lookups the car page makes by itself (#553, #551). The "Fetching" card polls only the market values, not the
 * whole car; a car TransUnion already answered (even "not in the catalogue") is shown, not looked up again; the
 * page's own lookup is marked `auto` and is never retried behind the dealer's back.
 */
import { afterEach, beforeEach, expect, jest, test } from "@jest/globals";
import { act, renderHook } from "@testing-library/react-native";

const mockFetch = jest.fn<(path: string, init?: { method?: string; body?: string }) => Promise<any>>();
jest.mock("@/src/api", () => ({
  apiFetch: (path: string, init?: { method?: string; body?: string }) => mockFetch(path, init),
  setRecordDealership: () => {},
}));
jest.mock("@/src/context/AuthContext", () => ({ useAuth: () => ({ user: { id: "ua", role: "dealer", dealership_id: "DA" } }) }));
jest.mock("expo-router", () => ({ useLocalSearchParams: () => ({ id: "car1" }), useRouter: () => ({ push: jest.fn() }) }));

import { useVehicleCore, tuState } from "@/src/features/vehicle/hooks/useVehicleCore";
import { useVehicleIdentity } from "@/src/features/vehicle/hooks/useVehicleIdentity";

const CAR = { id: "car1", vin: "WVWZZZ1KZAW000001", dealership_id: "DA" };
const usePage = () => {
  const core = useVehicleCore();
  return { ...core, ...useVehicleIdentity(core) };
};
const paths = () => mockFetch.mock.calls.map(([p]) => p);

beforeEach(() => {
  jest.useFakeTimers();
  mockFetch.mockReset();
});
afterEach(() => {
  jest.useRealTimers();
});

test("the Fetching card polls the small market-values read and stops when the values arrive", async () => {
  mockFetch.mockImplementation(async (p) => (p.endsWith("/market-values") ? { market_values: { status: "loading" } } : {}));
  const { result, unmount } = await renderHook(() => useVehicleCore());
  await act(async () => {
    result.current.setSub({ ...CAR, tu_values_fetched_at: "2026-12-01T00:00:00+00:00", market_values: { status: "loading" } } as never);
  });
  await act(async () => { await jest.advanceTimersByTimeAsync(6000); });
  expect(paths()).toEqual(["/api/submissions/car1/market-values", "/api/submissions/car1/market-values"]);

  mockFetch.mockImplementation(async () => ({ market_values: { status: "ok", trade_price_zar: 250000 } }));
  await act(async () => { await jest.advanceTimersByTimeAsync(3000); });
  expect((result.current.sub as any).market_values).toEqual({ status: "ok", trade_price_zar: 250000 });
  await act(async () => { await jest.advanceTimersByTimeAsync(30000); });
  expect(paths()).toHaveLength(3); // stopped once done, and never the full record
  expect(paths()).not.toContain("/api/submissions/car1");
  await unmount();
});

test("a car TransUnion can't price is shown from its stored answer, with no lookup", async () => {
  mockFetch.mockImplementation(async () => ({}));
  const { result, unmount } = await renderHook(usePage);
  await act(async () => {
    result.current.setSub({ ...CAR, tu_values_last_attempt_at: "2026-12-01T09:00:00+00:00", tu_values_result_code: "MSG039" } as never);
  });
  await act(async () => { await jest.advanceTimersByTimeAsync(20000); });
  expect(result.current.tuValues).toEqual({ kind: "not_in_catalogue", resultCode: "MSG039", fetchedAt: "2026-12-01T09:00:00+00:00" });
  expect(paths()).not.toContain("/api/kredo/tu-values");
  await unmount();
});

test("a car with no answer yet gets one lookup marked auto, and a failure is not retried behind the dealer's back", async () => {
  mockFetch.mockImplementation(async (p) => {
    if (p === "/api/kredo/tu-values") throw Object.assign(new Error("TransUnion values are unavailable right now."), { status: 503 });
    return {};
  });
  const { result, unmount } = await renderHook(usePage);
  await act(async () => { result.current.setSub({ ...CAR } as never); });
  await act(async () => { await jest.advanceTimersByTimeAsync(20000); });
  const lookups = mockFetch.mock.calls.filter(([p]) => p === "/api/kredo/tu-values");
  expect(lookups).toHaveLength(1);
  expect(JSON.parse(lookups[0][1]!.body!)).toEqual({ submission_id: "car1", auto: true });
  expect(result.current.tuValues.kind).toBe("error");
  await unmount();
});

test("a lookup's answer without a price becomes the card's state", () => {
  expect(tuState({ tu_values_last_attempt_at: "t", tu_values_result_code: "MSG039" })?.kind).toBe("not_in_catalogue");
  expect(tuState({ tu_values_last_attempt_at: "t", tu_values_mm_code: "123", tu_values_list_price: 5 })?.kind).toBe("catalogued_no_values");
  expect(tuState({ tu_values_fetched_at: "t", tu_values_trade: 1 })?.kind).toBe("ok");
  expect(tuState({})).toBeNull();
});
