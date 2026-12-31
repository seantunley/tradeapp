/** Dealer portal redesign (#211), History and VIN reports: statuses, timeframes, the summary, the CSV and the order checks. */
import { describe, expect, it } from "@jest/globals";

import { cell, filterHistory, historyPeriod, range, statusOf, TIMEFRAMES, toCsv, view } from "@/src/redesign/history/model";
import { ambiguous, missing, newRequestId, outcomeOf } from "@/src/redesign/vin/model";

const NOW = new Date(2026, 11, 3); // 3 December 2026
const at = (y: number, m: number, d: number) => new Date(y, m, d, 12).toISOString();
const ROWS = [
  { id: "a", reference: "TA-1", status: "pending", created_at: at(2026, 11, 3), make_name: "Suzuki", model_name: "Swift" },
  { id: "b", reference: "TA-2", status: "priced", price: 700000, dealer_offer_zar: 712000, created_at: at(2026, 11, 1), make_name: "BMW", model_name: "X3" },
  { id: "c", reference: "TA-3", status: "priced", deal: { done: true }, created_at: at(2026, 10, 20), make_name: "Toyota" },
  { id: "d", reference: "TA-4", status: "declined", created_at: at(2026, 9, 2), make_name: "Kia" },
  { id: "e", reference: "TA-5", status: "priced", deal: { done: false }, created_at: at(2025, 10, 2), make_name: "Ford" },
  { id: "f", reference: "TA-6", status: "priced", retracted: true, created_at: at(2026, 11, 2), make_name: "VW" },
];

describe("history", () => {
  it("maps statuses onto the design's", () => {
    expect(ROWS.map(statusOf)).toEqual(["No outcome", "No outcome", "Deal done", "No outcome", "No deal", "No outcome"]);
  });
  it("names the timeframes as their chips do (prototype vHistory, #622)", () => {
    expect(range("this", NOW).label).toBe("This month");
    expect(range("last", NOW).label).toBe("Last month");
    expect(range("3m", NOW).label).toBe("Last 3 months");
    expect(range("year", NOW).label).toBe("This year");
    expect(range("all", NOW).label).toBe("All time");
    expect(TIMEFRAMES.map((t) => t.label)).toEqual(["This month", "Last month", "Last 3 months", "This year", "All time"]);
  });
  it("counts this month, newest first, without retracted cars", () => {
    const v = view(ROWS, "this", "All", "", NOW);
    expect(v.shown.map((r) => r.raw.id)).toEqual(["a", "b"]);
    expect(v.summary).toBe("This month · 2 vehicles closed · 0 deals done");
  });
  it("chips, counts and search over all time", () => {
    const v = view(ROWS, "all", "Deal done", "", NOW);
    expect(v.counts).toEqual({ All: 5, "No outcome": 3, "Deal done": 1, "No deal": 1, "Check valuation": 1 });
    expect(v.shown.map((r) => r.raw.id)).toEqual(["c"]);
    expect(view(ROWS, "all", "Check valuation", "", NOW).shown.map(row => row.raw.id)).toEqual(["d"]);
    expect(v.summary).toBe("All time · 5 vehicles closed · 1 deal done");
    expect(view(ROWS, "all", "All", "bmw", NOW).shown.map((r) => r.raw.id)).toEqual(["b"]);
  });
  it("exports plain values and quotes commas", () => {
    const csv = toCsv(view([{ ...ROWS[1], make_name: "BMW, Inc" }], "all", "All", "", NOW).shown).split("\n");
    expect(csv[1]).toBe(`TA-2,"BMW, Inc X3",,,${ROWS[1].created_at.slice(0, 10)},,712000,,No outcome`);
  });
  it("exports My offer, not the value at submission (#1609)", () => {
    const value = (extra: object) => toCsv(view([{ ...ROWS[1], ...extra }], "all", "All", "", NOW).shown).split("\n")[1].split(",")[6];
    expect(value({})).toBe("712000");
    expect(value({ deal: { done: true, dealer_offer_zar: 690000 } })).toBe("690000");
    expect(value({ dealer_offer_zar: null })).toBe("");
  });
  it("reuses the sorted period and the server counts across searches and chip changes", () => {
    const period = historyPeriod(ROWS, "all", NOW, { all: 250, done: 100, nodeal: 10, progress: 140, check: 20 }, true);
    const result = filterHistory(period, "No outcome", "bmw");
    expect(result.shown.map(r => r.raw.id)).toEqual(["b"]);
    expect(result.counts.All).toBe(250);
    expect(filterHistory(period, "Check valuation", "").shown.map(r => r.raw.id)).toEqual(["d"]);
    expect(filterHistory(period, "All", "").shown.map(r => r.raw.id)).toEqual(["a", "b", "c", "d", "e"]);
  });
  it("never lets a cell run as a spreadsheet formula (#244)", () => {
    expect(cell("=HYPERLINK(\"x\")")).toBe(`"'=HYPERLINK(""x"")"`);
    expect(cell("+27 82")).toBe("'+27 82");
    expect(cell("-1+1")).toBe("'-1+1");
    expect(cell("@SUM(A1)")).toBe("'@SUM(A1)");
    expect(cell("  =1+1")).toBe("'  =1+1");
    expect(cell("\t=1")).toBe("'\t=1");
    expect(cell("\rcmd")).toBe(`"'\rcmd"`);
    expect(cell("a\rb")).toBe(`"a\rb"`);
    expect(cell(-5)).toBe("-5"); // a number stays a number
    expect(cell("TA-24834")).toBe("TA-24834");
    const csv = toCsv(view([{ ...ROWS[1], make_name: "=cmd|' /C calc'!A0" }], "all", "All", "", NOW).shown).split("\n");
    expect(csv[1].split(",")[1]).toBe("'=cmd|' /C calc'!A0 X3");
  });
});

describe("VIN report order checks", () => {
  const reports = [{ id: "vin_history", label: "Accident & Claim History", blurb: "" }, { id: "kredo_cartrust", label: "NaTIS", blurb: "" }];
  const ok = { vin: "AHTKB3CD702614573", make: "Toyota", pick: "vin_history", plate: "", km: "", reports };
  it("needs a VIN, make and report; the ownership report also a plate and mileage", () => {
    expect(missing(ok)).toBeNull();
    expect(missing({ ...ok, vin: "" })?.[0]).toBe("VIN required");
    expect(missing({ ...ok, vin: "123" })?.[0]).toBe("Check the VIN"); // #456
    expect(missing({ ...ok, pick: "kredo_cartrust" })?.[0]).toBe("Registration required");
    expect(missing({ ...ok, pick: "kredo_cartrust", plate: "ML37YVGP", km: "45 000" })).toBeNull();
  });
  it("only a report the make offers now (#244)", () => {
    expect(missing({ ...ok, pick: "outvin" })?.[0]).toBe("Report required");
    expect(missing({ ...ok, reports: [] })?.[0]).toBe("Report required"); // the make's list hasn't arrived
  });
  it("a lost answer (network, timeout, 408, 5xx) is looked up, a refusal is not (#244)", () => {
    expect(ambiguous({})).toBe(true); // network or timeout: no status
    expect(ambiguous({ status: 408 })).toBe(true);
    expect(ambiguous({ status: 502 })).toBe(true);
    expect(ambiguous({ status: 400 })).toBe(false);
    expect(ambiguous({ status: 404 })).toBe(false);
  });
  it("each press gets its own key in the server's request_id format (#244)", () => {
    const a = newRequestId();
    expect(a).toMatch(/^[A-Za-z0-9-]{8,64}$/);
    expect(newRequestId()).not.toBe(a);
  });
  it("an order the server has shows its real state (#244)", () => {
    expect(outcomeOf({ id: "o1", status: "completed" })).toEqual({ done: "ready" });
    expect(outcomeOf({ id: "o1", status: "pending" })).toEqual({ done: "pending" });
    expect(outcomeOf({ id: "o1", status: "failed", error: "No data" })).toEqual({ failed: "The order failed: No data" });
  });
});
