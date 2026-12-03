/** Dealer portal redesign (#211), My submissions board: the quick outcomes (#236). */
import { describe, expect, it } from "@jest/globals";
import { card, quickBody, quickQuestion } from "@/src/redesign/submissions/board";

const car = { id: "s1", status: "priced", price: 300000, cover_count: 3, highest_cover_zar: 330000, highest_cover_id: "old",
  top_cover_id: "c2", top_cover_zar: 320000, top_cover_by: "Sipho Ndlovu", open_cover_count: 2 };

describe("quick outcomes", () => {
  it("sells to the top open cover at its price, naming the price the dealer confirmed", () => {
    expect(quickBody(car, true)).toEqual({ done: true, sold: true, sale_price_zar: 320000,
      buyer: { kind: "cover", cover_id: "c2", expected_price_zar: 320000, expected_version: null } });
    expect(quickQuestion(car, true)).toBe("Sold to Sipho Ndlovu at R 320 000?");
  });
  it("has no quick sale without an open cover", () => {
    expect(quickBody({ ...car, top_cover_id: null, top_cover_zar: null }, true)).toBeNull();
  });
  it("records no deal without a reason", () => {
    expect(quickBody(car, false)).toEqual({ done: false, no_deal_reason: null });
  });
  it("shows an open car's top open cover, the one the quick sale takes, not an expired higher one", () => {
    const c = card({ ...car, highest_cover_zar: 300000, highest_cover_by: "Expired Ed", top_cover_zar: 250000, top_cover_by: "Open Olga" });
    expect([c.best, c.bestKey, c.topCover]).toEqual(["R 250 000", "Top cover: Open Olga", "R 250k"]);
    expect(quickBody({ ...car, top_cover_zar: 250000, top_cover_version: "v1" }, true)?.buyer)
      .toEqual({ kind: "cover", cover_id: "c2", expected_price_zar: 250000, expected_version: "v1" });
    expect(card({ ...car, top_cover_id: null, top_cover_zar: null, top_cover_by: null }).bestKey).toBe("No open covers");
  });
  it("names the buyer of a recorded sale from the server", () => {
    const sold = { ...car, deal: { done: true, sold: true, sale_price_zar: 320000, buyer: { kind: "cover", cover_id: "c2" } },
      deal_buyer_name: "Sipho Ndlovu" };
    expect(card(sold).line2).toBe("Sold to Sipho Ndlovu · R 320 000");
  });
});
