/**
 * The owner on PR #571 (8 December 2026): after a no-price TransUnion answer for corrected details, the car page shows
 * that TransUnion couldn't match the corrected VIN and registration (#702: MSG039 is a failed match, not a model missing
 * from the catalogue), with the older price still visible but labelled as being
 * for the previous details, never as this car's current value. Classic page (TuValuesCard via tuState and the lookup)
 * and new-look page (Market tab, the cover summary line). Dealer text names only TransUnion, with no AI wording.
 */
import { afterEach, beforeEach, expect, jest, test } from "@jest/globals";
import { act, render, renderHook, screen } from "@testing-library/react-native";

const mockFetch = jest.fn<(path: string, init?: { method?: string; body?: string }) => Promise<any>>();
jest.mock("@/src/api", () => ({
  apiFetch: (path: string, init?: { method?: string; body?: string }) => mockFetch(path, init),
  setRecordDealership: () => {},
}));
jest.mock("@/src/context/AuthContext", () => ({ useAuth: () => ({ user: { id: "ua", role: "dealer", dealership_id: "DA" } }) }));
jest.mock("expo-router", () => ({ useLocalSearchParams: () => ({ id: "car1" }), useRouter: () => ({ push: jest.fn() }) }));

import TuValuesCard from "@/src/components/vehicle/TuValuesCard";
import { useVehicleCore, tuState } from "@/src/features/vehicle/hooks/useVehicleCore";
import { tuFigures } from "@/src/features/vehicle/tuAnswer";
import { rand } from "@/src/redesign/format";
import { marketLine } from "@/src/redesign/vehicle/model";
import { MarketTab } from "@/src/redesign/vehicle/Tabs";

const A = "WVWZZZ1KZAW000001|CA123456|1000|2020|G|None|None";
const B = "WVWZZZ1KZAW000001|CA999999|1000|2020|G|None|None";
// Valued for plate A; the plate was corrected to B, and TransUnion has no price for B.
const CAR = {
  id: "car1", vin: "WVWZZZ1KZAW000001", dealership_id: "DA", license_number: "CA999999", status: "pending",
  tu_values_trade: 250000, tu_values_retail: 290000, tu_values_mm_code: "12345678",
  tu_values_fetched_at: "2026-12-07T09:00:00+00:00", tu_values_valued_key: A,
  tu_values_last_attempt_at: "2026-12-08T09:00:00+00:00", tu_values_result_code: "MSG039",
  tu_values_attempt: { key: B, at: "2026-12-08T09:00:00+00:00", trade: null, retail: null, list_price: null,
                       mm_code: null, result_code: "MSG039" },
};
const PREVIOUS = /^Previous details: R\s250\s000 trade · R\s290\s000 retail$/;
const NOTE = "TransUnion couldn't match the corrected VIN and registration to a vehicle. Check both against the licence disc.";
const clean = (t: string) => expect(t).not.toMatch(/Kredo|OutVIN|CarTrust|\bAI\b|artificial/i);

beforeEach(() => {
  jest.useFakeTimers();
  mockFetch.mockReset();
});
afterEach(() => {
  jest.useRealTimers();
});

test("the classic card shows the latest answer, and the older price only as the previous details'", async () => {
  const state = tuState(CAR) as any;
  expect(state).toMatchObject({ kind: "not_in_catalogue", resultCode: "MSG039", note: NOTE,
                                previous: { trade: 250000, retail: 290000, label: "Previous details" } });
  await render(
    <TuValuesCard testIdPrefix="web-market-values" state={state.kind} note={state.note} previous={state.previous}
      vin={CAR.vin} licenseNumber={CAR.license_number} onRefresh={() => {}}
      snapshot={{ mmCode: null, newListPriceZar: null, tradeZar: null, retailZar: null, fetchedAt: state.fetchedAt }} />,
  );
  expect(screen.getByText(NOTE)).toBeTruthy();
  expect(screen.getByTestId("web-market-values-previous").props.children).toMatch(PREVIOUS);
  expect(screen.getByTestId("web-market-values-trade").props.children).toBe("—");  // not the current value
  expect(screen.getByTestId("web-market-values-retail").props.children).toBe("—");
  clean(NOTE);
});

test("the new-look page shows the same: no current value, the note, the older price labelled", async () => {
  const tu = tuFigures(CAR, rand);
  expect(tu).toEqual({ trade: null, retail: null, note: NOTE, previous: "Previous details: R 250 000 trade · R 290 000 retail", estimate: false, answered: true });
  await render(<MarketTab trade={tu.trade} retail={tu.retail} note={tu.note} previous={tu.previous} sites={[]} onOpen={jest.fn()} />);
  expect(screen.getByTestId("market-tu-trade").props.children).toBe("—");
  expect(screen.getByTestId("market-tu-note").props.children).toBe(NOTE);
  expect(screen.getByTestId("market-tu-previous").props.children).toBe("Previous details: R 250 000 trade · R 290 000 retail");
  expect(marketLine(CAR)).toBe("Previous details: R 250 000 trade · R 290 000 retail");  // never "trade R 250 000"
  clean(tu.previous!);
});

test("a price for the current details is shown as current, as before", () => {
  const priced = { ...CAR, tu_values_attempt: { ...CAR.tu_values_attempt, key: A, at: CAR.tu_values_fetched_at, trade: 250000, retail: 290000 } };
  expect(tuState(priced)).toMatchObject({ kind: "ok", trade: 250000, retail: 290000 });
  expect(tuFigures(priced, rand)).toMatchObject({ trade: 250000, retail: 290000, note: null, previous: null });
  // the same details, priced before and not now: the older value is labelled as earlier, still not current
  const same = { ...CAR, tu_values_attempt: { ...CAR.tu_values_attempt, key: A } };
  expect(tuFigures(same, rand)).toMatchObject({ trade: null, note: "TransUnion couldn't match this VIN and registration to a vehicle. Check both against the licence disc.",
                                                previous: "Earlier TransUnion value: R 250 000 trade · R 290 000 retail" });
});

test("a Refresh that comes back without a price for corrected details shows it at once, older price labelled", async () => {
  mockFetch.mockImplementation(async (p) => (p === "/api/kredo/tu-values"
    ? { trade: null, retail: null, list_price: null, mm_code: null, result_code: "MSG039", key: B,
        fetched_at: "2026-12-08T10:00:00+00:00", last_attempt_at: "2026-12-08T10:00:00+00:00" }
    : {}));
  const { result, unmount } = await renderHook(() => useVehicleCore());
  const valued: any = { ...CAR };  // valued for plate A, plate corrected, not looked up yet
  for (const k of ["tu_values_attempt", "tu_values_last_attempt_at", "tu_values_result_code"]) delete valued[k];
  await act(async () => { result.current.setSub(valued as never); });
  await act(async () => { await result.current.fetchTuValues(); });
  expect(result.current.tuValues).toMatchObject({ kind: "not_in_catalogue", note: NOTE,
                                                  previous: { trade: 250000, retail: 290000, label: "Previous details" } });
  expect((result.current.sub as any).tu_values_trade).toBe(250000);  // the last good valuation is kept
  await unmount();
});
