/** The car's Market tab (owner, 5 December 2026): the TransUnion value is named in full, and every block fills its
 * row so the cards line up whatever each holds. */
import { describe, expect, it, jest } from "@jest/globals";
import React from "react";
import { render, screen } from "@testing-library/react-native";
import { StyleSheet } from "react-native";

import { MarketTab } from "@/src/redesign/vehicle/Tabs";

const sites = [{ site: "autotrader", label: "AutoTrader", price: 319000, count: 75, loading: false }] as any;

describe("Market tab", () => {
  it("says TransUnion trade in full, never TU", async () => {
    await render(<MarketTab trade={271000} sites={sites} onOpen={jest.fn()} columns={2} />);
    expect(screen.getByText("TransUnion trade")).toBeTruthy();
    expect(screen.queryByText(/^TU /i)).toBeNull();
  });

  it("every block stretches to its row, so they line up", async () => {
    await render(<MarketTab trade={271000} sites={sites} onOpen={jest.fn()} columns={2} />);
    let tuCard: any = screen.getByTestId("market-tu-trade");
    while (tuCard && !StyleSheet.flatten(tuCard.props?.style)?.borderWidth) tuCard = tuCard.parent; // up to the card
    expect(StyleSheet.flatten(tuCard?.props.style)?.flexGrow).toBe(1);
    expect(StyleSheet.flatten(screen.getByTestId("market-autotrader").props.style)?.flexGrow).toBe(1);
  });
});
