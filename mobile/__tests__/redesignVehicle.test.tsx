/** Dealer portal redesign (#211), vehicle detail: formats, stages and the outcome sent to the server. */
import { describe, expect, it } from "@jest/globals";
import { expiry, rand, randK, signed } from "@/src/redesign/format";
import { hidesTabBar } from "@/src/redesign/nav";
import {
  buyerOptions, conditionLabel, expiryBanner, openCovers, outcomeBody, recordedOutcome, resolveDraft, stageOf, versus,
} from "@/src/redesign/vehicle/model";

const covers = [
  { id: "c2", price_zar: 331500, agent_name: "Annelie van Wyk", updated_at: "2026-12-01T10:00:00Z" },
  { id: "c1", price_zar: 338000, agent_name: "Sipho Ndlovu" },
];

describe("formats", () => {
  it("writes money and differences the design's way", () => {
    expect(rand(338000)).toBe("R 338 000");
    expect(randK(315000)).toBe("R 315k");
    expect(signed(-8000)).toBe("−R 8 000");
    expect(versus(338000, 330000)).toBe("+R 8 000 vs valuation");
    expect(versus(322000, 330000, true)).toBe("−R 8k");
  });

  it("counts a cover down, amber under 48 hours", () => {
    const now = Date.parse("2026-12-03T10:00:00Z");
    expect(expiry("2026-12-17T00:00:00Z", now)).toEqual({ text: "Expires in 13d 14h", warn: false, expired: false });
    expect(expiry("2026-12-05T02:00:00Z", now)).toEqual({ text: "Expires in 1d 16h", warn: true, expired: false });
    expect(expiry("2026-12-03T09:00:00Z", now).expired).toBe(true);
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

  it("offers the covers highest first, then outside and stock, and pre-fills the price", () => {
    expect(options.map((o) => o.key)).toEqual(["c1", "c2", "outside", "stock"]);
    const r = resolveDraft({ outcome: "done", buyer: null, final: null, reason: null }, options);
    expect(r.chosen?.key).toBe("c1");
    expect(r.final).toBe(338000);
    expect(r.canSave).toBe(true);
  });

  it("needs a price for a buyer without a cover, and a reason for no deal", () => {
    expect(resolveDraft({ outcome: "done", buyer: "outside", final: null, reason: null }, options).canSave).toBe(false);
    expect(resolveDraft({ outcome: "nodeal", buyer: null, final: null, reason: null }, options).canSave).toBe(false);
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
      .toEqual({ title: "Deal done · R 338 000", sub: "Sold to Sipho Ndlovu" });
    expect(recordedOutcome({ deal: { done: false, no_deal_reason: "Other" } }, [])).toEqual({ title: "No deal", sub: "Other" });
  });
});

describe("covers received", () => {
  const now = Date.parse("2026-12-03T10:00:00Z");
  const list = [
    { id: "a", price_zar: 338000, agent_name: "Sipho", status: "active", expires_at: "2026-12-17T00:00:00Z" },
    { id: "b", price_zar: 322000, agent_name: "Kagiso", status: "active", expires_at: "2026-12-05T02:00:00Z" },
    { id: "c", price_zar: 400000, agent_name: "Old", status: "expired", expires_at: "2026-12-01T00:00:00Z" },
  ];

  it("lists only open covers, and never offers an expired one as a buyer", () => {
    expect(openCovers(list as any, now).map((c) => c.id)).toEqual(["a", "b"]);
    expect(buyerOptions(list as any, now).map((o) => o.key)).toEqual(["a", "b", "outside", "stock"]);
  });

  it("names the soonest-expiring cover and when the highest expires", () => {
    expect(expiryBanner(list as any, now)).toEqual({
      title: "Kagiso's cover expires in 1d 16h",
      sub: "Highest cover (Sipho, R 338 000) expires in 13d 14h. Covers stay open 14 days.",
    });
  });
});

describe("phone tab bar", () => {
  it("hides on full-screen detail pages only", () => {
    expect(hidesTabBar("/vehicle/abc")).toBe(true);
    expect(hidesTabBar("/cover/abc")).toBe(true);
    expect(hidesTabBar("/cover")).toBe(false);
    expect(hidesTabBar("/")).toBe(false);
  });
});
