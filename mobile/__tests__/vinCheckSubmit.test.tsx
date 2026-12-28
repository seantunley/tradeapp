/** #1044 review: Submit asks the VIN check for the dealership the car is for (the one the TransUnion lookup and the
 *  submit name) and, at the last check, for the quote the dealer accepted. */
import { beforeEach, expect, it, jest } from "@jest/globals";
import { act, fireEvent, render, screen } from "@testing-library/react-native";
import React from "react";

const mockCheck = jest.fn<(car: any, seen: Set<string>) => Promise<string>>();
const mockSend = jest.fn();
let mockPicked: string | null = "D1";
let mockEdit: { from: string | null; dealership: string | null } = { from: null, dealership: null };
let mockDesk = false; // an edit runs only on the desktop layout in a browser (#1344)
jest.mock("@/src/redesign/tokens", () => ({ ...jest.requireActual<object>("@/src/redesign/tokens"), useDesk: () => mockDesk, nativeApp: () => false }));
jest.mock("expo-router", () => ({ useRouter: () => ({}), useIsFocused: () => true, useLocalSearchParams: () => ({}), usePathname: () => "/submit", Link: "Link" }));
jest.mock("@/src/utils/features", () => ({
  useFeatures: () => ({ feedDays: false, loaded: true }),
  feedDaysConfirmed: async () => true,
}));
jest.mock("@/src/context/AuthContext", () => ({ useAuth: () => ({ user: { id: "u1", role: "dealer" } }) }));
jest.mock("@/src/features/groups/DealershipSwitcher", () => ({
  SubmitDealershipPicker: () => null, submitDealershipId: () => mockPicked, useActingDealership: () => null }));
const mockLookupFor: (string | null)[] = []; // the dealership each TransUnion lookup is asked for
let mockQuote: object = {};
jest.mock("@/src/features/submit/useTuQuote", () => ({
  useTuQuote: (_inputs: unknown, _on: boolean, dealership: string | null) => { mockLookupFor.push(dealership); return { state: "ok", id: "q1", trade: 100000, ...mockQuote }; } }));
jest.mock("@/src/redesign/submit/useCatalogue", () => ({ useCatalogue: () => ({ check: async () => null }) }));
jest.mock("@/src/redesign/submit/useScanLink", () => ({ useScanLink: () => {} }));
jest.mock("@/src/redesign/submit/StepVehicle", () => ({ StepVehicle: () => null }));
jest.mock("@/src/redesign/submit/StepService", () => ({ StepService: () => null }));
jest.mock("@/src/redesign/submit/StepCondition", () => ({ StepCondition: () => null }));
jest.mock("@/src/redesign/submit/Frame", () => ({ ...jest.requireActual<object>("@/src/redesign/submit/Frame"), Summary: () => null }));
jest.mock("@/src/redesign/submit/StepPhotos", () => ({ StepPhotos: () => null }));
jest.mock("@/src/redesign/submit/StepRecon", () => ({ StepRecon: () => null }));
jest.mock("@/src/redesign/submit/vinCheck", () => ({ checkVin: (car: any, seen: Set<string>) => mockCheck(car, seen) }));
jest.mock("@/src/features/submit/useSubmitVehicle", () => ({
  useSubmitVehicle: () => {
    const { useState } = jest.requireActual<typeof import("react")>("react");
    const [error, setError] = useState<string | null>(null);
    const form: any = { error, setError, feedDays: "14", unseen: true, bodyType: "SUV", photos: {}, loadedDraftId: null,
      vin: "WVWZZZAUZEW000001", make: "VW", model: "Golf", yearOfProduction: 2014, manualEntry: false,
      resubmitFromId: mockEdit.from, resubmitDealershipId: mockEdit.dealership, extrasFitted: [], extrasOther: "", reconItems: [],
      validateStep: () => null, handleSubmit: mockSend };
    return new Proxy(form, { get: (o, k: string) => (k in o ? o[k] : /^(set|ask)/.test(k) ? () => {} : undefined) });
  },
}));
// eslint-disable-next-line import/first
import { SubmitRedesign } from "@/src/redesign/submit/SubmitRedesign";

const press = async (id: string) => { await act(async () => { fireEvent.press(screen.getByTestId(id)); }); };
async function submit() {
  await render(<SubmitRedesign />);
  while (screen.queryByTestId("continue")) await press("continue");
  await press("submit");
}
beforeEach(() => {
  mockDesk = false;
  mockCheck.mockReset().mockResolvedValue("ok");
  mockSend.mockClear();
  mockPicked = "D1";
  mockLookupFor.length = 0;
  mockQuote = {};
  mockEdit = { from: null, dealership: null };
});

it("asks for the picked dealership on the first step and for it and the accepted quote at Submit", async () => {
  await submit();
  const [first, last] = [mockCheck.mock.calls[0][0], mockCheck.mock.calls.at(-1)![0]];
  expect(mockCheck).toHaveBeenCalledTimes(2);
  expect(first).toMatchObject({ dealership: "D1", quoteId: null });  // no lookup is held yet
  expect(last).toMatchObject({ dealership: "D1", quoteId: "q1", vin: "WVWZZZAUZEW000001" });
  expect(new Set(mockLookupFor)).toEqual(new Set(["D1"]));
});

it("asks for another branch when that is the one picked", async () => {
  mockPicked = "D2";
  await submit();
  expect(mockCheck.mock.calls.map((c) => c[0].dealership)).toEqual(["D2", "D2"]);
  expect(new Set(mockLookupFor)).toEqual(new Set(["D2"]));
});

it("asks for the dealership an edited car belongs to, as the submit sends it", async () => {
  mockEdit = { from: "car-1", dealership: "D9" };
  mockDesk = true;
  await submit();
  expect(mockCheck.mock.calls.map((c) => c[0].dealership)).toEqual(["D9", "D9"]);
  expect(new Set(mockLookupFor)).toEqual(new Set(["D9"]));  // the picker still says D1: the lookup is for the edited car's dealership
});

it("tells the dealer when TransUnion matched the VIN to another variant (#1591)", async () => {
  await submit();
  expect(screen.queryByTestId("tu-other-variant")).toBeNull();
  await screen.unmount();
  mockQuote = { other: "3.0 HSE (250KW)" };
  await submit();
  expect(screen.getByText(/matched this VIN to 3\.0 HSE \(250KW\)\. The value shown is for the variant you picked\./)).toBeTruthy();
  await screen.unmount();
  mockQuote = { other: "3.0 HSE (250KW)", state: "none", id: null, trade: null };
  await submit();
  expect(screen.getByText(/It has no trade figure for the variant you picked\./)).toBeTruthy();
});
