/** The admin car page's logic (#1126): each figure under the name of its true source. */
import { describe, expect, it } from "@jest/globals";
import {
  coverEarlier, coverFacts, coverStatus, documentOpen, feedFacts, headerState, mmBadge, offerInfo, outcomeOf, readRecords,
  reportRows, tuCard, valuationInfo, compareRows, marketGuide, eventText, lookupResult,
} from "@/src/features/admin-dashboard/sections/car/model";

const market = { trade_price_zar: 800166, retail_price_zar: 874242, new_list_price_zar: 1_000_000, mm_code: "99999999", fetched_at: "2026-12-15T10:20:00Z" };

describe("TransUnion card", () => {
  it("found by VIN: TransUnion's own fields, with no mark that the M&M code was used", () => {
    const tu = tuCard({ tu_values_trade: 658200, tu_values_retail: 741500, tu_values_list_price: 1091200, tu_values_mm_code: "29035470",
      tu_values_fetched_at: "2026-12-15T12:38:00Z", tu_values_attempt: { result_code: "OK" } });
    expect(tu).toMatchObject({ state: "found", trade: 658200, retail: 741500, listPrice: 1091200, mmCode: "29035470", foundBy: "VIN", noCarForVin: false });
  });

  it("found by M&M code when the attempt says the code was used", () => {
    const tu = tuCard({ tu_values_trade: 658200, tu_values_attempt: { mm_used: "29035470" } });
    expect(tu.foundBy).toBe("M&M code");
  });

  it("takes the M&M code from the car when TransUnion sent none, and never the placeholder", () => {
    expect(tuCard({ tu_values_trade: 1, mm_code: "123" }).mmCode).toBe("123");
    expect(tuCard({ tu_values_trade: 1, mm_code: "FREETEXT" }).mmCode).toBeNull();
  });

  it("no trade value: none, and MSG039 says TransUnion has no car for the VIN", () => {
    expect(tuCard({ tu_values_attempt: { result_code: "MSG039" } })).toMatchObject({ state: "none", trade: null, foundBy: null, noCarForVin: true });
    expect(tuCard({ tu_values_attempt: { result_code: "MSG001" } })).toMatchObject({ state: "none", noCarForVin: false });
    expect(tuCard({})).toMatchObject({ state: "none", noCarForVin: false });
  });

  it("never fills the card from the market guide (#1121)", () => {
    const tu = tuCard({ market_values: market });
    expect(tu).toMatchObject({ state: "none", trade: null, retail: null, listPrice: null, mmCode: null });
    expect(marketGuide({ market_values: market })).toEqual({ trade: 800166, retail: 874242, at: "2026-12-15T10:20:00Z" });
  });
});

describe("M&M code against TransUnion's", () => {
  it("a badge only when they are the same; otherwise what differs; nothing without both", () => {
    expect(mmBadge({ mm_code: "29035470", tu_values_mm_code: "29035470" })).toEqual({ kind: "matches" });
    expect(mmBadge({ mm_code: "11111111", tu_values_mm_code: "29035470" })).toEqual({ kind: "differs", tuCode: "29035470" });
    expect(mmBadge({ mm_code: "FREETEXT", tu_values_mm_code: "29035470" })).toBeNull();
    expect(mmBadge({ mm_code: "29035470" })).toBeNull();
  });
});

describe("outcome", () => {
  const covers = [{ id: "c1", price_zar: 655000, agent_dealership_name: "Ridgeway Auto", agent_name: "Thandi" }];
  it("deal done to a covering dealer: that dealership and the agreed price", () => {
    expect(outcomeOf({ done: true, buyer: { kind: "cover", cover_id: "c1" }, sale_price_zar: 650000 }, covers))
      .toMatchObject({ state: "done", label: "Deal done", buyer: "Ridgeway Auto", price: 650000 });
  });
  it("sold elsewhere and into stock", () => {
    expect(outcomeOf({ done: true, buyer: { kind: "outside" }, sale_price_zar: 1 }, covers).buyer).toBe("Sold elsewhere");
    expect(outcomeOf({ done: true, buyer: { kind: "stock" } }, covers)).toMatchObject({ buyer: "Into stock", price: null });
  });
  it("no deal gives its reason, or says none was recorded", () => {
    expect(outcomeOf({ done: false, no_deal_reason: "Price" }, covers)).toMatchObject({ state: "nodeal", label: "No deal", reason: "Price" });
    expect(outcomeOf({ done: false }, covers).reason).toBe("No reason recorded");
  });
  it("otherwise in progress, with nothing about buy-in or profit anywhere in it", () => {
    for (const deal of [null, undefined, {}, { dealer_offer_zar: 640000 }]) {
      expect(outcomeOf(deal as any, covers)).toEqual({ state: "progress", label: "In progress", buyer: null, price: null, reason: null });
    }
    expect(JSON.stringify(outcomeOf({ done: true, purchase_price_zar: 500000, profit: 1 } as any, covers))).not.toMatch(/purchase|profit|margin|loss/i);
  });
});

describe("covers", () => {
  it("names each state; an old cover with none is open", () => {
    expect(coverStatus({ status: "active" }).label).toBe("Open");
    expect(coverStatus({}).label).toBe("Open");
    expect(coverStatus({ status: "accepted" }).label).toBe("Accepted");
    expect(coverStatus({ status: "closed" }).label).toBe("Closed");
    expect(coverStatus({ status: "declined" }).label).toBe("Declined by owner");
  });
  it("shows the earlier amount only when the cover was re-priced", () => {
    expect(coverEarlier({ id: "a", price_zar: 648500, last_price_change: { previous: 640000 } })).toBe(640000);
    expect(coverEarlier({ id: "a", price_zar: 648500, history: [{ price_zar: 630000 }] })).toBe(630000);
    expect(coverEarlier({ id: "a", price_zar: 648500, history: [] })).toBeNull();
    expect(coverEarlier({ id: "a", price_zar: 648500, last_price_change: { previous: 648500 } })).toBeNull();
  });
  it("counts, and the highest open cover is never a declined or closed one", () => {
    const covers = [
      { id: "1", price_zar: 655000, status: "active", agent_dealership_name: "Ridgeway Auto" },
      { id: "2", price_zar: 648500, status: "active", agent_dealership_name: "Coastline Cars" },
      { id: "3", price_zar: 900000, status: "declined" },
    ];
    const f = coverFacts(covers);
    expect(f).toMatchObject({ total: 3, open: 2, note: "2 open, 1 declined" });
    expect(f.highest?.id).toBe("1");
    expect(coverFacts([])).toMatchObject({ total: 0, open: 0, highest: null });
  });
});

describe("values panel", () => {
  it("valuation: its figure, its source and its newest change", () => {
    const v = valuationInfo({ price: 658200, price_source: "transunion", tu_values_trade: 658200, tu_values_attempt: { mm_used: "1" }, priced_at: "2026-12-15T12:38:00Z",
      price_history: [{ new_price: 650000, previous_price: null, at: "2026-12-14T10:00:00Z" }, { new_price: 658200, previous_price: 650000, at: "2026-12-15T12:38:00Z" }] });
    expect(v.price).toBe(658200);
    expect(v.source).toBe("TransUnion trade, found by M&M code");
    expect(v.lastChange).toEqual({ from: 650000, to: 658200, at: "2026-12-15T12:38:00Z" });
  });
  it("no valuation set is not 'no TransUnion valuation' when TransUnion did value the car", () => {
    expect(valuationInfo({ price: null, tu_values_trade: 500000 }).source).toMatch(/TransUnion's trade value is in the TransUnion card/);
    expect(valuationInfo({ price: null }).source).toBe("No valuation set on the car");
  });
  it("My Offer: the current figure, its time and the earlier one", () => {
    const o = offerInfo({ deal: { dealer_offer_zar: 640000, dealer_offer_history: [
      { price_zar: 630000, at: "2026-12-15T13:20:00Z", by_name: "Sipho" }, { price_zar: 640000, at: "2026-12-15T14:02:00Z", by_name: "Sipho" }] } });
    expect(o).toMatchObject({ current: 640000, at: "2026-12-15T14:02:00Z", by: "Sipho", earlier: { price: 630000, at: "2026-12-15T13:20:00Z" } });
    expect(offerInfo({ dealer_offer_zar: 5 }).current).toBe(5);
    expect(offerInfo({}).current).toBeNull();
  });
});

describe("header and feed", () => {
  it("outcome word, unseen and check", () => {
    expect(headerState({ deal: { done: true } })).toEqual({ outcome: "Deal done", check: false, unseen: false });
    expect(headerState({ status: "declined", unseen: true })).toEqual({ outcome: "In progress", check: true, unseen: true });
    expect(headerState({ deal: { done: false } }).outcome).toBe("No deal");
  });
  it("days left and the days chosen", () => {
    const now = Date.parse("2026-12-15T12:00:00Z");
    const f = feedFacts({ created_at: "2026-12-15T10:31:00Z", feed_days: 14 }, now);
    expect(f).toMatchObject({ chosen: 14, left: 14 });
    expect(feedFacts({ created_at: "2026-12-15T10:31:00Z" }, now).chosen).toBe(14);
    expect(feedFacts({ created_at: "2026-11-01T10:00:00Z", feed_days: 7 }, now).left).toBe(0);
  });
});

describe("reports and records", () => {
  it("lists only the reports on the car, with their state", () => {
    const rows = reportRows({
      reports: { kredo_cartrust: { status: "completed", completed_at: "2026-12-15T12:03:00Z", ownership_status: "populated", ownership_summary: { count: 6 } } },
      kredo_vin_history: { status: "ok", fetched_at: "2026-12-15T12:03:00Z", data: { "claim-history": [] } },
    });
    expect(rows.map((r) => [r.key, r.delivered, r.detail])).toEqual([["ownership", true, "6 owners on record"], ["claims", true, "No claims"]]);
    expect(reportRows({})).toEqual([]);
  });
  it("records: missing parts are empty, and tu_lookups appears only when the server sent it", () => {
    expect(readRecords(null)).toEqual({ documents: [], charges: [], shares: [] });
    expect(readRecords({ documents: [{ kind: "valuation" }], tu_lookups: [] }).tu_lookups).toEqual([]);
    expect("tu_lookups" in readRecords({ documents: [] })).toBe(false);
  });
  it("the loading dealer's copies open; a covering dealer's copy has no Open", () => {
    expect(documentOpen({ kind: "valuation", edition: null, audience: "owner" }, "S1")).toEqual({ title: "Trust Report", path: "/api/submissions/S1/valuation.pdf" });
    expect(documentOpen({ kind: "valuation", edition: "dealer-file", audience: "owner" }, "S1").path).toBe("/api/submissions/S1/valuation-dealer-file.pdf");
    expect(documentOpen({ kind: "valuation", edition: "customer-offer", audience: "owner" }, "S1").title).toBe("Trust Report + Offer");
    expect(documentOpen({ kind: "valuation", audience: "cover" }, "S1")).toEqual({ title: "Cover copy", path: null });
  });
});

describe("earlier valuations", () => {
  it("highlights the rows that differ, never the loading date", () => {
    const rows = compareRows(
      { created_at: "2026-12-15T10:00:00Z", dealer_name: "A", mileage: 82000, colour: "Blue", tu_values_trade: 658200, highest_cover_zar: 655000 },
      { created_at: "2026-09-02T10:00:00Z", dealer_name: "B", mileage: 74500, colour: "Blue", price: 701900, price_source: "transunion", deal: { done: false } },
    );
    const differs = Object.fromEntries(rows.map((r) => [r.label, r.differs]));
    expect(differs).toMatchObject({ Loaded: false, Dealer: true, Mileage: true, Colour: false, "TransUnion trade": true, Outcome: true });
  });
});

describe("History and lookups in words", () => {
  it("a raw database event reads as a plain sentence, with who did it", () => {
    expect(eventText({ event: "submissions.update", changed_fields: ["tu_values_trade", "tu_values_retail", "deal"], actor_name: "Sipho" }))
      .toBe("Changed: TransUnion values, outcome or My Offer · Sipho");
    expect(eventText({ event: "submissions.insert" })).toBe("Car loaded");
    expect(eventText({ event: "submissions.update", changed_fields: [] })).toBe("Record updated");
    expect(eventText({ event: "submission.created", summary: "TA-000016 submitted" })).toBe("TA-000016 submitted");
  });
  it("a TransUnion lookup result is a word, never the route's code", () => {
    expect([lookupResult("found"), lookupResult("no_match"), lookupResult("error"), lookupResult(null)])
      .toEqual(["Found", "No car found", "Failed", "No answer"]);
  });
});
