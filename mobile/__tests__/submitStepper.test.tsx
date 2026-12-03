/**
 * Trade-flow redesign, step 7 (Submit stepper 5a / 5b): Continue walks the four steps, Submit stays disabled until
 * the fee is agreed, and a validation message takes the dealer to the step that holds the field. The form sections
 * are stubbed (they have their own tests); the view model is a small fake.
 */
import React, { useState } from "react";
import { describe, expect, jest, test } from "@jest/globals";
import { fireEvent, render, screen } from "@testing-library/react-native";
import { stepForError, summaryRows } from "@/src/features/submit/stepper/submitSteps";
import { TradeSubmit } from "@/src/features/submit/stepper/TradeSubmit";
import { useThemeColors } from "@/src/theme";

import { Text } from "react-native";

// Each stub shows its section name and `part`, so the test can see which step is on screen.
function mockSection(name: string, part?: string) {
  return <Text>{part ? `${name}:${part}` : name}</Text>;
}
jest.mock("@/src/features/submit/sections/SubmitVehicleIdentity", () => ({ SubmitVehicleIdentity: () => mockSection("identity") }));
jest.mock("@/src/features/submit/sections/SubmitVehicleDetails", () => ({ SubmitVehicleDetails: () => mockSection("details") }));
jest.mock("@/src/features/submit/sections/SubmitCondition", () => ({ SubmitCondition: ({ part }: any) => mockSection("condition", part) }));
jest.mock("@/src/features/submit/sections/SubmitReconditioning", () => ({ SubmitReconditioning: ({ part }: any) => mockSection("recon", part) }));

const photos = { front_quarter: "x", front: "x", driver_side: "", passenger_side: "", rear: "", interior: "" };

function Harness({ validate, performSubmit }: { validate: () => string | null; performSubmit: () => void }) {
  const [billingAckChecked, setBillingAckChecked] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const view: any = {
    colors: useThemeColors(), router: { back: jest.fn() }, error, setError, submitting: false, unseen: false,
    billingAckChecked, setBillingAckChecked, validate, performSubmit, handleResetPress: jest.fn(), saveAsDraft: jest.fn(),
    savingDraft: false, tabBarHeight: 0, photos, mileage: "84,000", serviceHistory: "Full", historyRating: 8, reconTotal: 0,
  };
  return <TradeSubmit view={view} />;
}

describe("submit stepper", () => {
  test("Continue walks the steps; Submit waits for the fee checkbox", async () => {
    const performSubmit = jest.fn();
    await render(<Harness validate={() => null} performSubmit={performSubmit} />);
    expect(screen.getByText("Step 1 of 4")).toBeTruthy();
    expect(screen.getByText("condition:vehicle")).toBeTruthy();
    await fireEvent.press(screen.getByTestId("stepper-continue"));
    expect(screen.getByText("condition:service")).toBeTruthy();
    await fireEvent.press(screen.getByTestId("stepper-continue"));
    expect(screen.getByText("recon:damage")).toBeTruthy();
    await fireEvent.press(screen.getByTestId("stepper-continue"));
    expect(screen.getByText("Step 4 of 4")).toBeTruthy();
    await fireEvent.press(screen.getByTestId("stepper-submit"));
    expect(performSubmit).not.toHaveBeenCalled();
    await fireEvent.press(screen.getByTestId("stepper-fee-check"));
    await fireEvent.press(screen.getByTestId("stepper-submit"));
    expect(performSubmit).toHaveBeenCalledTimes(1);
  });

  test("a validation message takes the dealer to its step", async () => {
    const performSubmit = jest.fn();
    await render(<Harness validate={() => "Photo missing: Rear"} performSubmit={performSubmit} />);
    for (let i = 0; i < 3; i++) await fireEvent.press(screen.getByTestId("stepper-continue"));
    await fireEvent.press(screen.getByTestId("stepper-fee-check"));
    await fireEvent.press(screen.getByTestId("stepper-submit"));
    expect(performSubmit).not.toHaveBeenCalled();
    expect(screen.getByText("Step 3 of 4")).toBeTruthy();
    expect(screen.getByTestId("stepper-error")).toBeTruthy();
  });
});

describe("step model", () => {
  test("each validate() message maps to its step", () => {
    expect(stepForError("Please complete all vehicle spec fields.")).toBe(0);
    expect(stepForError("Enter mileage.")).toBe(0);
    expect(stepForError("Please choose the service history.")).toBe(1);
    expect(stepForError("Please rate the mechanical health.")).toBe(2);
    expect(stepForError("Choose the paintwork quality (Excellent, Fair or Poor).")).toBe(2);
    expect(stepForError("Recon line 2: please enter an amount.")).toBe(3);
  });

  test("the summary rail", () => {
    const rows = summaryRows({ mileage: "84,000", serviceHistory: "Full", historyRating: 8, unseen: false, photos, reconTotal: 4500 } as any);
    const by = Object.fromEntries(rows.map((r) => [r.label, r.value.replace(/\s/g, " ")]));
    expect(by).toEqual({ Mileage: "84 000 km", Service: "Full", Overall: "Good", Photos: "2/6", "Recon est.": "R 4 500" });
  });
});
