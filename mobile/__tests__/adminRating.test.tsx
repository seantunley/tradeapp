/**
 * Cockpit > Dealer rating (Beta), #584: the admin-only shadow scores, lowest first, with the formula shown. Backend mocked.
 */
import { describe, expect, jest, test } from "@jest/globals";
import { fireEvent, render, screen, within } from "@testing-library/react-native";

jest.mock("@/src/api", () => ({
  apiFetch: jest.fn(async (path: string) => {
    if (path !== "/api/admin/dealer-rating") throw new Error(`unexpected ${path}`);
    return {
      since: "2025-12-08T00:00:00+00:00", until: "2026-12-08T00:00:00+00:00", due_by: "2026-11-24T00:00:00+00:00",
      covers_observed_from: "2026-12-01T00:00:00+00:00", truncated: false, new_under: 5,
      components: [
        { key: "covers_held", weight: 0.5, measures: "As the covering agent: share of cover moves that were not reductions" },
        { key: "outcomes_recorded", weight: 0.5, measures: "As the car's owner: share of cars past their 14 days with an outcome recorded" },
      ],
      tiers: [{ tier: "A", from: 85 }, { tier: "B", from: 70 }, { tier: "C", from: 55 }],
      dealerships: [
        { dealership_id: "DA", name: "A Motors", shadow_score: 83, tier: "B", weakest: "covers_held",
          components: { covers_held: 0.833, outcomes_recorded: null },
          counts: { covers: 6, covers_reduced: 1, cars_due: 0, outcomes_recorded: 0 } },
        { dealership_id: "DB", name: "B Motors", shadow_score: 40, tier: "under_review", weakest: "outcomes_recorded",
          components: { covers_held: null, outcomes_recorded: 0.4 },
          counts: { covers: 0, covers_reduced: 0, cars_due: 5, outcomes_recorded: 2 } },
      ],
    };
  }),
}));

describe("cockpit Dealer rating (Beta)", () => {
  test("lists each dealership's score, tier and components, lowest score first", async () => {
    const Screen = require("@/src/features/admin-rating/AdminRatingScreen").default;
    await render(<Screen />);
    await screen.findByTestId("rating-row-DA");
    const order = screen.getAllByTestId(/^rating-score-/).map((n) => n.props.testID);
    expect(order).toEqual(["rating-score-DB", "rating-score-DA"]);
    expect(within(screen.getByTestId("rating-row-DB")).getByText("Under review")).toBeTruthy();
    expect(screen.getByText("1 of 6 covers ended lower")).toBeTruthy();
    expect(screen.getByText(/Cover data from .*7 of 365 days/)).toBeTruthy();
    expect(screen.getByText("2 of 5 cars")).toBeTruthy();
    expect(screen.getByText("Beta")).toBeTruthy();
    await fireEvent.press(screen.getByText("Scoring guide"));
    expect(screen.getByText("Covers held (proxy) · 50%")).toBeTruthy();
    expect(screen.getByText(/As the covering agent/)).toBeTruthy();
    await fireEvent.press(screen.getByLabelText("Tier B, 1"));
    expect(screen.queryByTestId("rating-row-DB")).toBeNull();
    expect(screen.getByTestId("rating-row-DA")).toBeTruthy();
    await fireEvent.press(screen.getByLabelText("All dealers, 2"));
    expect(screen.getByTestId("rating-row-DB")).toBeTruthy();
  });
});
