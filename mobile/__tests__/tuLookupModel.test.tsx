/** #1399: the Home lookup sends the mileage, and when TransUnion can't link the VIN the dealer picks the model and it is
 *  looked up again by that M&M code, as Get Cover does. */
import { beforeEach, expect, it, jest } from "@jest/globals";
import React from "react";

import { act, fireEvent, render, screen } from "@testing-library/react-native";

const OPTIONS: Record<string, object> = {
  "": { years: [2016, 2017] },
  "year_of_production=2016": { makes: ["Jaguar"] },
  "year_of_production=2016&make=Jaguar": { models: ["XE"] },
  "year_of_production=2016&make=Jaguar&model=XE": { derivatives: ["XE 3.0 S/C S A/T"], derivative_mm_codes: { "XE 3.0 S/C S A/T": "29026300" } },
};
const mockLookups: { body: string; resolve: (v: unknown) => void }[] = [];
const mockApiFetch = jest.fn((path: string, init?: { body?: string }) => {
  if (path.startsWith("/api/vehicles/options")) return Promise.resolve(OPTIONS[path.split("?")[1] ?? ""] ?? {});
  return new Promise((resolve) => { mockLookups.push({ body: init?.body ?? "", resolve }); });
});
jest.mock("@/src/api", () => ({ apiFetch: (path: string, init?: { body?: string }) => mockApiFetch(path, init) }));
jest.mock("react-native-safe-area-context", () => ({ useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }) }));
// The wheel picker, as plain buttons: one per option.
jest.mock("@/src/redesign/submit/controls", () => { const { Pressable, Text, View } = jest.requireActual<typeof import("react-native")>("react-native"); return {
  Select: ({ options, onChange, testID, disabled }: { options: (string | number)[]; onChange: (v: string | number) => void; testID: string; disabled?: boolean }) =>
    <View testID={testID}>{options.map((o) => <Pressable key={String(o)} disabled={disabled} testID={`${testID}-${o}`} onPress={() => onChange(o)}><Text>{String(o)}</Text></Pressable>)}</View>,
}; });

import TuLookupSheet from "@/src/redesign/home/TuLookupSheet";

beforeEach(() => { mockLookups.length = 0; mockApiFetch.mockClear(); });

async function lookUp() {
  await render(<TuLookupSheet initial={{ vin: "", plate: "" }} onScan={() => {}} onClose={() => {}} />);
  await fireEvent.changeText(screen.getByTestId("tu-guide-vin-input"), "sajaa4bn5ga123516");
  await fireEvent.changeText(screen.getByTestId("tu-guide-plate-input"), "mz27bmgp");
  expect(screen.getByTestId("tu-guide-fetch-btn")).toBeDisabled();  // the mileage is needed too
  await fireEvent.changeText(screen.getByTestId("tu-guide-km-input"), "114 000 km");
  await fireEvent.press(screen.getByTestId("tu-guide-fetch-btn"));
}

it("sends the mileage with the VIN and plate", async () => {
  await lookUp();
  expect(JSON.parse(mockLookups[0].body)).toEqual({ vin: "SAJAA4BN5GA123516", reg: "MZ27BMGP", mileage: 114000 });
});

it("an unlinked VIN asks for the model and looks up again by its M&M code", async () => {
  await lookUp();
  await act(async () => mockLookups[0].resolve({ result_code: "MSG039", trade: null, retail: null, mm_code: null }));
  expect(await screen.findByText(/match this VIN to a vehicle/)).toBeTruthy();
  expect(screen.getByTestId("tu-guide-model-btn")).toBeDisabled();
  await fireEvent.press(await screen.findByTestId("tu-pick-year_of_production-2016"));
  await fireEvent.press(await screen.findByTestId("tu-pick-make-Jaguar"));
  await fireEvent.press(await screen.findByTestId("tu-pick-model-XE"));
  await fireEvent.press(await screen.findByTestId("tu-pick-derivative-XE 3.0 S/C S A/T"));
  await fireEvent.press(screen.getByTestId("tu-guide-model-btn"));
  expect(JSON.parse(mockLookups[1].body)).toEqual({ vin: "SAJAA4BN5GA123516", reg: "MZ27BMGP", mileage: 114000, mm_code: "29026300" });
  await act(async () => mockLookups[1].resolve({ result_code: null, trade: 296600, retail: 384900, list_price: 1021036,
    mm_code: "29026300", make: "Jaguar", model: "XE", derivative: "XE 3.0 S/C S A/T", year: 2016, fetched_at: null }));
  expect(await screen.findByText("R 296 600")).toBeTruthy();
  expect(mockLookups).toHaveLength(2);
});
