/** Car Feed My car (#479): the cover range and status, the gauge's figures, the contact links and the sticky bar. */
import { describe, expect, it } from "@jest/globals";

import { coverRange, coverStatus, gaugeFigures, showBar, telHref, waHref } from "@/src/redesign/vehicle/view";


describe("covers", () => {
  it("ranges over the open covers only", () => {
    const covers = [
      { id: "a", price_zar: 338000 },
      { id: "b", price_zar: 322000, status: "active" },
      { id: "c", price_zar: 400000, status: "declined" },
    ];
    expect(coverRange(covers)).toBe("R 322 000–R 338 000");
    expect(coverRange([covers[0]])).toBe("R 338 000");
    expect(coverRange([covers[2]])).toBeNull();
  });

  it("an open deal says Active or Declined; a closed one says what became of each cover (#462)", () => {
    const open = { done: null };
    expect(coverStatus({ id: "a", price_zar: 1, status: "declined" }, open)).toMatchObject({ text: "Declined", result: false });
    expect(coverStatus({ id: "a", price_zar: 1 }, open)).toMatchObject({ text: "Active", tone: "white", result: false });
    const sold = { done: true, sold: true, sale_price_zar: 335000, buyer: { kind: "cover", cover_id: "a" } };
    expect(coverStatus({ id: "a", price_zar: 338000, status: "accepted" }, sold)).toMatchObject({ text: "Bought for R 335 000", tone: "green", bought: true, result: true });
    expect(coverStatus({ id: "b", price_zar: 322000, status: "closed" }, sold)).toMatchObject({ bought: false, result: true, tone: "sand" });
  });
});

describe("gauge", () => {
  it("draws nothing without a TransUnion trade value", () => {
    expect(gaugeFigures(null, 350000, [300000])).toBeNull();
    expect(gaugeFigures(0, 350000, [300000])).toBeNull();
  });
  it("bands 5% either side of the trade value, with room for every cover and the retail value", () => {
    const g = gaugeFigures(312000, 359000, [338000, 331500, 322000])!;
    expect([g.lo, g.hi]).toEqual([296000, 328000]);
    expect(g.min).toBeLessThanOrEqual(296000);
    expect(g.max).toBeGreaterThanOrEqual(359000);
    expect(gaugeFigures(312000, null, [200000])!.min).toBeLessThanOrEqual(200000);
  });
});

describe("contact and bar", () => {
  it("calls and WhatsApps South African numbers", () => {
    expect(telHref("082 555 0142")).toBe("tel:0825550142");
    expect(waHref("082 555 0142")).toBe("https://wa.me/27825550142");
    expect(waHref("+27 82 555 0142")).toBe("https://wa.me/27825550142");
  });
  it("shows the Deal done bar only after scrolling past the hero", () => {
    expect(showBar(0)).toBe(false);
    expect(showBar(361)).toBe(true);
  });
});
