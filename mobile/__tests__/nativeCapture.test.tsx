import { beforeEach, expect, it, jest } from "@jest/globals";
import { fireEvent, render, screen } from "@testing-library/react-native";
import React from "react";
import { SubmitRedesign } from "@/src/redesign/submit/SubmitRedesign";

// Exercise the real wizard, validation order, draft step and submit boundary. The panel
// editor has its own tests with real controls and photos in extrasPanels.
let mockVehicle: any;
const mockCheck = jest.fn<() => Promise<string | null>>();
jest.mock("expo-router", () => ({ useRouter: () => ({ canGoBack: () => true, back: jest.fn() }) }));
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
    saveAsDraft: jest.fn(async () => true),
    setError: jest.fn(),
    handleSubmit: jest.fn(),
  };
});
const press = (id: string) => fireEvent.press(screen.getByTestId(id));

it("saves the step where capture stopped and restarts with a blank vehicle", async () => {
  await render(<SubmitRedesign />);
  await press("continue");
  await press("continue");
  expect(screen.getByText("Step 3 of 4")).toBeTruthy();
  await press("save-draft");
  expect(mockVehicle.saveAsDraft).toHaveBeenCalledWith(3);
  expect(screen.getByText("Step 1 of 4")).toBeTruthy();
  expect(mockVehicle.handleSubmit).not.toHaveBeenCalled();
});
it("resumes a desktop review draft at the final phone step and checks prior fields before submission", async () => {
  mockVehicle.loadedDraftId = "draft";
  mockVehicle.loadedWizardStep = 5;
  mockVehicle.overallCondition = null;
  const view = await render(<SubmitRedesign />);
  expect(screen.getByText("Step 4 of 4")).toBeTruthy();
  await press("submit");
  expect(mockVehicle.setError).toHaveBeenLastCalledWith("Choose the overall condition.");
  expect(screen.getByText("Step 3 of 4")).toBeTruthy();
  expect(mockCheck).not.toHaveBeenCalled();
  mockVehicle.overallCondition = "Good";
  await view.rerender(<SubmitRedesign />);
  await press("continue");
  await press("submit");
  expect(mockCheck).toHaveBeenCalledTimes(1);
  expect(mockVehicle.handleSubmit).toHaveBeenCalledWith("quote");
});
