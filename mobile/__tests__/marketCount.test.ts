/** #662 (owner's choice): a site with no exact match but close ones says so, never a bare 0. */
import { describe, expect, it } from "@jest/globals";

import { countText, type SiteSummary } from "@/src/redesign/vehicle/useMarket";

const site = (count: number | null, close: number | null): SiteSummary =>
  ({ site: "autotrader", label: "AutoTrader", price: null, count, close, loading: false });

describe("a site's count on a car card", () => {
  it("says exact matches, and close ones when there is no exact one", () => {
    expect(countText(site(3, 2))).toBe("3 exact matches");
    expect(countText(site(1, 0))).toBe("1 exact match");
    expect(countText(site(0, 16))).toBe("0 exact · 16 close");
    expect(countText(site(0, 0))).toBe("0 exact matches");
    expect(countText(site(0, null))).toBe("0 exact matches");
  });
});
