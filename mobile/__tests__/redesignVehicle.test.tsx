/** Dealer portal redesign (#211), vehicle detail: formats, stages and the outcome sent to the server. */
import { describe, expect, it } from "@jest/globals";
import { rand, randK, signed } from "@/src/redesign/format";
import { hidesTabBar } from "@/src/redesign/nav";
import { coverEvents, offerAge } from "@/src/redesign/vehicle/coverActivity";
import {
  bestCoverId, buyerOptions, buyInLocked, conditionLabel, coverResult, feedBanner, mmCodeOf, openCovers, outcomeBody, recordedOutcome, stripItems,
  resolveDraft, stageOf, versus,
} from "@/src/redesign/vehicle/model";

const covers = [
  { id: "c2", price_zar: 331500, agent_name: "Annelie van Wyk", updated_at: "2026-12-01T10:00:00Z" },
  { id: "c1", price_zar: 338000, agent_name: "Sipho Ndlovu" },
];

describe("cover timeline", () => {
  it("separates original placement, actual price changes and same-price updates", () => {
    const original = "2026-12-10T12:00:00Z";
    const raised = "2026-12-10T12:18:00Z";
    const renewed = "2026-12-10T12:25:00Z";
    const reduced = "2026-12-10T12:48:00Z";
    const changes = coverEvents([{
      id: "cover", price_zar: 459000, created_at: original, updated_at: reduced,
      history: [{ price_zar: 450000, at: original }, { price_zar: 462000, at: raised }, { price_zar: 462000, at: renewed }],
    }]);
    expect(changes.map(({ kind, amount, previous }) => [kind, amount, previous])).toEqual([
      ["reduced", 459000, 462000], ["raised", 462000, 450000], ["placed", 450000, null],
    ]);
    expect(offerAge(changes[0].at, Date.parse("2026-12-10T13:00:00Z"))).toBe("12 min ago");
  });

  it("leaves the original price unknown if retained history starts after placement", () => {
    const changes = coverEvents([{
      id: "limited", price_zar: 500000, created_at: "2026-12-01T10:00:00Z", updated_at: "2026-12-09T10:00:00Z",
      history: [{ price_zar: 485000, at: "2026-12-08T10:00:00Z" }],
    }]);
    expect(changes.find(change => change.kind === "placed")?.amount).toBeNull();
    expect(changes.find(change => change.kind === "raised")?.previous).toBe(485000);
  });
});

describe("formats", () => {
  it("writes money and differences the design's way", () => {
    expect(rand(338000)).toBe("R 338 000");
    expect(randK(315000)).toBe("R 315k");
    expect(signed(-8000)).toBe("−R 8 000");
    expect(versus(338000, 330000)).toBe("+R 8 000 vs valuation");
    expect(versus(322000, 330000, true)).toBe("−R 8k");
  });
});

describe("stage and condition", () => {
  it("awaits while being valued, then is your call until an outcome", () => {
    expect(stageOf({ status: "pending" }, 0)).toBe("await");
    expect(stageOf({ status: "pending" }, 1)).toBe("await"); // still being valued, even with a cover in (#1e)
    expect(stageOf({ status: "declined" }, 0)).toBe("decide");
    expect(stageOf({ status: "priced", deal: { done: true } }, 0)).toBe("done");
    expect(stageOf({ status: "priced", deal: { done: false } }, 3)).toBe("nodeal");
  });

  it("names the condition from the four ratings", () => {
    expect(conditionLabel({ mechanical_condition: 8, cosmetic_condition: 8, interior_condition: 7, history_condition: 8 })).toBe("Very good");
    expect(conditionLabel({})).toBeNull();
  });
});

describe("recording an outcome", () => {
  const options = buyerOptions(covers as any);

  it("offers the covers highest first, then outside and stock; nobody is chosen until the owner picks (9 Dec)", () => {
    expect(options.map((o) => o.key)).toEqual(["c1", "c2", "outside", "stock"]);
    const none = resolveDraft({ outcome: "done", buyer: null, final: null, reason: null }, options);
    expect(none.chosen).toBeNull();
    expect(none.canSave).toBe(false);
    const r = resolveDraft({ outcome: "done", buyer: "c1", final: null, reason: null }, options);
    expect(r.chosen?.key).toBe("c1");
    expect(r.final).toBe(338000); // the chosen cover's price, unless typed
    expect(r.canSave).toBe(true);
  });

  it("needs a price for a buyer without a cover, and a reason for no deal", () => {
    expect(resolveDraft({ outcome: "done", buyer: "outside", final: null, reason: null }, options).canSave).toBe(false);
    expect(resolveDraft({ outcome: "nodeal", buyer: null, final: null, reason: null }, options).canSave).toBe(false);
  });

  it("invalidates a selected legacy cover once a version appears", () => {
    const draft = { outcome: "done" as const, buyer: "c1", final: 338000, reason: null, version: null };
    expect(resolveDraft(draft, options).canSave).toBe(true);
    const revised = buyerOptions(covers.map(c => c.id === "c1"
      ? { ...c, price_zar: 340000, updated_at: "2026-12-01T12:00:00Z" } : c));
    expect(resolveDraft(draft, revised)).toMatchObject({ canSave: false, stale: true, final: null });
  });

  it("sends deal done as a sale to the buyer, and no deal with its reason", () => {
    expect(outcomeBody({ outcome: "done", buyer: "c2", final: 330000, reason: null }, options)).toEqual({
      done: true, sold: true, sale_price_zar: 330000, buyer: { kind: "cover", cover_id: "c2", expected_price_zar: 331500, expected_version: "2026-12-01T10:00:00Z" } });
    expect(outcomeBody({ outcome: "done", buyer: "stock", final: 300000, reason: null }, options).buyer).toEqual({ kind: "stock", cover_id: null });
    expect(outcomeBody({ outcome: "nodeal", buyer: null, final: null, reason: "Covers too low" }, options)).toEqual({
      done: false, no_deal_reason: "Covers too low" });
  });

  it("describes a recorded outcome", () => {
    expect(recordedOutcome({ deal: { done: true, sale_price_zar: 338000, buyer: { kind: "cover", cover_id: "c1" } } }, covers as any))
      .toEqual({ title: "Deal Done · R 338 000", sub: "Sold to Sipho Ndlovu" });
    expect(recordedOutcome({ deal: { done: false, no_deal_reason: "Other" } }, [])).toEqual({ title: "No Deal Done", sub: "Other" });
  });
});

describe("covers received", () => {
  const now = Date.parse("2026-12-03T10:00:00Z");
  const list = [
    { id: "a", price_zar: 338000, agent_name: "Sipho", status: "active", updated_at: "2026-11-01T00:00:00Z" },
    { id: "b", price_zar: 322000, agent_name: "Kagiso", status: "active" },
    { id: "c", price_zar: 400000, agent_name: "Old", status: "expired" },
  ];

  it("lists open covers however old (no timer, #454), and never offers one the old sweep closed", () => {
    expect(openCovers(list as any).map((c) => c.id)).toEqual(["a", "b"]);
    expect(buyerOptions(list as any).map((o) => o.key)).toEqual(["a", "b", "outside", "stock"]);
  });

  it("says until when the car is in the live feed, then that it has left it", () => {
    expect(feedBanner("2026-12-17T10:00:00Z", now)?.title).toBe("In the live feed until 17 Dec");
    expect(feedBanner("2026-12-02T10:00:00Z", now)?.title).toBe("No longer in the live feed");
    expect(feedBanner(null, now)).toBeNull();
  });
});

describe("a closed deal's covers and buy-in (#462, #463)", () => {
  const bought = { id: "a", price_zar: 338000, status: "accepted" };
  const other = { id: "b", price_zar: 322000, status: "closed" };
  const declined = { id: "c", price_zar: 300000, status: "declined" };

  it("says what became of each cover once the deal is closed, never 'Expired'", () => {
    const sold = { done: true, sale_price_zar: 335000, buyer: { kind: "cover", cover_id: "a" } };
    expect(coverResult(bought as any, sold)).toEqual({ bought: true, text: "Bought for R 335 000" });
    expect(coverResult(other as any, sold)).toEqual({ bought: false, text: "Closed: sold to another dealer's cover" });
    expect(coverResult(other as any, { done: false })).toEqual({ bought: false, text: "Closed, no deal" });
    expect(coverResult(declined as any, sold)).toBeNull();
    expect(coverResult({ ...other, status: "active" } as any, {})).toBeNull(); // deal still open
  });

  it("tells stock, an outside sale, a stale accepted, an old expiry and a legacy cover apart (#465 review)", () => {
    const stock = { done: true, buyer: { kind: "stock", cover_id: null } };
    const outside = { done: true, sold: true, sale_price_zar: 330000, buyer: { kind: "outside", cover_id: null } };
    expect(coverResult(other as any, stock)?.text).toBe("Closed: kept for stock"); // no sale: never "with the sale"
    expect(coverResult(other as any, outside)?.text).toBe("Closed: sold outside TradeAPP");
    expect(coverResult(bought as any, stock)).toEqual({ bought: false, text: "Closed: kept for stock" }); // stale accepted
    expect(coverResult({ id: "x", price_zar: 1, status: "expired" } as any, stock)?.text).toBe("Expired before the outcome");
    expect(coverResult({ id: "y", price_zar: 1 } as any, { done: false })?.text).toBe("Closed, no deal"); // no status
  });

  it("marks no cover Highest once the outcome is recorded, even a stale active one (#465 review)", () => {
    const covers = [{ id: "s", price_zar: 400000, status: "active" }, { id: "t", price_zar: 300000 }];
    expect(bestCoverId(covers as any)).toBe("s");
    expect(bestCoverId(covers as any, { done: true, buyer: { kind: "stock" } })).toBeNull();
    expect(bestCoverId(covers as any, { done: false })).toBeNull();
    expect(bestCoverId(covers as any, { done: null })).toBe("s"); // reopened
  });

  it("locks a recorded buy-in once the deal is done", () => {
    expect(buyInLocked({ done: true, purchase_price_zar: 300000 })).toBe(true);
    expect(buyInLocked({ done: true, purchase_price_zar: null })).toBe(false); // not entered yet: may be added
    expect(buyInLocked({ done: false, purchase_price_zar: 300000 })).toBe(false);
    expect(buyInLocked({ done: null, purchase_price_zar: 300000 })).toBe(false); // outcome reopened
  });
});

describe("phone tab bar", () => {
  it("hides on full-screen detail pages only", () => {
    expect(hidesTabBar("/vehicle/abc")).toBe(true);
    expect(hidesTabBar("/cover/abc")).toBe(false); // the covering dealer's car page keeps it, as the prototype does (#621)
    expect(hidesTabBar("/cover")).toBe(false);
    expect(hidesTabBar("/")).toBe(false);
  });
});

describe("details strip M&M code (#707, #708 review)", () => {
  const NO_PRICE = { at: "2026-12-09T08:00:00Z", result_code: "MSG039", trade: null, retail: null, list_price: null, key: "new" };

  it("is the car's own catalogue code first: who the car is now", () => {
    expect(mmCodeOf({ tu_values_mm_code: "64027891", mm_code: "5020560" })).toBe("5020560");
    expect(mmCodeOf({ mm_code: 5020560 })).toBe("5020560");
  });

  it("falls back to TransUnion's code only while no newer answer superseded it", () => {
    expect(mmCodeOf({ tu_values_mm_code: "64027891" })).toBe("64027891"); // an older car without its own code
    // corrected details: TransUnion's newer answer had no price, so its older code is history, never this car's
    expect(mmCodeOf({ tu_values_mm_code: "64027891", tu_values_fetched_at: "2026-12-01T00:00:00Z", tu_values_trade: 250000,
                      tu_values_attempt: NO_PRICE })).toBeNull();
    expect(mmCodeOf({ tu_values_mm_code: "64027891", mm_code: "5020560", tu_values_attempt: NO_PRICE })).toBe("5020560");
  });

  it("is never a placeholder or a non-scalar", () => {
    for (const bad of ["", " ", "[]", "0", null, undefined, {}, [], NaN, true]) {
      expect(mmCodeOf({ mm_code: bad, tu_values_mm_code: bad })).toBeNull();
    }
    expect(mmCodeOf(null)).toBeNull();
  });

  it("the strip shows the M&M code where Body type was, and never Body type", () => {
    const specs = [{ k: "Transmission", v: "Automatic" }, { k: "Condition", v: "Excellent" }];
    const items = stripItems(specs, { vin: "WBA00000000000001", body_type: "SUV", mm_code: "5020560" });
    expect(items.map((i) => i.k)).toEqual(["Transmission", "VIN", "M&M code"]);
    expect(items.find((i) => i.k === "M&M code")).toEqual({ k: "M&M code", v: "5020560", mono: true });
    expect(items.some((i) => i.k === "Body type" || i.v === "SUV")).toBe(false);
    expect(stripItems(specs, { body_type: "SUV" }).map((i) => i.k)).toEqual(["Transmission"]); // no code, no row
  });
});
