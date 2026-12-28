/** What a look at the car gives (condition, service history and plans, damage and recon), as the server takes it: part of
 *  a new car's submission, and on its own for a car loaded unseen and completed after its deal (#1533). */
import { MAX_RECON_PHOTOS, photosOfMarkedPanels, RECON_CATEGORIES, type MarkedPanel, type ReconCategory } from "@/src/features/submit/options";
import type { useSubmitFields } from "@/src/features/submit/hooks/useSubmitFields";
import type { WarrantyStatus } from "@/src/features/submit/submitTypes";
import { formatMoneyInput } from "@/src/utils/format";
import { reconSlot } from "@/src/utils/photoUploads";

type Fields = Pick<ReturnType<typeof useSubmitFields>, "mechanicalRating" | "cosmeticRating" | "interiorRating" | "historyRating"
  | "serviceHistory" | "lastServiceDate" | "lastServiceMileage" | "serviceRecord" | "paintEvidence" | "paintQuality" | "accidentDamage"
  | "accidentTypes" | "reconItems" | "factoryWarrantyStatus" | "maintenancePlanStatus" | "servicePlanStatus"
  | "overallCondition" | "markedPanels">;

const amount = (typed: string | null | undefined) => parseFloat((typed || "").replace(/,/g, ""));
type Item = Fields["reconItems"][number];
const meant = (r: Item) => !!r.category && amount(r.amount) > 0;
const reconLine = (r: Item) => ({
  // `category` is the canonical tag; `label` is also set for the existing PDF and admin views.
  category: r.category,
  label: r.category as string,
  area: r.area?.trim() || null,
  amount_zar: amount(r.amount),
  photos: (r.photos || []).slice(0, MAX_RECON_PHOTOS),
});

export function inspectionAnswers(f: Fields) {
  return {
    mechanical_condition: f.mechanicalRating,
    cosmetic_condition: f.cosmeticRating,
    interior_condition: f.interiorRating,
    history_condition: f.historyRating,
    service_history: f.serviceHistory,
    last_service_date: f.lastServiceDate || null,
    last_service_mileage: f.lastServiceMileage ? parseInt(f.lastServiceMileage.replace(/,/g, "")) : null,
    service_record: f.serviceRecord,
    paint_evidence: f.paintEvidence,
    paint_quality: f.paintEvidence ? f.paintQuality : null,
    accident_damage: f.accidentDamage,
    accident_damage_types: f.accidentDamage ? f.accidentTypes : [],
    reconditioning_items: f.reconItems.filter(meant).map(reconLine),
    factory_warranty_status: f.factoryWarrantyStatus,
    maintenance_plan_status: f.maintenancePlanStatus,
    service_plan_status: f.servicePlanStatus,
    overall_condition: f.overallCondition,
    marked_panels: f.markedPanels,
  };
}

type ReconLine = ReturnType<typeof inspectionAnswers>["reconditioning_items"][number];

/** A recon line as the car holds it: its place there, and what its fields and photos were when the form opened. `label`:
 *  what an older line is called when that is none of today's categories. */
export type SavedLine = { index: number; category: ReconCategory | null; label: string; area: string; amount: string; photos: string[] };

/** A saved line the dealer hasn't changed. It may lack what a new line needs: an older one can be a name and a photo. */
export const asSaved = (r: Item) => !!r.saved && r.category === r.saved.category && (r.area ?? "") === r.saved.area && r.amount === r.saved.amount;

/** What a car loaded unseen already holds, as the form's fields (#1533): recon, marks, service history and damage can be
 *  recorded before it is completed. Its four ratings are only the neutral ones, so they are asked for. */
export function savedInspection(car: Record<string, any>) {
  const plan = (value: unknown): WarrantyStatus => (value === "active" || value === "expired" ? value : null);
  return {
    serviceHistory: car.service_history ?? null,
    lastServiceDate: /^\d{4}-\d{2}/.test(car.last_service_date ?? "") ? car.last_service_date as string : "", // "TBC" when not known
    lastServiceMileage: car.last_service_mileage != null ? formatMoneyInput(String(car.last_service_mileage)) : "",
    factoryWarrantyStatus: plan(car.factory_warranty_status),
    maintenancePlanStatus: plan(car.maintenance_plan_status),
    servicePlanStatus: plan(car.service_plan_status),
    paintEvidence: !!car.paint_evidence,
    paintQuality: car.paint_quality ?? null,
    accidentDamage: !!car.accident_damage,
    accidentTypes: car.accident_damage_types ?? [],
    overallCondition: car.overall_condition ?? null,
    markedPanels: (car.marked_panels ?? []) as MarkedPanel[],
    // A marked part's cost is its mark's: the server writes that line itself.
    reconItems: ((car.reconditioning_items ?? []) as Record<string, any>[]).flatMap((row, index) => {
      if (row.body_panel) return [];
      const category = [row.category, row.label].find((name) => (RECON_CATEGORIES as readonly string[]).includes(name)) as ReconCategory | undefined;
      const line = { category: category ?? null, area: row.area ?? "", amount: row.amount_zar ? String(Math.round(row.amount_zar)) : "" };
      return [{ ...line, photos: [] as string[],
        saved: { ...line, index, label: category ? "" : row.label ?? "", photos: (row.photos ?? []) as string[] } }];
    }),
  };
}

/** The lines a completing request carries: every saved one still on the form, whatever it lacks, and the new ones that are
 *  filled in. A saved line goes only when the dealer removes it (review of #1537). */
const kept = (items: Item[]) => items.filter((r) => r.saved || meant(r));
export const keptRecon = (items: Item[]): ReconLine[] => kept(items).map(reconLine);

/** `sent` (keptRecon, each photo as it was sent) as the completing request takes it: a saved line by its place, with only
 *  what was changed (so its photos and an amount in cents stay as they are), and a new one whole. */
export const completedLines = (items: Item[], sent: ReconLine[]) => {
  const saved = kept(items).map((r) => r.saved);
  return sent.map(({ category, area, amount_zar, photos }, i) => {
    const was = saved[i];
    return !was ? { category, area, amount_zar, photos } : { index: was.index,
      ...(category !== was.category ? { category } : {}),
      ...((area ?? "") !== was.area.trim() ? { area } : {}),
      ...(amount_zar > 0 && amount_zar !== amount(was.amount) ? { amount_zar } : {}) };
  });
};

/** The photos these answers carry, by the slot each is sent under (utils/photoUploads.sendWithUploads). */
export const inspectionPhotos = (f: Pick<ReturnType<typeof useSubmitFields>, "panelPhotos" | "markedPanels">, recon: ReconLine[]) => ({
  ...photosOfMarkedPanels(f.panelPhotos, f.markedPanels),
  ...Object.fromEntries(recon.flatMap((r, i) => r.photos.map((p, j) => [reconSlot(i, j), p]))),
});

/** The photo parts of the request, each photo as it was `sent` (its upload's reference, or itself). */
export const sentInspectionPhotos = (f: Parameters<typeof inspectionPhotos>[0], recon: ReconLine[], sent: Record<string, string>) => ({
  panel_photos: Object.fromEntries(Object.keys(photosOfMarkedPanels(f.panelPhotos, f.markedPanels)).map(panel => [panel, sent[panel]])),
  reconditioning_items: recon.map((r, i) => ({ ...r, photos: r.photos.map((_p, j) => sent[reconSlot(i, j)]) })),
});
