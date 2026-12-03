/** Dealer portal redesign (#211), History and VIN reports: statuses, timeframes, the summary, the CSV and the order checks. */
import { describe, expect, it } from "@jest/globals";

import { cell, range, statusOf, toCsv, view } from "@/src/redesign/history/model";
import { ambiguous, missing, reconciled } from "@/src/redesign/vin/model";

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
    expect(ROWS.map(statusOf)).toEqual(["Pending", "Valued", "Deal done", "No valuation", "No deal", "Valued"]);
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
    const v = view(ROWS, "all", "Closed", "", NOW, [M, M]);
    expect(v.counts).toEqual({ All: 5, Pending: 1, Valued: 1, Closed: 2, "No valuation": 1 });
    expect(v.shown.map((r) => r.raw.id)).toEqual(["c", "e"]);
    expect(v.summary).toBe("All time · 5 vehicles submitted · 1 deal done");
    expect(view(ROWS, "all", "All", "bmw", NOW, [M, M]).shown.map((r) => r.raw.id)).toEqual(["b"]);
  });
  it("exports plain values and quotes commas", () => {
    const csv = toCsv(view([{ ...ROWS[1], make_name: "BMW, Inc" }], "all", "All", "", NOW, [M, M]).shown).split("\n");
    expect(csv[1]).toBe(`TA-2,"BMW, Inc X3",,,${ROWS[1].created_at.slice(0, 10)},712000,,Valued`);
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
  it("a lost answer is checked against the list before a retry (#244)", () => {
    expect(ambiguous({})).toBe(true); // network or timeout: no status
    expect(ambiguous({ status: 502 })).toBe(true);
    expect(ambiguous({ status: 400 })).toBe(false);
    const before = [{ id: "o1", vin: "VIN1", report_type: "vin_history" }];
    expect(reconciled(before, before, "VIN1", "vin_history")).toBeNull();
    const after = [{ id: "o2", vin: "VIN1", report_type: "vin_history", status: "pending" }, ...before];
    expect(reconciled(before, after, "vin1", "vin_history")?.id).toBe("o2");
    expect(reconciled(before, after, "VIN1", "outvin")).toBeNull();
  });
});
