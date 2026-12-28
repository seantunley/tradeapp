import { beforeEach, expect, it, jest } from "@jest/globals";
import { act, fireEvent, render, screen } from "@testing-library/react-native";
import { BackHandler, Platform } from "react-native";
import React from "react";
import { SubmitRedesign } from "@/src/redesign/submit/SubmitRedesign";

// Exercise the real wizard, validation order, draft step and submit boundary. The panel
// editor has its own tests with real controls and photos in extrasPanels.
let mockVehicle: any;
const mockCheck = jest.fn<() => Promise<string | null>>();
const mockBack = jest.fn();
jest.mock("expo-router", () => ({ useIsFocused: () => true, useRouter: () => ({ canGoBack: () => true, back: mockBack }), useLocalSearchParams: () => ({}) }));
jest.mock("@/src/context/AuthContext", () => ({ useAuth: () => ({ user: { role: "dealer" } }) }));
jest.mock("@/src/features/groups/DealershipSwitcher", () => ({
  useActingDealership: () => null,
  SubmitDealershipPicker: () => null,
  submitDealershipId: () => null,
}));
jest.mock("@/src/features/submit/useSubmitVehicle", () => ({ useSubmitVehicle: () => mockVehicle }));
jest.mock("@/src/features/submit/useTuQuote", () => ({
  useTuQuote: () => ({ id: "quote", state: "ok", trade: 215000 }),
}));
jest.mock("@/src/redesign/submit/useCatalogue", () => ({ useCatalogue: () => ({ check: mockCheck }) }));
jest.mock("@/src/redesign/submit/useScanLink", () => ({ useScanLink: () => {} }));
jest.mock("@/src/redesign/submit/StepVehicle", () => ({ StepVehicle: () => null }));
jest.mock("@/src/redesign/submit/StepService", () => ({ StepService: () => null }));
jest.mock("@/src/redesign/submit/StepCondition", () => ({ StepCondition: () => null }));
jest.mock("@/src/redesign/submit/StepPhotos", () => ({ StepPhotos: () => null }));
jest.mock("@/src/redesign/submit/StepRecon", () => ({ StepRecon: () => null }));

beforeEach(() => {
  mockCheck.mockReset().mockResolvedValue(null);
  mockVehicle = {
    loadedDraftId: null,
    loadedWizardStep: null,
    bodyType: "SUV",
    photos: {},
    overallCondition: "Good",
    validateStep: jest.fn(() => null),
    saveAsDraft: jest.fn(async () => true), askLocation: jest.fn(),
    setError: jest.fn(),
    handleSubmit: jest.fn(),
  };
});
const press = (id: string) => fireEvent.press(screen.getByTestId(id));

it.each(["ios", "android", "web"] as (typeof Platform.OS)[])("saves the current step and starts a blank vehicle on %s", async device => {
  const os = Platform.OS;
  try {
    Platform.OS = device;
    await render(<SubmitRedesign />);
    await press("continue");
    await press("continue");
    expect(screen.getByText("Step 3 of 5")).toBeTruthy();
    await press("save-draft");
    expect(mockVehicle.saveAsDraft).toHaveBeenCalledWith(3);
    expect(screen.getByText("Step 1 of 5")).toBeTruthy();
    expect(mockVehicle.handleSubmit).not.toHaveBeenCalled();
  } finally {
    Platform.OS = os;
  }
});
it("uses Android Back for each previous step before leaving the wizard", async () => {
  const os = Platform.OS;
  const listener = jest.spyOn(BackHandler, "addEventListener");
  try {
    Platform.OS = "android";
    mockVehicle.loadedDraftId = "X";
    mockVehicle.loadedWizardStep = 5;
    const view = await render(<SubmitRedesign />);
    const back = () => act(async () => {
      const handler = listener.mock.calls.at(-1)![1];
      expect(handler({ type: "hardwareBackPress", timeStamp: Date.now() })).toBe(true);
    });
    for (const step of [4, 3, 2, 1]) {
      await back();
      expect(screen.getByText(`Step ${step} of 5`)).toBeTruthy();
    }
    expect(mockBack).not.toHaveBeenCalled();
    await back();
    expect(mockBack).toHaveBeenCalledTimes(1);
    await view.unmount();
  } finally {
    listener.mockRestore();
    Platform.OS = os;
  }
});
it("shows the phone recap and returns from edits without submitting or repeating unrelated steps", async () => {
  Object.assign(mockVehicle, { loadedDraftId: "draft", loadedWizardStep: 5, manualLicenseNumber: "TEST123",
    mileage: "123", vin: "WVWZZZ6RZEY000125", photos: { front: "test" }, markedPanels: [{ panel: "bonnet" }], reconTotal: 2350 });
  const view = await render(<SubmitRedesign />);
  expect(screen.getByText("TEST123 · 123 km")).toBeTruthy();
  expect(screen.getByText("VIN WVWZZZ6RZEY000125")).toBeTruthy();
  expect(screen.getByText("1 of 6 photos")).toBeTruthy();
  expect(screen.getByText("1 part marked · R 2 350")).toBeTruthy();
  await press("review-edit-2");
  expect(screen.getByText("Step 2 of 5")).toBeTruthy();
  await press("continue");
  expect(screen.getByText("Step 5 of 5")).toBeTruthy();
  expect(mockVehicle.handleSubmit).not.toHaveBeenCalled();
  mockVehicle.unseen = true;
  await view.rerender(<SubmitRedesign />);
  expect(screen.queryByTestId("review-edit-3")).toBeNull();
  expect(screen.queryByTestId("review-edit-4")).toBeNull();
  expect(screen.getByText("1 of 6 photos")).toBeTruthy();
});
it("resumes a desktop review draft at the final phone step and checks prior fields before submission", async () => {
  mockVehicle.loadedDraftId = "draft";
  mockVehicle.loadedWizardStep = 6;
  mockVehicle.overallCondition = null;
  const view = await render(<SubmitRedesign />);
  expect(screen.getByText("Step 5 of 5")).toBeTruthy();
  await press("submit");
  expect(mockVehicle.setError).toHaveBeenLastCalledWith("Choose the overall condition.");
  expect(screen.getByText("Step 5 of 5")).toBeTruthy();
  expect(mockCheck).not.toHaveBeenCalled();
  mockVehicle.overallCondition = "Good";
  await view.rerender(<SubmitRedesign />);
  await press("submit");
  expect(mockCheck).toHaveBeenCalledTimes(1);
  expect(mockVehicle.handleSubmit).toHaveBeenCalledWith("quote", "ok"); // how the VIN check ended: nothing to warn about
});
