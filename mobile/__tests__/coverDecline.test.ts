/** #442 and the review of #443: a cover the owner can no longer act on (declined, closed, expired by status or by its
 *  time before the sweep) is never the one marked Highest nor offered as a buyer; a picked buyer that stops being
 *  offered is never silently swapped for another, and nothing can be saved until the owner chooses again. */
import { describe, expect, test } from "@jest/globals";

import { bestCoverId, buyerOptions, EMPTY_DRAFT, isOpen, resolveDraft, type Cover } from "@/src/redesign/vehicle/model";

const NOW = Date.parse("2026-12-07T12:00:00Z");
const covers: Cover[] = [
  { id: "c1", price_zar: 150000, status: "declined", agent_name: "Declined Dealer" },
  { id: "c0", price_zar: 140000, status: "active", agent_name: "Lapsed Dealer", expires_at: "2026-12-07T11:00:00Z" },
  { id: "c2", price_zar: 120000, status: "active", agent_name: "Open Dealer", expires_at: "2026-12-20T00:00:00Z" },
  { id: "c3", price_zar: 100000, status: "expired", agent_name: "Late Dealer" },
  { id: "c4", price_zar: 90000, status: "closed", agent_name: "Closed Dealer" },
];

describe("declined and closed covers", () => {
  test("only an open cover is open: declined, closed, expired, or past its time before the sweep are not", () => {
    expect(covers.filter((c) => isOpen(c, NOW)).map((c) => c.id)).toEqual(["c2"]);
  });

  test("the highest is the highest open cover", () => {
    expect(bestCoverId(covers, NOW)).toBe("c2");
    expect(bestCoverId([covers[0], covers[3]], NOW)).toBeNull();
  });

  test("only open covers are offered as the buyer", () => {
    expect(buyerOptions(covers, NOW).map((o) => o.key)).toEqual(["c2", "outside", "stock"]);
  });

  test("a picked buyer that stops being offered is never swapped, and its price isn't kept", () => {
    const before = buyerOptions(covers, NOW);
    const draft = { ...EMPTY_DRAFT, outcome: "done" as const, buyer: "c2", final: 125000 };
    expect(resolveDraft(draft, before)).toMatchObject({ stale: false, final: 125000, canSave: true });
    const after = buyerOptions(covers.map((c) => (c.id === "c2" ? { ...c, status: "declined" } : c)), NOW);
    expect(resolveDraft(draft, after)).toMatchObject({ chosen: null, stale: true, final: null, canSave: false });
  });

  test("the same cover re-priced since it was chosen must be confirmed again", () => {
    const options = buyerOptions([{ ...covers[2], updated_at: "2026-12-07T11:00:00Z" }], NOW);
    const chosenThen = { ...EMPTY_DRAFT, outcome: "done" as const, buyer: "c2", final: 118000, version: "2026-12-06T09:00:00Z" };
    expect(resolveDraft(chosenThen, options)).toMatchObject({ chosen: null, stale: true, final: null, canSave: false });
    const chosenNow = { ...chosenThen, version: "2026-12-07T11:00:00Z" };
    expect(resolveDraft(chosenNow, options)).toMatchObject({ stale: false, final: 118000, canSave: true });
  });

  test("with nothing picked, the highest open cover is the default", () => {
    const r = resolveDraft({ ...EMPTY_DRAFT, outcome: "done" }, buyerOptions(covers, NOW));
    expect(r.chosen?.key).toBe("c2");
    expect(r.final).toBe(120000);
  });
});
