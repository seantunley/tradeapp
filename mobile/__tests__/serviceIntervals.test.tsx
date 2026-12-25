/** The services due by a car's mileage (#1569): the lookup, the blocks on Submit's step 4, and the rows other screens show. */
import React, { useEffect, useState } from "react";
import { act, fireEvent, render, renderHook, screen, waitFor } from "@testing-library/react-native";

import { apiFetch } from "@/src/api";
import { useSubmitFields } from "@/src/features/submit/hooks/useSubmitFields";
import { useServiceInterval } from "@/src/features/submit/useServiceInterval";
import { conditionRows } from "@/src/redesign/give/DetailSections";
import { StepService } from "@/src/redesign/submit/StepService";
import { dueServices, serviceRows } from "@/src/redesign/vehicle/model";

jest.mock("@/src/api", () => ({ apiFetch: jest.fn() }));
jest.mock("expo-router", () => ({ useNavigation: () => ({}), useLocalSearchParams: () => ({}) }));
jest.mock("@/src/components/MonthYearPicker", () => () => null);

const api = apiFetch as jest.Mock;
const link = (n: number) => `https://www.autotrader.co.za/car-for-sale/suzuki/swift/1.2-gl/${n}`;
const swift = { make_name: "SUZUKI", model_name: "SWIFT", derivative_name: "1.2 GL", year_of_production: 2020, fuel_type: "Petrol", transmission: "Manual" };
const FULL = "Full Service History with Agents";

/** The search answers `rows`; an advert's page answers from `pages`. */
function site(rows: object[], pages: Record<string, object | null>) {
  api.mockImplementation(async (path: string) => {
    if (!path.includes("/details?")) return { status: "ok", listings: rows };
    const url = decodeURIComponent(path.split("advert=")[1]);
    return { status: "ok", adverts: { [url]: pages[url] ?? null } };
  });
}
const pagesRead = () => api.mock.calls.filter(([path]) => path.includes("/details?")).length;

beforeEach(() => api.mockReset());

test("the interval is this version's own, from one advert's page", async () => {
  site([{ url: link(1111111), match: "other" }, { url: link(2222222), match: "wider" }, { url: link(3333333), match: "exact" }, { url: link(4444444), match: "exact" }],
    { [link(1111111)]: { interval_km: 10000 }, [link(3333333)]: { interval_km: 15000 } });
  const { result, rerender } = await renderHook(({ on }: { on: boolean }) => useServiceInterval(swift, on), { initialProps: { on: true } });
  await waitFor(() => expect(result.current).toBe(15000));
  expect(api.mock.calls[0][0]).toContain("source=autotrader&make=Suzuki&model=Swift&year=2020&year_to=2020");
  await rerender({ on: false }); // back to an earlier step and on again: not asked twice
  await rerender({ on: true });
  expect(result.current).toBe(15000);
  expect(api).toHaveBeenCalledTimes(2);
});

test("an advert that has gone gives way to the next; a car without a fixed interval reads only one", async () => {
  site([1111111, 2222222, 3333333].map((n) => ({ url: link(n), match: "exact" })), { [link(2222222)]: { interval_km: 20000 } });
  const gone = await renderHook(() => useServiceInterval(swift, true));
  await waitFor(() => expect(gone.result.current).toBe(20000));
  expect(pagesRead()).toBe(2);
  api.mockClear();
  site([1111111, 2222222].map((n) => ({ url: link(n), match: "exact" })), { [link(1111111)]: { interval_km: null }, [link(2222222)]: { interval_km: 15000 } });
  const flexible = await renderHook(() => useServiceInterval({ ...swift, derivative_name: "1.4T Sport" }, true));
  await waitFor(() => expect(flexible.result.current).toBeNull());
  expect(pagesRead()).toBe(1);
});

test("nothing is looked up before it is needed, and a failure leaves the step as it was", async () => {
  expect((await renderHook(() => useServiceInterval(swift, false))).result.current).toBeNull();
  expect((await renderHook(() => useServiceInterval({ ...swift, derivative_name: null }, true))).result.current).toBeNull();
  expect(api).not.toHaveBeenCalled();
  api.mockRejectedValue(new Error("offline"));
  const { result } = await renderHook(() => useServiceInterval(swift, true));
  await waitFor(() => expect(result.current).toBeNull());
});

let form: any;
function Step({ interval, start }: { interval?: number | null; start?: object }) {
  const [vm, set] = useState<any>({ mileage: "47,300", serviceHistory: null, serviceRecord: null, ...start });
  useEffect(() => { form = vm; }, [vm]);
  return <StepService cols={1} interval={interval} vm={{ ...vm, setServiceRecord: (serviceRecord: unknown) => set((v: any) => ({ ...v, serviceRecord })),
    setServiceHistory: (serviceHistory: unknown) => set((v: any) => ({ ...v, serviceHistory })) }} />;
}
const tap = async (id: string) => { await fireEvent.press(screen.getByTestId(id)); };

test("a car serviced every 15 000 km shows three services at 47 300 km, and the dealer ticks them", async () => {
  await render(<Step interval={15000} />);
  expect(screen.getByText("This car is serviced every 15 000 km. Tick the ones in the service book.")).toBeTruthy();
  expect([15000, 30000, 45000].map((km) => !!screen.getByTestId(`service-${km}`))).toEqual([true, true, true]);
  expect(screen.queryByTestId("service-60000")).toBeNull();
  await tap("service-30000");
  await tap("service-15000");
  expect(form.serviceRecord).toEqual({ interval_km: 15000, done: [15000, 30000] });
  await tap("service-30000");
  expect(form.serviceRecord.done).toEqual([15000]);
  await tap("services-all");
  expect(form.serviceRecord.done).toEqual([15000, 30000, 45000]);
});

test.each(["Partial", "Full, with agents", "Full, agents and non-agents"])("the services show when the history is %s", async (answer) => {
  await render(<Step interval={15000} />);
  await tap(`svc-${answer}`);
  expect([15000, 30000, 45000].map((km) => !!screen.getByTestId(`service-${km}`))).toEqual([true, true, true]);
});

test("skipping records nothing, and so does unticking the last one", async () => {
  await render(<Step interval={15000} />);
  await tap("services-all");
  await tap("services-skip");
  expect(form.serviceRecord).toBeNull();
  expect(screen.queryByTestId("services-due")).toBeNull();
  await tap("services-unskip");
  await tap("service-15000");
  await tap("service-15000");
  expect(form.serviceRecord).toBeNull();
});

test("no blocks without an interval, before the first service, or with no service history", async () => {
  const view = await render(<Step interval={null} />);
  expect(screen.queryByTestId("services-due")).toBeNull();
  await view.rerender(<Step key="new" interval={15000} start={{ mileage: "9,000" }} />);
  expect(screen.queryByTestId("services-due")).toBeNull();
  await view.rerender(<Step key="none" interval={15000} />);
  await tap("svc-None");
  expect(screen.queryByTestId("services-due")).toBeNull();
  await view.rerender(<Step key="looking" />);
  expect(screen.getByText("Looking up how often this car is serviced…")).toBeTruthy();
});

test("a saved draft keeps its ticks while the interval is looked up again", async () => {
  await render(<Step start={{ serviceRecord: { interval_km: 15000, done: [30000] } }} />);
  expect(screen.getByTestId("service-30000").props.accessibilityState.selected).toBe(true);
  expect(screen.getByTestId("service-15000").props.accessibilityState.selected).toBe(false);
});

test("another car starts without the last one's ticks", async () => {
  const { result } = await renderHook(() => useSubmitFields());
  await act(async () => { result.current.setDerivative("1.2 GL"); result.current.setServiceRecord({ interval_km: 15000, done: [15000] }); });
  expect(result.current.collectDraftPayload().service_record).toEqual({ interval_km: 15000, done: [15000] });
  await act(async () => { result.current.setDerivative("1.4T Sport"); });
  expect(result.current.serviceRecord).toBeNull();
});

test("every page with the service history shows the services beside it", () => {
  const car = { mileage: 47300, service_history: FULL, service_record: { interval_km: 15000, done: [15000, 30000] } };
  expect(dueServices(15000, 45000)).toEqual([15000, 30000, 45000]);
  expect(serviceRows(car)).toEqual([["Services done", "2 of 3"], ["Not in the book", "45 000 km"]]);
  expect(serviceRows({ ...car, service_record: { interval_km: 15000, done: [15000, 30000, 45000] } })).toEqual([["Services done", "3 of 3"]]);
  expect(conditionRows(car, true, "service").map(([label]) => label)).toEqual(["Service history", "Services done", "Not in the book", "Warranty · plans"]);
  for (const nothing of [{ service_record: null }, { service_history: "No Service History" }, { mileage: 9000 }]) {
    expect(serviceRows({ ...car, ...nothing })).toEqual([]);
  }
});
