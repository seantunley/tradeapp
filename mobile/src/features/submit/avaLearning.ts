import { isDetail, isOtherPart, otherParts, PANELS, photoSlots, type MarkedPanel, type OtherSection } from "./options";

// Compare categories rather than numbered Other slots, which change from car to car.
const category = (id: string) => isOtherPart(id) ? id.split("_other")[0] + "_other" : id;
export const destinations = PANELS.map(([id]) => id).filter(id => !isDetail(id) && category(id) === id);
export type Correction = { panel: string; other: string };

function eligible(m: MarkedPanel) {
  return m.state === "Other" && !isDetail(m.panel) && !m.additional_states?.length && !m.note &&
    m.tread_mm == null && m.microns == null && m.other && /^[a-zA-Z][a-zA-Z /'-]{2,59}$/.test(m.other) &&
    m.other.trim().length >= 3;
}

/** Never send a transcript, amount, photo or pre-existing manual entry. */
export function correctionItems(before: MarkedPanel[], after: MarkedPanel[]): Correction[] {
  const prior = new Set(before.map(m => m.panel));
  return after.filter(m => !prior.has(m.panel) && eligible(m)).map(m => ({ panel: m.panel, other: m.other! }));
}

/** A suggestion is advisory. Recheck the current form when the dealer explicitly applies it. */
export function moveItem(marks: MarkedPanel[], photos: Record<string, string>, item: Correction, target: string) {
  const prior = marks.find(m => m.panel === item.panel);
  const hasPhoto = (id: string) => photoSlots(id).some(key => photos[key]);
  if (!prior || prior.other !== item.other || !eligible(prior) || hasPhoto(prior.panel) ||
      !destinations.includes(target) || category(prior.panel) === target) return marks;
  const choices = isOtherPart(target) ? otherParts(target.split("_")[0] as OtherSection) : [target];
  const panel = choices.find(id => !marks.some(m => m.panel === id) && !hasPhoto(id));
  return panel ? marks.map(m => m === prior ? { ...m, panel } : m) : marks;
}
