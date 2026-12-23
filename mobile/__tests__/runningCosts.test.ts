import { readFileSync } from "fs";
import { join } from "path";
import { expect, it } from "@jest/globals";
import { type CostBook, evidence, sast, subtotal, tasks, csv } from "../src/features/operations/costs/model";

const book = {
  preferences: {
    fx: 18,
    subscription: 20,
    production_model: "gpt-5.2",
    volume: 1,
    extras: [],
  },
  total: 80,
  trial: 7,
  missing: 0,
  days: 30,
  month: "2026-12",
  history: {},
  rows: [
    {
      key: "neon",
      plan: "Launch",
      state: "ok",
      manual: false,
      usd: 60,
      data: { projects: [] },
    },
  ],
  ai: { monthly: 4, production: 12, missing: 0, groups: [] },
} as unknown as CostBook;

it("replaces both development amounts when modelling production", () => {
  expect(subtotal(book, false, false).total).toBe(104);
  expect(subtotal(book, true, false).total).toBe(92);
  expect(subtotal(book, true, true).total).toBe(99);
});
it("flags missing usage instead of treating it as measured zero", () => {
  expect(subtotal({ ...book, ai: { ...book.ai, production: null }, trial: null }, true, true).missing).toBe(2);
  expect(subtotal({ ...book, ai: { ...book.ai, monthly: 0 } }, false, false).missing).toBe(0);
});
it("adds paid supplier calls, scales them with production volume and flags a missing price", () => {
  const row = { key: "tu_value", answered: 20, failed: 3, zar: 10, spent: 10, monthly: 62 };
  const sms = { key: "sms", answered: 4, failed: 0, zar: null, spent: null, monthly: null };
  const suppliers = { rows: [row, sms], from: "2026-12-10", spent: 10, monthly: 62, unpriced: 1 };
  const b = { ...book, preferences: { ...book.preferences, volume: 2 }, suppliers } as unknown as CostBook;
  expect(subtotal(b, false, false)).toMatchObject({ total: 166, missing: 1, missingSuppliers: true });
  expect(subtotal(b, true, false).total).toBe(216);
  expect(csv(b, false, false)).toContain('"TransUnion values","20","3","10","10","62"');
  expect(csv(b, false, false)).toContain('"SMS messages","4","0","","",""');
  expect(subtotal(book, false, false)).toMatchObject({ suppliers: 0, missingSuppliers: false }); // an older server
});
it("says there is no figure yet instead of showing zero", () => {
  const empty = {
    ...book,
    total: 0,
    trial: null,
    preferences: { ...book.preferences, subscription: null },
    rows: [{ ...book.rows[0], usd: null, state: "failed" }],
    ai: { ...book.ai, monthly: null, production: null },
  } as CostBook;
  expect(subtotal(empty, false, false).unpriced).toBe(true);
  expect(subtotal(book, false, false).unpriced).toBe(false);
  expect(subtotal({ ...empty, rows: [{ ...empty.rows[0], usd: 0 }] }, false, false).unpriced).toBe(false); // confirmed zero
  expect(subtotal({ ...empty, trial: 3 }, false, true).unpriced).toBe(false);
});
it("keeps the evidence of a reading whose last check failed, and names every measured task", () => {
  const row = { ...book.rows[0], state: "kept" as const };
  expect(evidence(row)).toContain("compute hours");
  expect(evidence({ ...row, state: "failed" })).toBe("Reading failed or incomplete");
  expect(sast("2026-12-31T22:10:00+00:00")).toBe("1 Jan 00:10");
  expect(sast(null)).toBe("an unknown time");
  const server = readFileSync(join(__dirname, "../../backend/core/running_costs/tokens.py"), "utf8");
  const purposes = [...server.slice(server.indexOf("PURPOSES = ("), server.indexOf("SEARCH_USD")).matchAll(/"([a-z_]+)"/g)];
  expect(purposes.length).toBeGreaterThan(5);
  expect(purposes.map((m) => m[1]).filter((key) => !tasks[key])).toEqual([]);
});
it("exports the selected scope and neutralises spreadsheet formulas", () => {
  const output = csv(
    { ...book, preferences: { ...book.preferences, extras: [{ name: "=ERR()", usd: 0 }] } },
    true,
    true,
  );
  expect(output).toContain("'=ERR()");
  expect(output).toContain("Railway trial");
  expect(output).toContain('"99"');
  expect(output).not.toContain("AI subscription");
});
