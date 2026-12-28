/** Submit's progress bar ticks Recon only once the dealer has opened it and left it (#1545). */
import { beforeEach, expect, it, jest } from "@jest/globals";
import { act, fireEvent, render, screen } from "@testing-library/react-native";
import React from "react";

let mockForm: Record<string, unknown> = {};
let mockQuote: { lines: unknown[]; busy: boolean } = { lines: [], busy: false };
jest.mock("@/src/redesign/recon/preference", () => ({ useReconPreference: () => ({ enabled: true, dealershipId: "D1" }) }));
jest.mock("@/src/features/submit/useReconSuggestions", () => ({ ...jest.requireActual<object>("@/src/features/submit/useReconSuggestions"),
  useReconSuggestions: () => mockQuote }));
jest.mock("@/src/redesign/tokens", () => ({ ...jest.requireActual<object>("@/src/redesign/tokens"), useDesk: () => true, nativeApp: () => false }));
jest.mock("expo-router", () => ({ useRouter: () => ({}), useIsFocused: () => true, useLocalSearchParams: () => ({}), usePathname: () => "/submit", Link: "Link" }));
jest.mock("@/src/utils/features", () => ({ useFeatures: () => ({ feedDays: false, loaded: true }), feedDaysConfirmed: async () => true }));
jest.mock("@/src/context/AuthContext", () => ({ useAuth: () => ({ user: { id: "u1", role: "dealer" } }) }));
jest.mock("@/src/features/groups/DealershipSwitcher", () => ({ SubmitDealershipPicker: () => null, submitDealershipId: () => "D1", useActingDealership: () => null }));
jest.mock("@/src/features/submit/useTuQuote", () => ({ useTuQuote: () => ({ state: "ok", id: "q1", trade: 100000 }) }));
jest.mock("@/src/redesign/submit/useCatalogue", () => ({ useCatalogue: () => ({ check: async () => null }) }));
jest.mock("@/src/redesign/submit/useScanLink", () => ({ useScanLink: () => {} }));
jest.mock("@/src/redesign/submit/vinCheck", () => ({ checkVin: async () => "ok" }));
jest.mock("@/src/redesign/submit/CarCard", () => ({ CarCard: () => null }));
jest.mock("@/src/redesign/submit/StepVehicle", () => ({ StepVehicle: () => null }));
jest.mock("@/src/redesign/submit/StepPhotos", () => ({ StepPhotos: () => null }));
jest.mock("@/src/redesign/submit/StepRecon", () => ({ StepRecon: () => null }));
jest.mock("@/src/redesign/submit/StepService", () => ({ StepService: () => null }));
jest.mock("@/src/redesign/submit/StepCondition", () => ({ StepCondition: () => null }));
jest.mock("@/src/features/submit/useSubmitVehicle", () => ({
  useSubmitVehicle: () => {
    const form: any = { feedDays: "14", unseen: false, photos: {}, loadedDraftId: null, vin: "TBC", extrasFitted: [], extrasOther: "",
      reconItems: [], markedPanels: [], saveAsDraft: async () => true, validateStep: () => null, ...mockForm };
    return new Proxy(form, { get: (o, k: string) => (k in o ? o[k] : /^(set|ask)/.test(k) ? () => {} : undefined) });
  },
}));
// eslint-disable-next-line import/first
import { SubmitRedesign } from "@/src/redesign/submit/SubmitRedesign";

const press = async (id: string) => { await act(async () => { fireEvent.press(screen.getByTestId(id)); }); };
const ticked = () => /, complete$/.test(screen.getByTestId("step-3").props.accessibilityLabel);

beforeEach(() => { mockForm = {}; mockQuote = { lines: [], busy: false }; });

it("says on the later steps that repair prices are ready, and opens Recon (#1568)", async () => {
  const line = { panel: "bonnet", low: 1800, amount: 2000, high: 2200 };
  mockForm = { markedPanels: [{ panel: "bonnet", state: "Scratches" }, { panel: "roof", state: "Dents" }] };
  mockQuote = { lines: [line, { ...line, panel: "roof", amount: null }], busy: true };
  const view = await render(<SubmitRedesign />);
  await press("step-4");
  expect(screen.queryByTestId("recon-ready")).toBeNull(); // still checking the market
  mockQuote = { ...mockQuote, busy: false };
  await view.rerender(<SubmitRedesign />);
  screen.getByText("1 suggested repair price to review");
  screen.getByText(/^R 2.000 in total\./);
  await press("recon-ready-open");
  expect(screen.queryByTestId("recon-ready")).toBeNull(); // Recon shows the prices themselves
});

it("leaves Recon open when the dealer jumps over it to Review & submit", async () => {
  await render(<SubmitRedesign />);
  await press("step-6");
  expect(ticked()).toBe(false);
  await press("step-1");
  expect(ticked()).toBe(false);
});

it("ticks it once it was opened and left, and starts again for another car", async () => {
  await render(<SubmitRedesign />);
  await press("step-3");
  expect(ticked()).toBe(false);
  await press("continue");
  expect(ticked()).toBe(true);
  await press("step-1");
  expect(ticked()).toBe(true);
  await press("step-3");
  await press("save-draft"); // saved while on Recon: the form is cleared for the next car
  expect(screen.getByTestId("step-1").props["aria-current"] ?? "step").toBe("step");
  expect(ticked()).toBe(false);
});

it("resumes a draft on a later step without a visit it can't know of, and knows one by its marks", async () => {
  mockForm = { loadedDraftId: "d1", loadedWizardStep: 6 };
  const view = await render(<SubmitRedesign />);
  expect(ticked()).toBe(false);
  mockForm = { loadedDraftId: "d1", loadedWizardStep: 6, markedPanels: [{ panel: "bonnet", state: "Dents", recon_zar: 2350 }] };
  await view.rerender(<SubmitRedesign />);
  expect(ticked()).toBe(true);
});
