/** Conditional follow-ups belong to their own parent question on every viewport. */
import { describe, expect, it, jest } from "@jest/globals";
import React from "react";
import { fireEvent, render, screen, within } from "@testing-library/react-native";
import { StepCondition } from "@/src/redesign/submit/StepCondition";

jest.mock("@/src/redesign/submit/PanelMap", () => ({ PanelMap: () => null }));
jest.mock("@/src/redesign/submit/GuidedInspection", () => ({ GuidedInspection: () => null }));
const mockConfirm = jest.fn<() => Promise<boolean>>();
jest.mock("@/src/components/feedback/dialog", () => ({ useDialog: () => ({ confirm: mockConfirm }) }));

function Inspection({ resumed }: { resumed?: boolean }) {
  const [overallCondition, setOverallCondition] = React.useState(resumed ? "Very good" : null);
  const [mechanicalRating, setMechanicalRating] = React.useState(resumed ? 3 : null);
  const [cosmeticRating, setCosmeticRating] = React.useState(resumed ? 9 : null);
  const [historyRating, setHistoryRating] = React.useState<number | null>(null);
  const [interiorRating, setInteriorRating] = React.useState<number | null>(null);
  const vm = { photos: {}, formEpoch: { current: 0 }, overallCondition, setOverallCondition,
    mechanicalRating, setMechanicalRating, cosmeticRating, setCosmeticRating,
    historyRating, setHistoryRating, interiorRating, setInteriorRating } as any;
  return <StepCondition vm={vm} cols={1} />;
}
const press = (id: string) => fireEvent.press(screen.getByTestId(id));
const checked = (id: string) => expect(screen.getByTestId(id).props.accessibilityState.checked).toBe(true);
it("only updates suggestions, preserving deliberate taps even when the score equals its preset", async () => {
  await render(<Inspection />);
  await press("overall-Very good");
  await press("rate-mechanical-Poor");
  await press("rate-cosmetic-Good");
  await press("overall-Excellent");
  checked("rate-mechanical-Poor");
  checked("rate-cosmetic-Good");
  expect(screen.getByTestId("rate-mechanical-Poor").props["aria-checked"]).toBe(true);
  expect(screen.getByTestId("rate-mechanical-Good").props["aria-checked"]).toBe(false);
  checked("rate-interior-Excellent");
  checked("rate-history-Excellent");
});
it("protects resumed scores until the dealer confirms a reset", async () => {
  await render(<Inspection resumed />);
  await press("overall-Excellent");
  checked("rate-mechanical-Poor");
  checked("rate-cosmetic-Good");
  mockConfirm.mockResolvedValueOnce(false).mockResolvedValueOnce(true);
  await press("reset-ratings");
  checked("rate-mechanical-Poor");
  await press("reset-ratings");
  checked("rate-mechanical-Excellent");
  checked("rate-cosmetic-Excellent");
});

describe("Condition question grouping", () => {
  for (const cols of [1, 2, 3]) {
    it.each([[false, false], [true, false], [false, true], [true, true]])(
      `keeps independent follow-ups with their parent at ${cols} columns (%s, %s)`,
      async (paintEvidence, accidentDamage) => {
        const vm = { unseen: false, photos: {}, formEpoch: { current: 0 },
          cosmeticRating: null, interiorRating: null, mechanicalRating: null, historyRating: null,
          paintEvidence, accidentDamage, paintQuality: null, accidentTypes: [] } as any;
        const view = await render(<StepCondition vm={vm} cols={cols} />);
        const paint = within(screen.getByTestId("paint-question-group"));
        const accident = within(screen.getByTestId("accident-question-group"));
        expect(paint.getByText("Evidence of paint work")).toBeTruthy();
        expect(accident.getByText("Previous accident damage")).toBeTruthy();
        expect(Boolean(paint.queryByText("Paint repair quality"))).toBe(paintEvidence);
        expect(Boolean(accident.queryByText("Type of damage"))).toBe(accidentDamage);
        expect(accident.queryByText("Paint repair quality")).toBeNull();
        expect(paint.queryByText("Type of damage")).toBeNull();
        const tree = JSON.stringify(view.toJSON());
        if (paintEvidence) {
          expect(tree.indexOf("Paint repair quality")).toBeGreaterThan(tree.indexOf("Evidence of paint work"));
          expect(tree.indexOf("Paint repair quality")).toBeLessThan(tree.indexOf("Previous accident damage"));
        }
        if (accidentDamage) expect(tree.indexOf("Type of damage")).toBeGreaterThan(tree.indexOf("Previous accident damage"));
      },
    );
  }
});
