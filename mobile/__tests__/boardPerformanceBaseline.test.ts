import { describe, expect, it } from "@jest/globals";
import { card, counts, pick, FILTERS } from "@/src/redesign/submissions/board";

describe("representative 1000-row derived-state baseline", () => {
  it("reports a comparable synthetic CPU sample without a flaky wall-time gate", () => {
    const now = Date.parse("2026-12-09T12:00:00Z");
    const cards = Array.from({ length: 1000 }, (_, i) => card({
      id: "synthetic-" + i, reference: "TA-" + i,
      status: i % 5 === 0 ? "pending" : i % 5 === 1 ? "declined" : "priced",
      make_name: i % 2 ? "Ford" : "Toyota", model_name: "Vehicle",
      created_at: "2026-12-01T12:00:00Z", mileage: 80000,
      ...(i % 5 === 2 ? { deal: { done: true } } : i % 5 === 3 ? { deal: { done: false } } : {}),
    }, now));
    const before = () => Object.fromEntries(FILTERS.map(({ key }) => [key, pick(cards, key, "").length]));
    const after = () => counts(cards);
    expect(after()).toEqual(before());
    const timer = () => globalThis.performance?.now() ?? Date.now();
    const sample = (fn: () => unknown) => {
      const times = [];
      for (let i = 0; i < 50; i++) {
        const start = timer();
        for (let j = 0; j < 20; j++) fn();
        times.push((timer() - start) / 20);
      }
      times.sort((a, b) => a - b);
      return { n: times.length, p50_ms: times[24], p95_ms: times[47] };
    };
    before(); after();
    console.info("PERF_SYNTHETIC_BOARD_COUNTS", JSON.stringify({ rows: cards.length, repeated_filter: sample(before), single_pass: sample(after) }));
  });
});
