/** The market estimate over 30 days old (owner, 8 December 2026): still shown, with a note to tap Refresh. It is never
 * re-run on its own, and the dealer's wording never mentions AI. The server marks it (`aged`). */
import { describe, expect, it, jest } from "@jest/globals";
import React from "react";
import { render, screen } from "@testing-library/react-native";

jest.mock("@/src/components/ComparableListingsCard", () => () => null);
jest.mock("@/src/components/WeBuyCarsListingsCard", () => () => null);
jest.mock("@/src/features/admin-shell/ui", () => {
  const React = require("react");
  const { Pressable, Text, View } = require("react-native");
  return {
    useAdminUi: () => ({ c: {} }),
    Card: ({ children, actions }: any) => React.createElement(View, null, actions, children),
    Button: ({ label, onPress, testID }: any) => React.createElement(Pressable, { testID, onPress }, React.createElement(Text, null, label)),
    formatRand: (v: number) => `R ${v}`,
  };
});

import { MarketAnalysisCard } from "@/src/components/vehicle/MarketAnalysisCard";
import { MarketCard } from "@/src/features/admin-dashboard/sections/car/ReportsTab";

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

describe("Admin cockpit: market estimate age", () => {
  // The server decides the age (mark_aged, with age_days): the cockpit never reads the clock while rendering, so every
  // path agrees on an old, missing or unreadable date (#371 review: react-hooks/purity).
  function cockpit(market_analysis: any) {
    const vm = {
      selected: { market_analysis },
      analysing: false, handleAnalyse: jest.fn(), estimatingTyres: false, handleTyreEstimate: jest.fn(),
    } as any;
    return render(<MarketCard screen={vm} />);
  }

  it("says how many days old the server found it", async () => {
    await cockpit({ ...estimate, aged: true, age_days: 38 });
    expect(screen.getByTestId("admin-analysis-aged").props.children).toMatch(/^Made 38 days ago\. Over 30 days/);
  });

  it("an unreadable date: aged by the server, without a day count", async () => {
    await cockpit({ ...estimate, generated_at: "not a date", aged: true, age_days: null });
    expect(screen.getByTestId("admin-analysis-aged").props.children).toMatch(/^Made over 30 days ago\./);
  });

  it("no server mark, no note, however old the date looks", async () => {
    await cockpit({ ...estimate, generated_at: "2020-01-01T00:00:00+00:00" });
    expect(screen.queryByTestId("admin-analysis-aged")).toBeNull();
  });
});
