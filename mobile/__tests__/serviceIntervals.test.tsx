/** The services due by a car's mileage (#1569): how often a car is serviced, the blocks on Submit's step 4, and the rows
 *  other screens show. */
import { describe, expect, jest, test } from "@jest/globals";
import { act, fireEvent, render, renderHook, screen } from "@testing-library/react-native";
import React, { useEffect, useState } from "react";

import { useSubmitFields } from "@/src/features/submit/hooks/useSubmitFields";
import { serviceInterval, type ServiceInterval } from "@/src/features/submit/serviceIntervals";
import { conditionRows } from "@/src/redesign/give/DetailSections";
import { StepService } from "@/src/redesign/submit/StepService";
import { dueServices, serviceRows } from "@/src/redesign/vehicle/model";

jest.mock("expo-router", () => ({ useNavigation: () => ({}), useLocalSearchParams: () => ({}) }));
jest.mock("@/src/components/MonthYearPicker", () => () => null);

const FULL = "Full Service History with Agents";
const EVERY_15: ServiceInterval = { every: 15000 };

describe("how often a car is serviced", () => {
  // Names as our catalogue has them.
  const car = (make_name: string, model_name: string, derivative_name: string, fuel_type = "Petrol", year_of_production = 2022) =>
    serviceInterval({ make_name, model_name, derivative_name, fuel_type, year_of_production });

  test.each<[string, ServiceInterval | null, ServiceInterval | null]>([
    ["a model with its own figure", car("Toyota", "HILUX 2016 ON", "HILUX 2.4 GD-6 RB SRX P/U D/C", "Diesel"), { every: 10000 }],
    ["the rest of that make", car("Toyota", "COROLLA CROSS", "COROLLA CROSS 1.8 XS"), EVERY_15],
    ["an engine with its own figure", car("Toyota", "FORTUNER", "FORTUNER 2.8GD-6 4X4", "Diesel"), { every: 10000 }],
    ["the same model with another engine", car("Toyota", "FORTUNER", "FORTUNER 4.0 V6 A/T"), EVERY_15],
    ["a make in capitals", car("NISSAN", "MAGNITE", "MAGNITE 1.0T ACENTA"), { every: 10000 }],
    ["BMW: a guide", car("BMW", "X1", "X1 sDRIVE18i"), { every: 15000, about: true }],
    ["Mercedes-Benz: a guide", car("Mercedes-Benz", "C-CLASS", "C200 A/T"), { every: 15000, about: true }],
    ["Audi: a guide", car("Audi", "A3", "A3 1.4T FSI"), { every: 15000, about: true }],
    ["a first service of its own", car("Omoda", "C5", "C5 1.5T"), { every: 15000, first: 10000 }],
    ["before a maker changed it", car("JAC", "T9", "T9 2.0 CTi LUX P/U D/C A/T", "Diesel", 2023), { every: 10000 }],
    ["after it", car("JAC", "T9", "T9 2.0 CTi LUX P/U D/C A/T", "Diesel", 2024), { every: 20000, first: 10000 }],
    ["the T9 since", car("JAC", "T9", "T9 2.0 CTi LUX P/U D/C A/T", "Diesel", 2026), { every: 15000, first: 10000 }],
    ["the Hunter of 2025", car("JAC", "T9", "T9 2.0 CTi HUNTER P/U D/C A/T", "Diesel", 2025), { every: 15000, first: 10000 }],
    ["the Hunter of 2026", car("JAC", "T9", "T9 2.0 CTi HUNTER 4X4 P/U D/C A/T", "Diesel", 2026), { every: 15000, first: 10000 }],
    ["the plug-in T9: no figure", car("JAC", "T9", "T9 2.0 CTi SUPER LUX 4X4 P/U D/C A/T PHEV", "Hybrid", 2026), null],
    ["the Pik Up", car("Mahindra", "SCORPIO / PIK UP", "PIK UP 2.2 mHAWK S6 P/U D/C", "Diesel"), { every: 20000, first: 10000 }],
    ["another Mahindra pick-up", car("Mahindra", "BOLERO", "BOLERO NEF P/U D/C", "Diesel"), null],
    ["an electric car", car("Volvo", "XC40", "XC40 RECHARGE", "Electric"), { every: 30000 }],
    ["an electric car we have no figure for", car("BMW", "iX3", "iX3 M SPORT", "Electric"), null],
    ["a make we have no figure for", car("Fiat", "500", "500 1.2"), null],
    ["a car without a make", serviceInterval({}), null],
  ])("%s", (_, answer, expected) => { expect(answer).toEqual(expected); });
});

let form: any;
function Step({ interval, start }: { interval: ServiceInterval | null; start?: object }) {
  const [vm, set] = useState<any>({ mileage: "47,300", serviceHistory: null, serviceRecord: null, ...start });
  useEffect(() => { form = vm; }, [vm]);
  return <StepService cols={1} interval={interval} vm={{ ...vm, setServiceRecord: (serviceRecord: unknown) => set((v: any) => ({ ...v, serviceRecord })),
    setServiceHistory: (serviceHistory: unknown) => set((v: any) => ({ ...v, serviceHistory })) }} />;
}
const tap = async (id: string) => { await fireEvent.press(screen.getByTestId(id)); };
/** The services shown, in thousands of km; the ticked ones. */
const blocks = () => Array.from({ length: 100 }, (_, i) => i + 1).filter((k) => screen.queryByTestId(`service-${k * 1000}`));
const ticked = () => blocks().filter((k) => screen.getByTestId(`service-${k * 1000}`).props.accessibilityState.selected);

test("a car serviced every 15 000 km shows three services at 47 300 km, and the dealer ticks them", async () => {
  await render(<Step interval={EVERY_15} />);
  expect(screen.getByText("This car is usually serviced every 15 000 km.")).toBeTruthy();
  expect(screen.getByText("Tick the ones in the service book.")).toBeTruthy();
  expect(blocks()).toEqual([15, 30, 45]);
  await tap("service-30000");
  await tap("service-15000");
  expect(form.serviceRecord).toEqual({ interval_km: 15000, done: [15000, 30000] });
  await tap("service-30000");
  expect(form.serviceRecord.done).toEqual([15000]);
  await tap("services-all");
  expect(form.serviceRecord.done).toEqual([15000, 30000, 45000]);
});

test.each([["warranty", "FactoryWarrantyStatus"], ["maintenance", "MaintenancePlanStatus"], ["service-plan", "ServicePlanStatus"]])(
  "tapping the picked %s answer again clears it (#1613)", async (id, name) => {
    const set = jest.fn();
    await render(<Step interval={EVERY_15} start={{ [name[0].toLowerCase() + name.slice(1)]: "active", ["set" + name]: set }} />);
    await tap(`${id}-Expired`);
    expect(set).toHaveBeenLastCalledWith("expired");
    await tap(`${id}-Active`);
    expect(set).toHaveBeenLastCalledWith(null);
  });

test("a first service of its own moves the ones after it", async () => {
  await render(<Step interval={{ every: 15000, first: 10000 }} />);
  expect(screen.getByText("This car is usually serviced at 10 000 km, then every 15 000 km.")).toBeTruthy();
  expect(blocks()).toEqual([10, 25, 40]);
  await tap("services-all");
  expect(form.serviceRecord).toEqual({ interval_km: 15000, first_km: 10000, done: [10000, 25000, 40000] });
});

test.each(["Partial", "Full, with agents", "Full, agents and non-agents"])("the services show when the history is %s", async (answer) => {
  await render(<Step interval={EVERY_15} />);
  await tap(`svc-${answer}`);
  expect(blocks()).toEqual([15, 30, 45]);
});

test("a guide can be changed to match the service book, and changed back", async () => {
  await render(<Step interval={{ every: 15000, about: true }} />);
  expect(screen.getByText("This car is usually serviced about every 15 000 km.")).toBeTruthy();
  expect(screen.queryByTestId("every-10000")).toBeNull();
  await tap("services-all");
  await tap("services-change");
  expect([10000, 15000, 20000, 25000, 30000].every((km) => screen.getByTestId(`every-${km}`))).toBe(true);
  await tap("every-10000");
  expect(screen.getByText("This car is serviced every 10 000 km.")).toBeTruthy();
  expect(screen.queryByTestId("every-10000")).toBeNull();
  // What is on the screen is what is saved: a tick that still falls on the interval stays, the others go.
  expect([blocks(), ticked()]).toEqual([[10, 20, 30, 40], [30]]);
  expect(form.serviceRecord).toEqual({ interval_km: 10000, done: [30000] });
  await tap("service-30000"); // nothing ticked: still the dealer's own interval
  expect([blocks(), form.serviceRecord]).toEqual([[10, 20, 30, 40], null]);
  await tap("services-change");
  await tap("every-15000");
  expect(screen.getByText("This car is usually serviced about every 15 000 km.")).toBeTruthy();
  expect(blocks()).toEqual([15, 30, 45]);
});

test("a car we have no figure for asks how often it is serviced", async () => {
  await render(<Step interval={null} />);
  expect(screen.getByText("How often is this car serviced?")).toBeTruthy();
  expect(blocks()).toEqual([]);
  await tap("every-20000");
  expect(blocks()).toEqual([20, 40]);
  await tap("services-all");
  expect(form.serviceRecord).toEqual({ interval_km: 20000, done: [20000, 40000] });
});

test("an interval beyond the mileage can still be changed", async () => {
  await render(<Step interval={null} start={{ mileage: "12,000" }} />);
  await tap("every-15000");
  expect(screen.getByText("No service is due yet.")).toBeTruthy();
  await tap("services-change");
  await tap("every-10000");
  expect(blocks()).toEqual([10]);
  expect(screen.getByText("Tick it if it is in the service book.")).toBeTruthy();
});

test("a car below its usual first service can still be changed to a shorter interval, and back", async () => {
  await render(<Step interval={EVERY_15} start={{ mileage: "12,000" }} />);
  expect(screen.getByText("No service is due yet.")).toBeTruthy();
  expect([blocks(), screen.queryByTestId("services-skip")]).toEqual([[], null]);
  await tap("services-change");
  await tap("every-10000");
  await tap("service-10000");
  expect(form.serviceRecord).toEqual({ interval_km: 10000, done: [10000] });
  await tap("services-change");
  await tap("every-15000");
  expect([blocks(), form.serviceRecord]).toEqual([[], null]);
  await tap("services-change"); // still there after going back
  await tap("every-10000");
  expect(blocks()).toEqual([10]);
});

test("a restored draft can go back to the usual interval and return", async () => {
  await render(<Step interval={EVERY_15} start={{ mileage: "12,000", serviceRecord: { interval_km: 10000, done: [10000] } }} />);
  expect([blocks(), ticked()]).toEqual([[10], [10]]);
  await tap("services-change");
  await tap("every-15000");
  expect([blocks(), form.serviceRecord]).toEqual([[], null]);
  expect(screen.getByTestId("services-change")).toBeTruthy();
});

test("skipping records nothing, and so does unticking the last one", async () => {
  await render(<Step interval={EVERY_15} />);
  await tap("services-all");
  await tap("services-skip");
  expect(form.serviceRecord).toBeNull();
  expect(screen.queryByTestId("services-due")).toBeNull();
  await tap("services-unskip");
  await tap("service-15000");
  await tap("service-15000");
  expect(form.serviceRecord).toBeNull();
});

test("nothing before the first service, with no service history, or beyond the mileage the server takes", async () => {
  const view = await render(<Step interval={EVERY_15} start={{ mileage: "9,000" }} />);
  expect(screen.queryByTestId("services-due")).toBeNull();
  await view.rerender(<Step key="ask" interval={null} start={{ mileage: "9,000" }} />);
  expect(screen.queryByTestId("services-due")).toBeNull();
  await view.rerender(<Step key="none" interval={EVERY_15} />);
  await tap("svc-None");
  expect(screen.queryByTestId("services-due")).toBeNull();
  for (const interval of [EVERY_15, null]) {
    await view.rerender(<Step key={`far-${interval?.every}`} interval={interval} start={{ mileage: "1,005,000" }} />);
    expect(screen.queryByTestId("services-due")).toBeNull();
  }
  expect(dueServices(5000, 1_000_000)).toHaveLength(200); // the most the server takes
  expect(dueServices(5000, 1_000_001)).toEqual([]);
});

test("a saved draft keeps its own interval and ticks, whatever our list says now", async () => {
  await render(<Step interval={EVERY_15} start={{ serviceRecord: { interval_km: 10000, done: [30000] } }} />);
  expect(screen.getByText("This car is serviced every 10 000 km.")).toBeTruthy();
  expect([blocks(), ticked()]).toEqual([[10, 20, 30, 40], [30]]);
  await tap("service-10000");
  expect(form.serviceRecord).toEqual({ interval_km: 10000, done: [10000, 30000] });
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
  expect(serviceRows({ ...car, service_record: { interval_km: 15000, first_km: 10000, done: [10000, 40000] } }))
    .toEqual([["Services done", "2 of 3"], ["Not in the book", "25 000 km"]]);
  expect(serviceRows({ ...car, service_record: { interval_km: 15000, done: [15000, 30000, 45000] } })).toEqual([["Services done", "3 of 3"]]);
  expect(conditionRows(car, true, "service").map(([label]) => label)).toEqual(["Service history", "Services done", "Not in the book", "Warranty · plans"]);
  for (const nothing of [{ service_record: null }, { service_history: "No Service History" }, { mileage: 9000 }, { mileage: 1_005_000 }]) {
    expect(serviceRows({ ...car, ...nothing })).toEqual([]);
  }
});
