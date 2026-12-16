import { expect, it } from "@jest/globals";
import { type CostBook, subtotal, csv, dailyForecast } from "../src/features/operations/costs/model";

const book = {
  preferences: {
    fx: 18,
    subscription: 20,
    production_model: "gpt-5.2",
    extras: [],
    pro_fee: 20,
    pro_credit: 20,
  },
  total: 80,
  trial: 7,
  missing: 0,
  days: 30,
  month: "2026-12",
  history: {},
  rows: [
    {
      key: "vercel",
      plan: "Pro",
      state: "ok",
      manual: false,
      usd: 60,
      data: { days: [{ date: "2026-12-01", project: 2, team: 4, build: 1, minutes: 20 }] },
    },
  ],
  ai: { monthly: 4, production: 12, missing: 0, groups: [] },
} as unknown as CostBook;

it("replaces both development amounts when modelling production", () => {
  expect(subtotal(book, false, false).total).toBe(104);
  expect(subtotal(book, true, false).total).toBe(92);
  expect(subtotal(book, true, true).total).toBe(99);
  expect(dailyForecast(book, 0.5)).toBeCloseTo(45);
});
it("flags missing usage instead of treating it as measured zero", () => {
  expect(subtotal({ ...book, ai: { ...book.ai, production: null }, trial: null }, true, true).missing).toBe(2);
  expect(subtotal({ ...book, ai: { ...book.ai, monthly: 0 } }, false, false).missing).toBe(0);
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
