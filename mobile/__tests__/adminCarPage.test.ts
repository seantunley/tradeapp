/** The admin car page's logic (#1126): each figure under the name of its true source. */
import { describe, expect, it } from "@jest/globals";
import {
  coverEarlier, coverFacts, coverStatus, documentOpen, feedFacts, headerState, mmBadge, offerInfo, outcomeOf, readRecords,
  reportRows, tuCard, valuationInfo, compareRows, marketGuide, eventText, lookupResult, lookupWay, tuLookupPatch, tuLookupOutcome, panelRows,
  warrantyStatus,
} from "@/src/features/admin-dashboard/sections/car/model";

const market = { trade_price_zar: 800166, retail_price_zar: 874242, new_list_price_zar: 1_000_000, mm_code: "99999999", fetched_at: "2026-12-15T10:20:00Z" };

it("an unanswered factory warranty isn't shown as expired; the older yes/no answer still counts on its own (#1613)", () => {
  expect(warrantyStatus({ factory_warranty: false, factory_warranty_status: null })).toBeNull();
  expect(warrantyStatus({ factory_warranty: false, factory_warranty_status: "expired" })).toBe("expired");
  expect(warrantyStatus({ factory_warranty: false })).toBe("expired");
  expect(warrantyStatus({ factory_warranty: true })).toBe("active");
});

describe("TransUnion card", () => {
  it("found by VIN: TransUnion's own fields, with no mark that the M&M code was used", () => {
    const tu = tuCard({ tu_values_trade: 658200, tu_values_retail: 741500, tu_values_list_price: 1091200, tu_values_mm_code: "29035470",
      tu_values_fetched_at: "2026-12-15T12:38:00Z", tu_values_attempt: { result_code: "OK" }, tu_values_found_by: "vin" });
    expect(tu).toMatchObject({ state: "found", trade: 658200, retail: 741500, listPrice: 1091200, mmCode: "29035470", foundBy: "VIN", noCarForVin: false });
  });

  it("found by M&M code when the valuation says so, straight after submission too (no stored answer yet)", () => {
    expect(tuCard({ tu_values_trade: 658200, tu_values_found_by: "mm_code" }).foundBy).toBe("M&M code");
    expect(tuCard({ tu_values_trade: 658200, tu_values_found_by: "mm_code", tu_values_attempt: { mm_used: "29035470" } }).foundBy).toBe("M&M code");
  });

  it("a car valued before this was kept doesn't say how it was found: neither is shown, the VIN is not assumed", () => {
    expect(tuCard({ tu_values_trade: 658200, tu_values_attempt: { result_code: "OK" } }).foundBy).toBeNull();
    expect(tuCard({ tu_values_trade: 658200 }).foundBy).toBeNull();
    // The label goes with the valuation shown, not with the latest answer: a later no-price answer by code says nothing.
    expect(tuCard({ tu_values_trade: 658200, tu_values_found_by: "vin", tu_values_fetched_at: "2026-12-15T10:00:00Z" }).foundBy).toBe("VIN");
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
    expect(marketGuide({ market_values: market })).toMatchObject({ trade: 800166, retail: 874242, at: "2026-12-15T10:20:00Z" });
  });
});

describe("TransUnion card by the dealers' rule (#1126 review)", () => {
  // R215 000 on 1 December, then a no-price MSG039 answer on 10 December: no current TransUnion value.
  const superseded = {
    tu_values_trade: 215000, tu_values_retail: 240000, tu_values_list_price: 300000, tu_values_fetched_at: "2026-12-01T09:00:00Z",
    tu_values_valued_key: "K", tu_values_mm_code: "11111111", mm_code: "11111111",
    tu_values_attempt: { key: "K", at: "2026-12-10T09:00:00Z", trade: null, retail: null, list_price: null, result_code: "MSG039" },
  };

  it("a superseded price is never the current value, only a labelled earlier figure", () => {
    const tu = tuCard(superseded, (n) => `R${n}`);
    expect(tu).toMatchObject({ state: "none", trade: null, retail: null, listPrice: null, foundBy: null, noCarForVin: true,
      fetchedAt: "2026-12-10T09:00:00Z" });
    expect(tu.previous).toBe("Earlier TransUnion value: R215000 trade · R240000 retail");
    expect(tu.note).toMatch(/couldn't match this VIN/);
  });

  it("with the server's estimate, the card shows what dealers see: the estimate, labelled", () => {
    const car = { ...superseded, value_estimate: { trade: 195000, retail: 220000, answered: true }, market_values: market };
    expect(tuCard(car)).toMatchObject({ state: "estimate", trade: 195000, retail: 220000, foundBy: null });
    expect(marketGuide(car).dealers).toMatch(/^Dealers see these as the estimate/);
  });

  it("a guide for another M&M code: no estimate for dealers, and the guide says it is not shown", () => {
    const car = { ...superseded, value_estimate: null, market_values: { ...market, mm_code: "99999999" } };
    expect(tuCard(car).state).toBe("none");
    expect(marketGuide(car).dealers).toBe("Not shown to dealers: priced for other details or another M&M code");
    expect(marketGuide({ tu_values_trade: 600000, market_values: market }).dealers).toBe("Not shown to dealers: TransUnion's value stands");
  });

  it("a newer priced answer is the current value again", () => {
    const car = { ...superseded, tu_values_trade: 230000, tu_values_fetched_at: "2026-12-11T09:00:00Z",
      tu_values_attempt: { key: "K", at: "2026-12-11T09:00:00Z", trade: 230000, retail: 250000 } };
    expect(tuCard(car)).toMatchObject({ state: "found", trade: 230000, previous: null, note: null });
  });
});

describe("Look up again", () => {
  it("a priced reply replaces the figures; a reply without a price keeps the last good valuation", () => {
    const priced = tuLookupPatch({ trade: 650000, retail: 700000, list_price: null, mm_code: "123", key: "K", fetched_at: "2026-12-15T10:00:00Z", last_attempt_at: "2026-12-15T10:00:00Z" });
    expect(priced).toMatchObject({ tu_values_trade: 650000, tu_values_retail: 700000, tu_values_fetched_at: "2026-12-15T10:00:00Z",
      tu_values_attempt: { key: "K", at: "2026-12-15T10:00:00Z", trade: 650000 } });
    // How TransUnion found the car comes with the reply (`mm_used`), fresh or reused, and goes with the valuation.
    const byCode = tuLookupPatch({ trade: 650000, mm_code: "29035470", mm_used: "29035470", reused: true });
    expect(byCode).toMatchObject({ tu_values_found_by: "mm_code", tu_values_attempt: { mm_used: "29035470" } });
    const other = tuLookupPatch({ trade: 1, mm_code: "29035470", mm_used: "29035470", vin_vehicle: { mm_code: "29035480", name: "Other" } });
    expect(tuCard(other).vinVariant).toBe("Other");
    expect(tuCard(other).vinMissed).toBe(false);
    expect(tuCard(byCode)).toMatchObject({ vinVariant: null, vinMissed: false }); // a reply that doesn't say why: unknown
    expect(tuCard(tuLookupPatch({ trade: 1, mm_code: "29035470", mm_used: "29035470", vin_missed: true }))).toMatchObject({ vinVariant: null, vinMissed: true });
    expect(tuCard(byCode).foundBy).toBe("M&M code");
    const byVin = tuLookupPatch({ trade: 650000, mm_code: "29035470", mm_used: null });
    expect(byVin).toMatchObject({ tu_values_found_by: "vin", tu_values_attempt: { mm_used: null } });
    expect(tuCard(byVin).foundBy).toBe("VIN");
    expect(priced.tu_values_found_by).toBeNull(); // a reply that doesn't say: unknown
    expect(tuCard(priced).foundBy).toBeNull();
    const none = tuLookupPatch({ trade: null, retail: null, result_code: "MSG039", last_attempt_at: "2026-12-15T11:00:00Z" });
    expect(none).not.toHaveProperty("tu_values_found_by"); // the last good valuation keeps its own
    expect(none).not.toHaveProperty("tu_values_trade");
    expect(none).toMatchObject({ tu_values_result_code: "MSG039", tu_values_attempt: { at: "2026-12-15T11:00:00Z", trade: null } });
  });

  it("says whether the answer was reused (not paid again), found or empty", () => {
    expect(tuLookupOutcome({ reused: true, fetched_at: "2026-12-15T10:00:00Z", trade: 1 })).toEqual({ kind: "reused", at: "2026-12-15T10:00:00Z" });
    expect(tuLookupOutcome({ trade: 650000, retail: null })).toEqual({ kind: "found", trade: 650000, retail: null });
    expect(tuLookupOutcome({ result_code: "MSG039" })).toEqual({ kind: "none", noCarForVin: true });
  });
});

describe("M&M code against TransUnion's", () => {
  it("a badge only when they are the same; otherwise what differs; nothing without both", () => {
    expect(mmBadge({ mm_code: "29035470", tu_values_mm_code: "29035470" })).toEqual({ kind: "matches" });
    expect(mmBadge({ mm_code: "11111111", tu_values_mm_code: "29035470" })).toEqual({ kind: "differs", tuCode: "29035470" });
    expect(mmBadge({ mm_code: "FREETEXT", tu_values_mm_code: "29035470" })).toBeNull();
    // The catalogue's code without its leading zero is the same code (#1122 pads it); the shown code is kept as stored.
    expect(mmBadge({ mm_code: "5020560", tu_values_mm_code: "05020560" })).toEqual({ kind: "matches" });
    expect(mmBadge({ mm_code: "5020561", tu_values_mm_code: "05020560" })).toEqual({ kind: "differs", tuCode: "05020560" });
    expect(mmBadge({ mm_code: "0", tu_values_mm_code: "05020560" })).toBeNull();          // placeholders are no code
    expect(mmBadge({ mm_code: "29035470", tu_values_mm_code: "[]" })).toBeNull();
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
  it("101 offers: the server's counts, not the 100 rows listed (#1126 review)", () => {
    const rows = Array.from({ length: 100 }, (_, i) => ({ id: `c${i}`, price_zar: 200000 - i, status: "active" }));
    const f = coverFacts(rows, { open: 101, all: 101 });
    expect(f).toMatchObject({ total: 101, open: 101, shown: 100, note: "101 open" });
    expect(f.highest?.id).toBe("c0");
    const sold = [{ id: "won", price_zar: 90000, status: "accepted" }, ...rows.slice(1).map((r) => ({ ...r, status: "closed" }))];
    expect(coverFacts(sold, { open: 0, all: 101 })).toMatchObject({ total: 101, open: 0, shown: 100, note: "0 open, 101 closed or declined" });
    expect(outcomeOf({ done: true, sold: true, buyer: { kind: "cover", cover_id: "won" } }, [
      { id: "won", price_zar: 90000, status: "accepted", agent_dealership_name: "Ridgeway Auto" }]).buyer).toBe("Ridgeway Auto");
  });
});

describe("panels (#1126 review)", () => {
  it("the panel's own recon amount; paint readings only where a record has them", () => {
    const rows = panelRows({ marked_panels: [
      { panel: "front_bumper", state: "Scratches", microns: null, recon_zar: 4500 },
      { panel: "bonnet", state: "Dents", microns: 145 },
      { panel: "left_front_tyre", state: null, microns: null, recon_zar: 2000 },
    ] });
    expect(rows.map((r) => [r.key, r.recon, r.microns])).toEqual([["front_bumper", 4500, null], ["bonnet", null, 145]]);
  });
});

describe("values panel", () => {
  it("valuation: its figure, its source and its newest change", () => {
    const v = valuationInfo({ price: 658200, price_source: "transunion", tu_values_trade: 658200, price_found_by: "mm_code", tu_values_found_by: "mm_code", tu_values_attempt: { mm_used: "1" }, priced_at: "2026-12-15T12:38:00Z",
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
  it("a car that takes no covers now is closed, whatever its date (#1126 review)", () => {
    const now = Date.parse("2026-12-15T12:00:00Z");
    const future = "2026-12-25T12:00:00Z";
    expect(feedFacts({ feed_until: future, can_place_cover: false, deal: { done: true } }, now)).toMatchObject({ closed: true, left: 0 });
    expect(feedFacts({ feed_until: future, can_place_cover: false, retracted: true }, now)).toMatchObject({ closed: true, left: 0 });
    // re-submitted after an edit: a fresh window, taking covers again
    expect(feedFacts({ feed_until: future, can_place_cover: true }, now)).toMatchObject({ closed: false, left: 10 });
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
    expect([lookupResult("found"), lookupResult("no_match"), lookupResult("no_price"), lookupResult("error"), lookupResult(null)])
      .toEqual(["Found", "No car found", "No trade or retail value", "Failed", "No answer"]);
  });
});

describe("how TransUnion found the car, where it was never recorded (#1182)", () => {
  it("the set valuation says how its own quote was found, not the latest refresh's, and nothing when unknown", () => {
    const base = { price: 240000, price_source: "transunion", tu_values_trade: 658200 };
    expect(valuationInfo({ ...base, price_found_by: "vin", tu_values_found_by: "mm_code" }).source).toBe("TransUnion trade, found by VIN");
    expect(valuationInfo({ ...base, price_found_by: "mm_code", tu_values_found_by: "vin" }).source).toBe("TransUnion trade, found by M&M code");
    expect(valuationInfo({ ...base, tu_values_found_by: "mm_code" }).source).toBe("TransUnion trade");
  });

  it("a lookup row says how it asked only when the record does", () => {
    expect(lookupWay({ by: "mm_code", mm_used: "29035470" })).toBe("by M&M code 29035470");
    expect(lookupWay({ by: "vin", mm_used: null })).toBe("by VIN");
    expect(lookupWay({ by: null, mm_used: null })).toBeNull();
    expect(lookupWay({})).toBeNull();
  });

  it("a reused older answer without mm_used leaves the valuation's way unknown", () => {
    const patch = tuLookupPatch({ trade: 250000, mm_code: "12345678", reused: true });
    expect(patch.tu_values_found_by).toBeNull();
    expect(patch.tu_values_attempt).not.toHaveProperty("mm_used");
    expect(tuCard(patch).foundBy).toBeNull();
  });
});
