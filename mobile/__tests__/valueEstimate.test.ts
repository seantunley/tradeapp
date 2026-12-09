/** #704: with no TransUnion trade and retail, the server's estimate (by M&M code, year and model) stands in, flagged,
 *  so every screen labels it as an estimate and never as TransUnion's value. */
import { describe, expect, it } from "@jest/globals";

import {
  carValues, ESTIMATE_LINE, ESTIMATE_LINE_UNASKED, ESTIMATE_TAG, estimateLine, tuFigures, valueLabel,
} from "@/src/features/vehicle/tuAnswer";
import { rand } from "@/src/redesign/format";
import { coverHint } from "@/src/redesign/give/useCarDetail";
import { marketLine } from "@/src/redesign/vehicle/model";

const EST = { trade: 617000, retail: 729784.89, mm_code: "5020560", year: 2025 };
const NO_MATCH = { at: "2026-12-09T08:29:14Z", result_code: "MSG039", trade: null, retail: null, list_price: null, key: "k2" };

describe("the estimate stands in only without TransUnion values", () => {
  it("is used, flagged, when TransUnion answered without a price", () => {
    const f = tuFigures({ tu_values_attempt: NO_MATCH, value_estimate: EST }, rand);
    expect(f).toMatchObject({ trade: 617000, retail: 729784.89, estimate: true });
  });

  it("is used when TransUnion was never asked (a covering dealer's list row)", () => {
    expect(carValues({ value_estimate: EST })).toEqual({ trade: 617000, retail: 729784.89, estimate: true, answered: true });
  });

  it("never replaces TransUnion's own values", () => {
    expect(carValues({ tu_values_trade: 600000, tu_values_retail: 700000, value_estimate: EST }))
      .toEqual({ trade: 600000, retail: 700000, estimate: false, answered: true });
    expect(carValues({ tu_values_trade: 600000, value_estimate: EST }).estimate).toBe(false);
  });

  it("treats a zero or endless TransUnion figure as no value, as the server and the report do", () => {
    for (const v of [0, Infinity, NaN, -1]) {
      expect(carValues({ tu_values_trade: v, tu_values_retail: v, value_estimate: EST })).toMatchObject({ trade: 617000, estimate: true });
    }
  });

  it("knows whether TransUnion was asked, for the wording", () => {
    expect(carValues({ value_estimate: { ...EST, answered: false } }).answered).toBe(false);
    expect(carValues({ value_estimate: EST }).answered).toBe(true); // an older server: worded as asked
    expect(estimateLine(false)).toBe(ESTIMATE_LINE_UNASKED);
    expect(ESTIMATE_LINE_UNASKED).not.toMatch(/couldn't value/);
    expect(estimateLine(true)).toBe(ESTIMATE_LINE);
  });

  it("is ignored when it carries no figure", () => {
    expect(carValues({ value_estimate: { trade: null, retail: null } })).toEqual({ trade: null, retail: null, estimate: false, answered: true });
    expect(carValues(null)).toEqual({ trade: null, retail: null, estimate: false, answered: true });
  });
});

describe("its words", () => {
  it("says estimate and never TransUnion's value, and never names the supplier", () => {
    expect(valueLabel("trade", true)).toBe("Estimated trade");
    expect(valueLabel("retail", true)).toBe("Estimated retail");
    expect(valueLabel("trade", false)).toBe("Trade value");
    expect(ESTIMATE_TAG).toBe("Estimate · not TransUnion's value");
    expect(ESTIMATE_LINE).toMatch(/based on the M&M code, year and model only/);
    for (const t of [ESTIMATE_TAG, ESTIMATE_LINE]) expect(t).not.toMatch(/Kredo|guide|\bAI\b/i);
  });

  it("the cover hint and the market line say estimated", () => {
    expect(coverHint(650000, 617000, 729784, true)).toBe("Above the estimated trade value");
    expect(coverHint(617000, 617000, 729784, true)).toBe("Close to the estimated trade value");
    expect(coverHint(800000, 617000, 729784, true)).toBe("Above the estimated retail. Double-check.");
    expect(coverHint(617000, 617000, 729784)).toBe("Close to the trade value");
    expect(marketLine({ value_estimate: EST })).toBe(`estimated trade ${rand(617000)} · estimated retail ${rand(729784.89)}`);
  });
});
