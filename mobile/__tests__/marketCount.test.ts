/** #662 (owner's choice): a site with no exact match but close ones says so, never a bare 0. */
import { describe, expect, it } from "@jest/globals";

import { countText, SITES, type SiteSummary } from "@/src/redesign/vehicle/useMarket";

const site = (count: number | null, close: number | null, similar: number | null = null,
  other: SiteSummary["other"] = null, year: number | null = null): SiteSummary =>
  ({ site: "autotrader", label: "AutoTrader", price: null, count, close, similar, other, year, loading: false });

it("orders the marketplace cards consistently on phones and desktop", () => {
  expect(SITES.map(x => x.label)).toEqual(["AutoTrader", "WeBuyCars", "Cars.co.za"]);
});

describe("a site's count on a car card", () => {
  it("says exact matches, and close ones when there is no exact one", () => {
    expect(countText(site(3, 2))).toBe("3 exact matches");
    expect(countText(site(1, 0))).toBe("1 exact match");
    expect(countText(site(0, 16))).toBe("0 exact · 16 close");
    expect(countText(site(0, 0))).toBe("0 exact matches");
    expect(countText(site(0, null))).toBe("0 exact matches");
    // similar trims (#712): never a bare 0 while adverts to compare with exist
    expect(countText(site(0, 0, 40))).toBe("0 exact · 40 similar");
    expect(countText(site(0, 16, 40))).toBe("0 exact · 16 close · 40 similar");
    expect(countText(site(0, 16, 0))).toBe("0 exact · 16 close");
    expect(countText(site(2, 0, 40))).toBe("2 exact matches · 40 similar"); // similar is said beside exact too
    expect(countText(site(1, 5, 3))).toBe("1 exact match · 3 similar");   // close shows only when none is exact (#662)
    // exact ones from other years when this car's own year has none (#718: WeBuyCars, BMW X1 2025, 2022-2024)
    const y = { n: 8, from: 2022, to: 2024 };
    expect(countText(site(0, 0, 2, y, 2025))).toBe("0 exact for 2025 · 2 similar · 8 exact in 2022–2024");
    expect(countText(site(0, 0, 0, y, 2025))).toBe("0 exact for 2025 · 8 exact in 2022–2024");
    expect(countText(site(0, 3, 0, { n: 1, from: 2023, to: 2023 }, 2025))).toBe("0 exact for 2025 · 3 close · 1 exact in 2023");
    expect(countText(site(5, 0, 0, y, 2025))).toBe("5 exact matches");        // own year has a figure: other years not added
    expect(countText(site(0, 0, 0, null, 2025))).toBe("0 exact matches");
  });
});
