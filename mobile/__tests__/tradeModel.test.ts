/** Trade-flow redesign, step 2: the vehicle detail's rules (docs/design/README.md "Domain rules" and "Validation"). */
import { describe, expect, test } from "@jest/globals";
import {
  ago, buyerOptions, canSave, chosenBuyer, delta, EMPTY_DRAFT, finalPrice, outcomeSummary, rankCovers, saveLabel,
  stageOf, statusTrack, toPatch, validLine,
} from "@/src/features/vehicle/trade/tradeModel";

const covers = [
  { id: "c2", price_zar: 331500, created_at: "2026-12-03T05:00:00Z", agent_name: "Annelie van Wyk", agent_dealership_name: "CMH Toyota" },
  { id: "c1", price_zar: 338000, created_at: "2026-12-03T08:00:00Z", agent_name: "Sipho Ndlovu", agent_dealership_name: "McCarthy Toyota" },
];
const NOW = Date.parse("2026-12-03T10:00:00Z");
/** en-ZA groups thousands with a no-break space; compare with plain spaces. */
const sp = (x: string | undefined) => x?.replace(/\s/g, " ");

describe("stages", () => {
  test("follow the README: await, decide, done, nodeal", () => {
    expect(stageOf({ status: "pending" }, null)).toBe("await");
    expect(stageOf({ status: "priced" }, null)).toBe("decide");
    expect(stageOf({ status: "declined" }, null)).toBe("decide");
    expect(stageOf({ status: "priced" }, true)).toBe("done");
    expect(stageOf({ status: "priced" }, false)).toBe("nodeal");
  });

  test("the status track fills as the car moves on", () => {
    const t = statusTrack({ status: "priced", created_at: "2026-12-01T08:00:00Z", priced_at: "2026-12-01T12:00:00Z" }, 2, "decide");
    expect(t.map((x) => x.done)).toEqual([true, true, true, false]);
    expect(t[2].detail).toBe("2 received");
  });
});

describe("covers", () => {
  test("rank highest first, against the valuation (TradeAPP is never a buyer)", () => {
    expect(rankCovers(covers as any).map((c) => c.id)).toEqual(["c1", "c2"]);
    expect(sp(delta(338000, 330000))).toBe("+R 8 000 vs valuation");
    expect(sp(delta(322000, 330000))).toBe("−R 8 000 vs valuation");
    expect(delta(322000, null)).toBe("No TradeAPP valuation");
    expect(buyerOptions(covers as any).map((o) => o.key)).toEqual(["c1", "c2", "other", "stock"]);
  });

  test("say how long ago they came in", () => {
    expect(ago("2026-12-03T09:20:00Z", NOW)).toBe("40 min ago");
    expect(ago("2026-12-03T08:00:00Z", NOW)).toBe("2h ago");
    expect(ago("2026-12-02T08:00:00Z", NOW)).toBe("Yesterday");
    expect(ago("2026-11-29T08:00:00Z", NOW)).toBe("4 days ago");
  });
});

test("the valuation's validity line", () => {
  expect(validLine({ status: "priced", created_at: "2026-11-27T10:00:00Z" }, NOW)).toBe("Valuation valid 24 more days");
  expect(validLine({ status: "priced", created_at: "2026-10-01T10:00:00Z" }, NOW)).toBe("Valuation has expired");
  expect(validLine({ status: "declined" }, NOW)).toBe("TradeAPP could not value this vehicle");
  expect(validLine({ status: "pending" }, NOW)).toBe("TradeAPP is still valuing it");
});

describe("the outcome draft", () => {
  const options = buyerOptions(covers as any);

  test("defaults to the highest cover and its price; save needs a buyer and price, or a reason", () => {
    const done = { ...EMPTY_DRAFT, outcome: "done" as const };
    const chosen = chosenBuyer(done, options);
    expect(chosen.key).toBe("c1");
    expect(finalPrice(done, chosen)).toBe(338000);
    expect(canSave(done, 338000)).toBe(true);
    expect(saveLabel(done, chosen)).toBe("Save: sold to Sipho Ndlovu");
    expect(canSave(EMPTY_DRAFT, null)).toBe(false);
    const stock = { ...done, buyer: "stock" };
    expect(finalPrice(stock, chosenBuyer(stock, options))).toBeNull();   // no price yet: can't save
    expect(canSave(stock, null)).toBe(false);
    expect(canSave({ ...EMPTY_DRAFT, outcome: "nodeal" }, null)).toBe(false);
    expect(canSave({ ...EMPTY_DRAFT, outcome: "nodeal", reason: "Covers too low" }, null)).toBe(true);
  });

  test("becomes the deal endpoint's body", () => {
    const done = { ...EMPTY_DRAFT, outcome: "done" as const, buyer: "c2", final: 330000 };
    expect(toPatch(done, chosenBuyer(done, options), 330000)).toEqual(
      { done: true, buyer: { kind: "cover", cover_id: "c2" }, final_price_zar: 330000 });
    const other = { ...done, buyer: "other" };
    expect(toPatch(other, chosenBuyer(other, options), 300000)).toEqual(
      { done: true, buyer: { kind: "other" }, final_price_zar: 300000 });
    expect(toPatch({ ...EMPTY_DRAFT, outcome: "nodeal", reason: "Other" }, options[0], null)).toEqual(
      { done: false, no_deal_reason: "Other" });
  });

  test("a saved outcome reads back", () => {
    const done = outcomeSummary({ final_price_zar: 335000, buyer: { kind: "cover", name: "Sipho Ndlovu", dealership: "McCarthy Toyota" } }, true);
    expect(sp(done?.title)).toBe("Deal done · R 335 000");
    expect(done?.sub).toBe("Sold to Sipho Ndlovu · McCarthy Toyota");
    expect(outcomeSummary({ buyer: { kind: "stock" } }, true)?.sub).toBe("Kept for my stock");
    expect(outcomeSummary({ no_deal_reason: "Covers too low" }, false)).toEqual({ title: "No deal", sub: "Covers too low" });
    expect(outcomeSummary(null, null)).toBeNull();
  });
});
