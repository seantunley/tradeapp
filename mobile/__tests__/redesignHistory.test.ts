/** Dealer portal redesign (#211), History and VIN reports: statuses, timeframes, the summary, the CSV and the order checks. */
import { describe, expect, it } from "@jest/globals";

import { cell, range, statusOf, toCsv, view } from "@/src/redesign/history/model";
import { ambiguous, missing, newRequestId, outcomeOf } from "@/src/redesign/vin/model";

const NOW = new Date(2026, 11, 3); // 3 December 2026
const M = 2026 * 12 + 11;
const at = (y: number, m: number, d: number) => new Date(y, m, d, 12).toISOString();
const ROWS = [
  { id: "a", reference: "TA-1", status: "pending", created_at: at(2026, 11, 3), make_name: "Suzuki", model_name: "Swift" },
  { id: "b", reference: "TA-2", status: "priced", price: 712000, created_at: at(2026, 11, 1), make_name: "BMW", model_name: "X3" },
  { id: "c", reference: "TA-3", status: "priced", deal: { done: true }, created_at: at(2026, 10, 20), make_name: "Toyota" },
  { id: "d", reference: "TA-4", status: "declined", created_at: at(2026, 9, 2), make_name: "Kia" },
  { id: "e", reference: "TA-5", status: "priced", deal: { done: false }, created_at: at(2025, 10, 2), make_name: "Ford" },
  { id: "f", reference: "TA-6", status: "priced", retracted: true, created_at: at(2026, 11, 2), make_name: "VW" },
];

describe("history", () => {
  it("maps statuses onto the design's", () => {
    expect(ROWS.map(statusOf)).toEqual(["Awaiting valuation", "Ready to sell", "Deal done", "No valuation", "No deal", "Ready to sell"]);
  });
  it("names the timeframes", () => {
    expect(range("this", NOW, [M, M]).label).toBe("December 2026");
    expect(range("last", NOW, [M, M]).label).toBe("November 2026");
    expect(range("3m", NOW, [M, M]).label).toBe("Oct – Dec 2026");
    expect(range("custom", NOW, [M, M - 13]).label).toBe("Nov 2025 – Dec 2026");
  });
  it("counts this month, newest first, without retracted cars", () => {
    const v = view(ROWS, "this", "All", "", NOW, [M, M]);
    expect(v.shown.map((r) => r.raw.id)).toEqual(["a", "b"]);
    expect(v.summary).toBe("December 2026 · 2 vehicles submitted · 0 deals done");
  });
  it("chips, counts and search over all time", () => {
    const v = view(ROWS, "all", "Deal done", "", NOW, [M, M]);
    expect(v.counts).toEqual({ All: 5, "Ready to sell": 1, "Awaiting valuation": 1, "Deal done": 1, "No deal": 1, "No valuation": 1 });
    expect(v.shown.map((r) => r.raw.id)).toEqual(["c"]);
    expect(v.summary).toBe("All time · 5 vehicles submitted · 1 deal done");
    expect(view(ROWS, "all", "All", "bmw", NOW, [M, M]).shown.map((r) => r.raw.id)).toEqual(["b"]);
  });
  it("lists the covers given in the timeframe, newest first, and counts them in the summary", () => {
    const given = [
      { id: "g1", reference: "TA-9", my_cover: { price_zar: 280000, status: "declined", created_at: at(2026, 11, 2) } },
      { id: "g2", reference: "TA-8", my_cover: { price_zar: 490000, created_at: at(2026, 11, 3) } },
      { id: "g3", reference: "TA-7", my_cover: { price_zar: 100000, status: "accepted", created_at: at(2026, 9, 3) } },
    ];
    const v = view(ROWS, "this", "All", "", NOW, [M, M], given);
    expect(v.covers?.map((g) => [g.raw.id, g.result, g.amount])).toEqual([["g2", "Open", 490000], ["g1", "Declined by the dealer", 280000]]);
    expect(v.summary).toBe("December 2026 · 2 vehicles submitted · 0 deals done · 2 covers given");
    expect(view(ROWS, "all", "All", "", NOW, [M, M], given).covers?.[2].result).toBe("Accepted");
    expect(view(ROWS, "this", "All", "", NOW, [M, M]).covers).toBeNull(); // not a cover agent: no covers line
  });
  it("exports plain values and quotes commas", () => {
    const csv = toCsv(view([{ ...ROWS[1], make_name: "BMW, Inc" }], "all", "All", "", NOW, [M, M]).shown).split("\n");
    expect(csv[1]).toBe(`TA-2,"BMW, Inc X3",,,${ROWS[1].created_at.slice(0, 10)},712000,,Ready to sell`);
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
    const csv = toCsv(view([{ ...ROWS[1], make_name: "=cmd|' /C calc'!A0" }], "all", "All", "", NOW, [M, M]).shown).split("\n");
    expect(csv[1].split(",")[1]).toBe("'=cmd|' /C calc'!A0 X3");
  });
});

describe("VIN report order checks", () => {
  const reports = [{ id: "vin_history", label: "Accident & Claim History", blurb: "" }, { id: "kredo_cartrust", label: "NaTIS", blurb: "" }];
  const ok = { vin: "AHTKB3CD702614573", make: "Toyota", pick: "vin_history", plate: "", km: "", reports };
  it("needs a VIN, make and report; the ownership report also a plate and mileage", () => {
    expect(missing(ok)).toBeNull();
    expect(missing({ ...ok, vin: "123" })?.[0]).toBe("VIN required");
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
