/** Conditional follow-ups belong to their own parent question on every viewport. */
import { describe, expect, it, jest } from "@jest/globals";
import React from "react";
import { render, screen, within } from "@testing-library/react-native";
import { StepCondition } from "@/src/redesign/submit/StepCondition";

jest.mock("@/src/redesign/submit/PanelMap", () => ({ PanelMap: () => null }));
jest.mock("@/src/redesign/submit/GuidedInspection", () => ({ GuidedInspection: () => null }));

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
