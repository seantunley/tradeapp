/** The car's Market tab (owner, 5 December 2026; Car Feed #479): the TransUnion values are named in full, and each
 * listings site is its own logo button that opens that site's listings. */
import { describe, expect, it, jest } from "@jest/globals";
import React from "react";
import { fireEvent, render, screen } from "@testing-library/react-native";

import { MarketTab } from "@/src/redesign/vehicle/Tabs";

const sites = [
  { site: "autotrader", label: "AutoTrader", price: 319000, count: 75, loading: false },
  { site: "carscoza", label: "Cars.co.za", price: null, count: null, loading: false },
] as any;

describe("Market tab", () => {
  it("says TransUnion trade and retail in full, never TU", async () => {
    await render(<MarketTab trade={271000} retail={301000} sites={sites} onOpen={jest.fn()} />);
    expect(screen.getByText("TransUnion trade")).toBeTruthy();
    expect(screen.getByText("TransUnion retail")).toBeTruthy();
    expect(screen.getByTestId("market-tu-trade").props.children).toBe("R 271 000");
    expect(screen.queryByText(/^TU /i)).toBeNull();
  });

  it("a named button per site opens that site's listings", async () => {
    const onOpen = jest.fn();
    await render(<MarketTab trade={271000} sites={sites} onOpen={onOpen} />);
    expect(screen.getByText("75 exact matches")).toBeTruthy();
    expect(screen.getByText("Median R 319 000")).toBeTruthy();
    expect(screen.getByText("Open the search")).toBeTruthy();
    fireEvent.press(screen.getByLabelText("Cars.co.za listings"));
    expect((onOpen.mock.calls[0][0] as any).site).toBe("carscoza");
  });
});
