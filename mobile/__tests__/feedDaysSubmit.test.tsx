/** #1063 review: Submit asks the server again before it sends a number other than 14, so a dealer is never promised days
 *  the server won't keep. */
import { beforeEach, expect, it, jest } from "@jest/globals";
import { act, fireEvent, render, screen } from "@testing-library/react-native";
import React from "react";

let mockConfirmed = true;
const mockAsked = jest.fn();
const mockSend = jest.fn();
let mockResume: Record<string, unknown> | null = null;
let mockDays = "21";
jest.mock("expo-router", () => ({ useRouter: () => ({}), useIsFocused: () => true, useLocalSearchParams: () => ({}), usePathname: () => "/submit", Link: "Link" }));
jest.mock("@/src/utils/features", () => ({
  useFeatures: () => ({ feedDays: true, loaded: true }),
  feedDaysConfirmed: async () => { mockAsked(); return mockConfirmed; },
}));
jest.mock("@/src/context/AuthContext", () => ({ useAuth: () => ({ user: { id: "u1", role: "dealer" } }) }));
jest.mock("@/src/features/groups/DealershipSwitcher", () => ({
  SubmitDealershipPicker: () => null, submitDealershipId: () => "D1", useActingDealership: () => null }));
jest.mock("@/src/features/submit/useTuQuote", () => ({ useTuQuote: () => ({ state: "ok", id: "q1", trade: 100000 }) }));
jest.mock("@/src/redesign/submit/useCatalogue", () => ({ useCatalogue: () => ({ check: async () => null }) }));
jest.mock("@/src/redesign/submit/useScanLink", () => ({ useScanLink: () => {} }));
jest.mock("@/src/redesign/submit/StepVehicle", () => ({ StepVehicle: () => null }));
jest.mock("@/src/redesign/submit/StepService", () => ({ StepService: () => null }));
jest.mock("@/src/redesign/submit/StepCondition", () => ({ StepCondition: () => null }));
jest.mock("@/src/redesign/submit/StepPhotos", () => ({ StepPhotos: () => null }));
jest.mock("@/src/redesign/submit/StepRecon", () => ({ StepRecon: () => null }));
jest.mock("@/src/features/submit/useSubmitVehicle", () => ({
  useSubmitVehicle: () => {
    const { useState } = jest.requireActual<typeof import("react")>("react");
    const [error, setError] = useState<string | null>(null);
    const form: any = { error, setError, feedDays: mockDays, unseen: true, bodyType: "SUV", photos: {}, loadedDraftId: null,
      validateStep: () => null, handleSubmit: mockSend, ...mockResume };
    return new Proxy(form, { get: (o, k: string) => (k in o ? o[k] : /^(set|ask|draftLocation)/.test(k) ? () => {} : undefined) });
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
beforeEach(() => { mockConfirmed = true; mockDays = "21"; mockAsked.mockClear(); mockSend.mockClear(); });

it("restores a later wizard step without saving until the next deliberate step change", async () => {
  jest.useFakeTimers();
  try {
    const save = jest.fn(async () => {});
    const view = await render(<SubmitRedesign />);
    mockResume = {
      loadedDraftId: "resume", loadedWizardStep: 2,
      writer: { opened: true, live: () => true, leaves: () => false, snapshot: () => ({ updated_at: "2026-12-20T09:00:00Z" }), save },
      collectDraftPayload: () => ({ mileage: "22000" }),
    };
    await view.rerender(<SubmitRedesign />);
    await act(async () => { await jest.advanceTimersByTimeAsync(3000); });
    expect(save).not.toHaveBeenCalled();
    await press("continue");
    await act(async () => { await jest.advanceTimersByTimeAsync(1); });
    expect(save).toHaveBeenCalledWith({ mileage: "22000", wizard_step: 3 }, undefined);
  } finally {
    mockResume = null;
    jest.useRealTimers();
  }
});

it("sends another number once the server confirms it keeps it", async () => {
  await submit();
  expect(mockAsked).toHaveBeenCalledTimes(1);
  expect(mockSend).toHaveBeenCalledWith("q1", "ok"); // how the VIN check ended
});

it("sends nothing and says so when the server doesn't confirm it", async () => {
  mockConfirmed = false;
  await submit();
  expect(mockSend).not.toHaveBeenCalled();
  expect(screen.getByTestId("submit-error").props.children)
    .toBe("We couldn't confirm the days open for covers. Check them below and submit again.");
});

it("asks nothing for the usual 14", async () => {
  mockConfirmed = false;
  mockDays = "14";
  await submit();
  expect(mockAsked).not.toHaveBeenCalled();
  expect(mockSend).toHaveBeenCalledTimes(1);
});
