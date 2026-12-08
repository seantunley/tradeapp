/** The market estimate over 30 days old (owner, 8 December 2026): still shown, with a note to tap Refresh. It is never
 * re-run on its own, and the dealer's wording never mentions AI. The server marks it (`aged`). */
import { describe, expect, it, jest } from "@jest/globals";
import React from "react";
import { render, screen } from "@testing-library/react-native";

import { MarketAnalysisCard } from "@/src/components/vehicle/MarketAnalysisCard";

const estimate = {
  generated_at: "2026-11-01T10:00:00+00:00",
  analysis: { estimated_market_range_zar: { low: 430000, typical: 487000, high: 560000 }, confidence: "medium" },
} as any;

function card(analysis: any, onAnalyse = jest.fn()) {
  return render(
    <MarketAnalysisCard analysis={analysis} open onToggle={jest.fn()} analysing={false} onAnalyse={onAnalyse}
      colors={{ primary: "#000" }} styles={{}} />,
  );
}

describe("Market estimate age", () => {
  it("an estimate over 30 days old keeps its figures and says to tap Refresh, without AI wording", async () => {
    const onAnalyse = jest.fn();
    await card({ ...estimate, aged: true }, onAnalyse);
    const note = screen.getByTestId("market-analysis-aged");
    expect(note.props.children).toBe("This estimate is over 30 days old: tap Refresh for a current one.");
    expect(note.props.children).not.toMatch(/\bAI\b|model|GPT/);
    expect(screen.getByText(/^R 487.000$/)).toBeTruthy(); // the figures are still shown (any thousands separator)
    expect(onAnalyse).not.toHaveBeenCalled(); // nothing runs on its own
  });

  it("a recent estimate has no note", async () => {
    await card(estimate);
    expect(screen.queryByTestId("market-analysis-aged")).toBeNull();
  });
});
