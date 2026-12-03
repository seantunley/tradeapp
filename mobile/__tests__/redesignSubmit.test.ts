/** Dealer portal redesign (#211), Submit: the condition pills, display formats and the catalogue's pick rule. */
import { describe, expect, it, jest } from "@jest/globals";

jest.mock("@/src/api", () => ({ apiFetch: jest.fn() }));
// eslint-disable-next-line import/first
import { grouped, monthYear, PILL_SCORE, pillOf, PRESET } from "@/src/redesign/submit/model";
// eslint-disable-next-line import/first
import { settleAfter } from "@/src/redesign/submit/useCatalogue";

const empty = { year_of_production: null, make: null, model: null, derivative: null, fuel_type: null, transmission: null };

describe("condition pills", () => {
  it("store 3/6/9 and read back as the same pill", () => {
    for (const p of ["Poor", "Fair", "Good"] as const) expect(pillOf(PILL_SCORE[p])).toBe(p);
    expect(pillOf(1)).toBe("Poor");
    expect(pillOf(10)).toBe("Good");
    expect(pillOf(null)).toBeNull();
  });
  it("every Overall word pre-sets all four areas", () => {
    for (const pills of Object.values(PRESET)) expect(pills).toHaveLength(4);
  });
});

describe("formats", () => {
  it("groups digits with spaces and reads a disc expiry", () => {
    expect(grouped("86,000")).toBe("86 000");
    expect(grouped("")).toBe("");
    expect(monthYear("2027-03-31")).toBe("03 / 2027");
    expect(monthYear(null)).toBe("");
  });
});

describe("catalogue pick", () => {
  it("fills a later field left with one answer", () => {
    const vals = { ...empty, year_of_production: 2019, make: "Toyota", model: "Hilux", derivative: "2.8 GD-6 Raider" };
    expect(settleAfter(3, vals, { fuel_types: ["Diesel"], transmissions: ["Manual"] })).toEqual({ fuel_type: "Diesel", transmission: "Manual" });
  });
  it("clears a field the pick rules out, and everything after it", () => {
    const vals = { ...empty, year_of_production: 2019, make: "VW", model: "Hilux", derivative: "2.8", fuel_type: "Diesel" };
    expect(settleAfter(1, vals, { models: ["Polo"], derivatives: ["2.8"], fuel_types: ["Diesel"] }))
      .toEqual({ model: null, derivative: null, fuel_type: null });
  });
  it("keeps a disc's make when the year is picked after it", () => {
    const vals = { ...empty, year_of_production: 2019, make: "Toyota" };
    expect(settleAfter(0, vals, { makes: ["BMW", "Toyota"], models: ["Hilux", "Corolla"] })).toEqual({});
  });
});
