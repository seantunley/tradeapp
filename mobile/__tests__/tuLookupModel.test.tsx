/** #1399: the Home lookup sends the mileage, and when TransUnion can't link the VIN the dealer picks the model and it is
 *  looked up again by that M&M code, as Get Cover does. */
import { beforeEach, expect, it, jest } from "@jest/globals";
import React from "react";

import { act, fireEvent, render, screen } from "@testing-library/react-native";

const q = (o: Record<string, string>) => new URLSearchParams(o).toString();
const XE = { year_of_production: "2016", make: "Jaguar", model: "XE" };
const OPTIONS: Record<string, object> = {
  "": { years: [2016, 2017, 2018] },
  "year_of_production=2016": { makes: ["Jaguar"] },
  "year_of_production=2017": { makes: ["Audi"] },
  "year_of_production=2018": { makes: ["Kia"] },
  "year_of_production=2016&make=Jaguar": { models: ["XE"] },
  // "XE 2.0" has two codes: the list leaves it out, and fuel then gearbox narrow it (#1400 review).
  [q(XE)]: { derivatives: ["XE 3.0 S/C S A/T", "XE 2.0", "XE 2.0 twin"], derivative_mm_codes: { "XE 3.0 S/C S A/T": "29026300" } },
  [q({ ...XE, derivative: "XE 3.0 S/C S A/T" })]: { fuel_types: ["Petrol"], derivative_mm_codes: { "XE 3.0 S/C S A/T": "29026300" }, count: 1 },
  [q({ ...XE, derivative: "XE 2.0" })]: { fuel_types: ["Diesel", "Petrol"], derivative_mm_codes: {}, count: 2 },
  [q({ ...XE, derivative: "XE 2.0", fuel_type: "Diesel" })]: { transmissions: ["Automatic"], derivative_mm_codes: { "XE 2.0": "29026111" }, count: 1 },
  [q({ ...XE, derivative: "XE 2.0 twin" })]: { fuel_types: ["Petrol"], derivative_mm_codes: {}, count: 2 },
  [q({ ...XE, derivative: "XE 2.0 twin", fuel_type: "Petrol" })]: { transmissions: ["Automatic"], derivative_mm_codes: {}, count: 2 },
  [q({ ...XE, derivative: "XE 2.0 twin", fuel_type: "Petrol", transmission: "Automatic" })]: { derivative_mm_codes: {}, count: 2 },
};
let mockOptionsDown = false;
const mockLookups: { body: string; resolve: (v: unknown) => void; reject: (e: unknown) => void }[] = [];
const mockApiFetch = jest.fn((path: string, init?: { body?: string }) => {
  if (path.startsWith("/api/vehicles/options")) {
    return mockOptionsDown ? Promise.reject(new Error("offline")) : Promise.resolve(OPTIONS[path.split("?")[1] ?? ""] ?? {});
  }
  return new Promise((resolve, reject) => { mockLookups.push({ body: init?.body ?? "", resolve, reject }); });
});
jest.mock("@/src/api", () => ({ apiFetch: (path: string, init?: { body?: string }) => mockApiFetch(path, init) }));
jest.mock("react-native-safe-area-context", () => ({ useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }) }));
// The wheel picker, as plain buttons: one per option.
jest.mock("@/src/redesign/submit/controls", () => { const { Pressable, Text, View } = jest.requireActual<typeof import("react-native")>("react-native"); return {
  Select: ({ options, onChange, testID, disabled }: { options: (string | number)[]; onChange: (v: string | number) => void; testID: string; disabled?: boolean }) =>
    <View testID={testID}>{options.map((o) => <Pressable key={String(o)} disabled={disabled} testID={`${testID}-${o}`} onPress={() => onChange(o)}><Text>{String(o)}</Text></Pressable>)}</View>,
}; });

import TuLookupSheet from "@/src/redesign/home/TuLookupSheet";

beforeEach(() => { mockLookups.length = 0; mockApiFetch.mockClear(); mockOptionsDown = false; });

async function lookUp() {
  await render(<TuLookupSheet initial={{ vin: "", plate: "" }} onScan={() => {}} onClose={() => {}} />);
  await fireEvent.changeText(screen.getByTestId("tu-guide-vin-input"), "sajaa4bn5ga123516");
  await fireEvent.changeText(screen.getByTestId("tu-guide-plate-input"), "mz27bmgp");
  expect(screen.getByTestId("tu-guide-fetch-btn")).toBeDisabled();  // the mileage is needed too
  await fireEvent.changeText(screen.getByTestId("tu-guide-km-input"), "114 000 km");
  expect(screen.getByTestId("tu-guide-fetch-btn")).toBeDisabled();  // and the year, asked for and never guessed (#1499)
  await fireEvent.changeText(screen.getByTestId("tu-guide-year-input"), "1899");
  expect(screen.getByTestId("tu-guide-fetch-btn")).toBeDisabled();
  await fireEvent.changeText(screen.getByTestId("tu-guide-year-input"), "2017");
  await fireEvent.press(screen.getByTestId("tu-guide-fetch-btn"));
}

it("sends the mileage and the year with the VIN and plate", async () => {
  await lookUp();
  expect(JSON.parse(mockLookups[0].body)).toEqual({ vin: "SAJAA4BN5GA123516", reg: "MZ27BMGP", mileage: 114000, manufacture_year: 2017 });
});

it("an unlinked VIN asks for the model and looks up again by its M&M code", async () => {
  await lookUp();
  await act(async () => mockLookups[0].resolve({ result_code: "MSG039", trade: null, retail: null, mm_code: null }));
  expect(await screen.findByText(/match this VIN to a vehicle/)).toBeTruthy();
  expect(screen.getByTestId("tu-guide-model-btn")).toBeDisabled();
  expect(await screen.findByTestId("tu-pick-make-Audi")).toBeTruthy();  // the lists start from the year typed (#1499)
  await fireEvent.press(await screen.findByTestId("tu-pick-year_of_production-2016"));
  await fireEvent.press(await screen.findByTestId("tu-pick-make-Jaguar"));
  await fireEvent.press(await screen.findByTestId("tu-pick-model-XE"));
  await fireEvent.press(await screen.findByTestId("tu-pick-derivative-XE 3.0 S/C S A/T"));
  await fireEvent.press(screen.getByTestId("tu-guide-model-btn"));
  expect(JSON.parse(mockLookups[1].body)).toEqual({ vin: "SAJAA4BN5GA123516", reg: "MZ27BMGP", mileage: 114000,
    manufacture_year: 2016, mm_code: "29026300" });  // the picked car's own year
  await act(async () => mockLookups[1].resolve({ result_code: null, trade: 296600, retail: 384900, list_price: 1021036,
    mm_code: "29026300", make: "Jaguar", model: "XE", derivative: "XE 3.0 S/C S A/T", year: 2016, fetched_at: null }));
  expect(await screen.findByText("R 296 600")).toBeTruthy();
  expect(mockLookups).toHaveLength(2);
});

async function unmatched() {
  await lookUp();
  await act(async () => mockLookups[0].resolve({ result_code: "MSG039", trade: null, retail: null, mm_code: null }));
  for (const id of ["year_of_production-2016", "make-Jaguar", "model-XE"]) await fireEvent.press(await screen.findByTestId(`tu-pick-${id}`));
}

it("holds New lookup during the model lookup, and a failed one keeps the chosen car (#1400 review)", async () => {
  await unmatched();
  await fireEvent.press(await screen.findByTestId("tu-pick-derivative-XE 3.0 S/C S A/T"));
  await fireEvent.press(screen.getByTestId("tu-guide-model-btn"));
  expect(screen.getByTestId("tu-guide-new-lookup-btn")).toBeDisabled();
  await fireEvent.press(screen.getByTestId("tu-guide-new-lookup-btn"));  // no reset under a running lookup
  await act(async () => mockLookups[1].reject(new Error("timeout")));
  expect(await screen.findByText("Couldn’t fetch values. Try again.")).toBeTruthy();
  expect(screen.getByTestId("tu-guide-model-btn")).toBeEnabled();  // the picks and their code are still there
  await fireEvent.press(screen.getByTestId("tu-guide-model-btn"));
  expect(JSON.parse(mockLookups[2].body).mm_code).toBe("29026300");
});

it("narrows a derivative with several codes by fuel and gearbox, and never guesses one (#1400 review)", async () => {
  await unmatched();
  await fireEvent.press(await screen.findByTestId("tu-pick-derivative-XE 2.0"));
  expect(screen.getByTestId("tu-guide-model-btn")).toBeDisabled();
  await fireEvent.press(await screen.findByTestId("tu-pick-fuel_type-Diesel"));
  await screen.findByTestId("tu-pick-transmission-Automatic");
  await act(async () => {});
  expect(screen.getByTestId("tu-guide-model-btn")).toBeEnabled();
  await fireEvent.press(screen.getByTestId("tu-guide-model-btn"));
  expect(JSON.parse(mockLookups[1].body).mm_code).toBe("29026111");
});

it("says so when fuel and gearbox still leave several codes", async () => {
  await unmatched();
  await fireEvent.press(await screen.findByTestId("tu-pick-derivative-XE 2.0 twin"));
  await fireEvent.press(await screen.findByTestId("tu-pick-fuel_type-Petrol"));
  await fireEvent.press(await screen.findByTestId("tu-pick-transmission-Automatic"));
  expect(await screen.findByTestId("tu-pick-no-code")).toBeTruthy();
  expect(screen.getByTestId("tu-guide-model-btn")).toBeDisabled();
});

it("offers Try again when a list of cars doesn't load", async () => {
  await lookUp();
  await act(async () => mockLookups[0].resolve({ result_code: "MSG039", trade: null, retail: null, mm_code: null }));
  await screen.findByTestId("tu-pick-make-Audi");
  mockOptionsDown = true;  // 2018's makes aren't cached yet
  await fireEvent.press(await screen.findByTestId("tu-pick-year_of_production-2018"));
  await fireEvent.press(await screen.findByTestId("tu-pick-retry"));
  expect(screen.queryByTestId("tu-pick-make-Audi")).toBeNull();
  mockOptionsDown = false;
  await fireEvent.press(screen.getByTestId("tu-pick-retry"));
  expect(await screen.findByTestId("tu-pick-make-Kia")).toBeTruthy();
  expect(screen.queryByTestId("tu-pick-retry")).toBeNull();
});
