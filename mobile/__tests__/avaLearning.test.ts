import { expect, it } from "@jest/globals";
import { correctionItems, moveItem } from "@/src/features/submit/avaLearning";
import type { MarkedPanel } from "@/src/features/submit/options";

const item = { panel: "body_other_3", other: "Front badge missing" };
const badge: MarkedPanel = { ...item, state: "Other", recon_zar: 950, microns: null };
const manual: MarkedPanel = { ...badge, panel: "interior_other", other: "Trim broken" };

it("offers only fresh short descriptions, never prices, reminders, readings or prior entries", () => {
  expect(correctionItems([manual], [
    manual, badge, { ...badge, panel: "body_other_4", other: "Check description 1" },
    { ...badge, panel: "boot", microns: 120 }, { ...badge, panel: "detail_other" },
    { ...badge, panel: "right_front_door", additional_states: ["Dents"] },
  ])).toEqual([item]);
});

it("moves an approved item once, retaining the latest price and every other mark", () => {
  const latest = { ...badge, recon_zar: 1000 };
  expect(moveItem([manual, latest], {}, item, "bonnet")).toEqual([manual, { ...latest, panel: "bonnet" }]);
  expect(moveItem([manual, badge], { interior_other_2: "photo" }, item, "interior_other"))
    .toEqual([manual, { ...badge, panel: "interior_other_3" }]);
});

it("refuses stale, mixed, photographed, occupied or invalid moves", () => {
  const marks = [manual, badge, { ...badge, panel: "boot" }];
  for (const target of ["boot", "body_other", "body_other_3", "__proto__", "detail_valet"]) {
    expect(moveItem(marks, {}, item, target)).toBe(marks);
  }
  expect(moveItem(marks, { body_other_3__2: "photo" }, item, "bonnet")).toBe(marks);
  expect(moveItem(marks, { bonnet__3: "photo" }, item, "bonnet")).toBe(marks);
  expect(moveItem(marks, {}, { ...item, other: "Other badge" }, "bonnet")).toBe(marks);
  const mixed = [{ ...badge, additional_states: ["Dents"] }];
  expect(moveItem(mixed, {}, item, "bonnet")).toBe(mixed);
});
