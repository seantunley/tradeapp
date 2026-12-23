/** #1344 (owner, 18 Dec 2026): a car's record is edited only on a computer. An edit link opened on the phone layout
 *  shows a note and a way back instead of the form; the desktop layout still edits. */
import { beforeEach, expect, it, jest } from "@jest/globals";
import { act, fireEvent, render, screen } from "@testing-library/react-native";
import React from "react";

let mockDesk = false;
let mockStandalone = false;
jest.mock("@/src/pwa/pwa", () => ({ ...jest.requireActual<object>("@/src/pwa/pwa"), isStandalone: () => mockStandalone }));
const mockReplace = jest.fn();
jest.mock("expo-router", () => ({ useRouter: () => ({ replace: mockReplace, push: jest.fn() }), useIsFocused: () => true,
  useLocalSearchParams: () => ({ resubmit_from: "car-1" }), usePathname: () => "/submit", Link: "Link" }));
jest.mock("@/src/redesign/tokens", () => ({ ...jest.requireActual<object>("@/src/redesign/tokens"), useDesk: () => mockDesk, nativeApp: () => false }));
jest.mock("@/src/utils/features", () => ({ useFeatures: () => ({ feedDays: true, loaded: true }), feedDaysConfirmed: async () => true }));
jest.mock("@/src/context/AuthContext", () => ({ useAuth: () => ({ user: { id: "u1", role: "dealer" } }) }));
jest.mock("@/src/features/groups/DealershipSwitcher", () => ({
  SubmitDealershipPicker: () => null, submitDealershipId: () => "D1", useActingDealership: () => null }));
jest.mock("@/src/features/submit/useTuQuote", () => ({ useTuQuote: () => ({ state: "ok", id: "q1", trade: 100000 }) }));
jest.mock("@/src/redesign/submit/useCatalogue", () => ({ useCatalogue: () => ({ check: async () => null }) }));
jest.mock("@/src/redesign/submit/useScanLink", () => ({ useScanLink: () => {} }));
jest.mock("@/src/redesign/submit/StepVehicle", () => ({ StepVehicle: () => null }));
jest.mock("@/src/redesign/submit/StepService", () => ({ StepService: () => null }));
jest.mock("@/src/redesign/submit/StepCondition", () => ({ StepCondition: () => null }));
jest.mock("@/src/redesign/submit/Frame", () => ({ ...jest.requireActual<object>("@/src/redesign/submit/Frame"), Summary: () => null }));
jest.mock("@/src/redesign/submit/StepPhotos", () => ({ StepPhotos: () => null }));
jest.mock("@/src/redesign/submit/StepRecon", () => ({ StepRecon: () => null }));
jest.mock("@/src/features/submit/useSubmitVehicle", () => ({
  useSubmitVehicle: () => {
    const form: any = { error: null, feedDays: "14", photos: {}, loadedDraftId: null, resubmitFromId: "car-1", extrasFitted: [], extrasOther: "",
      validateStep: () => null, handleSubmit: jest.fn() };
    return new Proxy(form, { get: (o, k: string) => (k in o ? o[k] : /^set/.test(k) ? () => {} : undefined) });
  },
}));
// eslint-disable-next-line import/first
import { SubmitRedesign } from "@/src/redesign/submit/SubmitRedesign";

beforeEach(() => { mockReplace.mockClear(); mockStandalone = false; });

it("refuses an edit on the phone layout and goes back to My Valuations", async () => {
  mockDesk = false;
  await render(<SubmitRedesign />);
  expect(screen.getByText("Vehicle details can only be changed on a computer. Open My Valuations there and select Edit.")).toBeTruthy();
  expect(screen.queryByTestId("submit-phone")).toBeNull();
  expect(screen.queryByTestId("submit")).toBeNull();
  await act(async () => { fireEvent.press(screen.getByTestId("edit-computer-only-back")); });
  expect(mockReplace).toHaveBeenCalledWith("/submissions");
});

it("refuses an edit in the home-screen web app even at desktop width", async () => {
  mockDesk = true;
  mockStandalone = true;
  await render(<SubmitRedesign />);
  expect(screen.getByTestId("submit-edit-computer-only")).toBeTruthy();
  expect(screen.queryByTestId("submit-desktop")).toBeNull();
});

it("still edits on the desktop layout in a browser", async () => {
  mockDesk = true;
  await render(<SubmitRedesign />);
  expect(screen.queryByTestId("submit-edit-computer-only")).toBeNull();
  expect(screen.getByTestId("submit-desktop")).toBeTruthy();
});
