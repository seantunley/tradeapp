/** #442: a cover the owner declined is never the one marked Highest, and never offered as a buyer. */
import { describe, expect, test } from "@jest/globals";

import { bestCoverId, buyerOptions, type Cover } from "@/src/redesign/vehicle/model";

const covers: Cover[] = [
  { id: "c1", price_zar: 150000, status: "declined", agent_name: "Declined Dealer" },
  { id: "c2", price_zar: 120000, status: "active", agent_name: "Open Dealer" },
  { id: "c3", price_zar: 100000, status: "expired", agent_name: "Late Dealer" },
];

describe("declined covers", () => {
  test("the highest is the highest the owner hasn't declined", () => {
    expect(bestCoverId(covers)).toBe("c2");
    expect(bestCoverId([covers[0]])).toBeNull();
  });

  test("a declined or expired cover is never offered as the buyer", () => {
    const keys = buyerOptions(covers).map((o) => o.key);
    expect(keys).toEqual(["c2", "outside", "stock"]);
  });
});
