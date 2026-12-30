/** #442 and the review of #443: a cover the owner can no longer act on (declined, closed, accepted, or expired by the
 *  old sweep) is never the one marked Highest nor offered as a buyer; a picked buyer that stops being
 *  offered is never silently swapped for another, and nothing can be saved until the owner chooses again. */
import { describe, expect, test } from "@jest/globals";

import { bestCoverId, buyerOptions, EMPTY_DRAFT, isOpen, resolveDraft, type Cover } from "@/src/redesign/vehicle/model";

const covers: Cover[] = [
  { id: "c1", price_zar: 150000, status: "declined", agent_name: "Declined Dealer" },
  { id: "c0", price_zar: 140000, status: "accepted", agent_name: "Accepted Dealer" },
  { id: "c2", price_zar: 120000, status: "active", agent_name: "Open Dealer", updated_at: "2026-11-01T09:00:00Z" },
  { id: "c3", price_zar: 100000, status: "expired", agent_name: "Late Dealer" },
  { id: "c4", price_zar: 90000, status: "closed", agent_name: "Closed Dealer" },
];

describe("declined and closed covers", () => {
  test("only an active cover is open, however old: covers have no timer (#454)", () => {
    expect(covers.filter(isOpen).map((c) => c.id)).toEqual(["c2"]);
  });

  test("the highest is the highest open cover", () => {
    expect(bestCoverId(covers)).toBe("c2");
    expect(bestCoverId([covers[0], covers[3]])).toBeNull();
  });

  test("only open covers are offered as the buyer", () => {
    expect(buyerOptions(covers).map((o) => o.key)).toEqual(["c2", "outside", "stock"]);
  });

  test("after Change outcome, the covers an outcome closed can be chosen again, but no other (#1616)", () => {
    const more: Cover[] = [...covers, { id: "c5", price_zar: 80000, status: "closed", closed_reason: "account removed" },
      { id: "c6", price_zar: 70000, status: "closed", closed_reason: "outcome", account_removed: true }];
    expect(buyerOptions(more, true).map((o) => o.key)).toEqual(["c0", "c2", "c4", "outside", "stock"]);
  });

  test("a picked buyer that stops being offered is never swapped, and its price isn't kept", () => {
    const before = buyerOptions(covers);
    const draft = { ...EMPTY_DRAFT, outcome: "done" as const, buyer: "c2", version: covers[2].updated_at, final: 125000 };
    expect(resolveDraft(draft, before)).toMatchObject({ stale: false, final: 125000, canSave: true });
    const after = buyerOptions(covers.map((c) => (c.id === "c2" ? { ...c, status: "declined" } : c)));
    expect(resolveDraft(draft, after)).toMatchObject({ chosen: null, stale: true, final: null, canSave: false });
  });

  test("the same cover re-priced since it was chosen must be confirmed again", () => {
    const options = buyerOptions([{ ...covers[2], updated_at: "2026-12-07T11:00:00Z" }]);
    const chosenThen = { ...EMPTY_DRAFT, outcome: "done" as const, buyer: "c2", final: 118000, version: "2026-12-06T09:00:00Z" };
    expect(resolveDraft(chosenThen, options)).toMatchObject({ chosen: null, stale: true, final: null, canSave: false });
    const chosenNow = { ...chosenThen, version: "2026-12-07T11:00:00Z" };
    expect(resolveDraft(chosenNow, options)).toMatchObject({ stale: false, final: 118000, canSave: true });
  });

  test("with nothing picked, nobody is chosen: Deal done records who covered it (owner, 9 Dec 2026, #683)", () => {
    const r = resolveDraft({ ...EMPTY_DRAFT, outcome: "done" }, buyerOptions(covers));
    expect(r.chosen).toBeNull();
    expect(r.canSave).toBe(false);
    const picked = resolveDraft({ ...EMPTY_DRAFT, outcome: "done", buyer: "c2", version: covers[2].updated_at }, buyerOptions(covers));
    expect(picked.chosen?.key).toBe("c2"); // the highest open cover, once chosen
    expect(picked.final).toBe(120000);
  });
});
