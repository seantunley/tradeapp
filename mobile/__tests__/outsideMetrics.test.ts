import { expect, test } from "@jest/globals";
import { metrics, needsAttention, type Sale } from "@/src/redesign/outsideMetrics";

const car: Sale = {
  id: "one", vehicle: "Ford Ranger", date: "2026-12-10", amount: 356000,
  contact_id: "buyer", buyer: "Bayview", best: 350000, state: "matched", phase: "matched", sale_reason: "Location",
};

test("counts each sale once, separates disputed sales and ignores unknown covers", () => {
  const items = [car,
    { ...car, id: "two", best: 360000, state: "review", phase: "review", sale_reason: "Faster transaction" },
    { ...car, id: "three", best: null, state: "pending", phase: "failed", contact_id: "second" }];
  const result = metrics({ items, month: "2026-12", current_month: "2026-12", dealer_sales: 6, conversions: 0 });
  expect(result).toMatchObject({ share: "50%", turnover: 1068000, average: 356000, difference: 1000, comparable: 2,
    disputes: 1, attention: 2, confirmed: 1, confirmedValue: 356000, rate: "33%" });
  expect(result.reasons[0]).toEqual(["Location", 2]);
  expect(result.buyers.map(b => b.count)).toEqual([2, 1]);
  expect(items.filter(needsAttention).map(r => r.id)).toEqual(["two", "three"]);
});

test("an empty period has no comparable price or rate", () => {
  expect(metrics({ items: [], dealer_sales: 0, month: "", current_month: "", conversions: 0 }))
    .toMatchObject({ difference: null, average: null, share: "—", rate: "—", turnover: 0 });
});
