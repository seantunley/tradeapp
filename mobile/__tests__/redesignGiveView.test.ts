/** Car Feed Give cover (#478): the cover gauge's figures, the tag under each car, the live-feed flag and the feed count. */
import { describe, expect, it } from "@jest/globals";

import { coverGauge, feedCount, rowTag, takesCovers } from "@/src/redesign/give/view";

describe("cover gauge", () => {
  it("draws nothing without a TransUnion trade value", () => {
    expect(coverGauge(null, 300000, 250000)).toBeNull();
    expect(coverGauge(0, 300000, null)).toBeNull();
  });
  it("bands 5% either side of the trade value, the same band as the cover hint", () => {
    const g = coverGauge(268000, 312000, null)!;
    expect([g.lo, g.hi]).toEqual([254600, 281400]); // exact: rounding put amounts just outside it in the green
    expect(g.min).toBe(228000);
    expect(g.max).toBe(328000);
  });
  it("widens to take a typed cover outside the scale", () => {
    expect(coverGauge(268000, 312000, 150000)!.min).toBe(150000);
    expect(coverGauge(268000, 312000, 400000)!.max).toBe(400000);
    expect(coverGauge(268000, null, null)!.max).toBeGreaterThan(281000); // no retail: still room above the band
  });
});

describe("list tags", () => {
  const car = { id: "a" };
  it("a declined cover asks for another price; a standing cover is yours; a declined car says so", () => {
    expect(rowTag({ ...car, my_cover: { price_zar: 280000, status: "declined" } }, "waiting")).toEqual({ label: "Declined R 280 000 · give another price", tone: "white" });
    // Out of the live feed (#454): no other price can be given, so the tag doesn't offer one.
    expect(rowTag({ ...car, can_place_cover: false, my_cover: { price_zar: 280000, status: "declined" } }, "given")?.label).toBe("Declined R 280 000");
    expect(rowTag({ ...car, my_cover: { price_zar: 280000, status: "active" } }, "given")).toEqual({ label: "Your cover R 280 000", tone: "green" });
    expect(rowTag(car, "declined")).toEqual({ label: "Declined by you", tone: "dim" });
    expect(rowTag(car, "waiting")).toBeNull();
  });
});

describe("live feed and count", () => {
  it("follows the server's can_place_cover, yes when it sends none", () => {
    expect(takesCovers({ can_place_cover: false })).toBe(false);
    expect(takesCovers({ can_place_cover: true })).toBe(true);
    expect(takesCovers({})).toBe(true);
  });
  it("counts the car on screen", () => {
    expect(feedCount(0, 4)).toBe("1 of 4 waiting");
    expect(feedCount(9, 4)).toBe("4 of 4 waiting");
    expect(feedCount(0, 0)).toBe("");
  });
});
