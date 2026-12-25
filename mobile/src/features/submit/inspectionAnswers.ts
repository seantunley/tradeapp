/** What a look at the car gives (condition, service history and plans, damage and recon), as the server takes it: part of
 *  a new car's submission, and on its own for a car loaded unseen and completed after its deal (#1533). */
import { MAX_RECON_PHOTOS, photosOfMarkedPanels } from "@/src/features/submit/options";
import type { useSubmitFields } from "@/src/features/submit/hooks/useSubmitFields";
import { reconSlot } from "@/src/utils/photoUploads";

type Fields = Pick<ReturnType<typeof useSubmitFields>, "mechanicalRating" | "cosmeticRating" | "interiorRating" | "historyRating"
  | "serviceHistory" | "lastServiceDate" | "lastServiceMileage" | "paintEvidence" | "paintQuality" | "accidentDamage"
  | "accidentTypes" | "reconItems" | "factoryWarrantyStatus" | "maintenancePlanStatus" | "servicePlanStatus"
  | "overallCondition" | "markedPanels">;

const amount = (typed: string | null | undefined) => parseFloat((typed || "").replace(/,/g, ""));

export function inspectionAnswers(f: Fields) {
  return {
    mechanical_condition: f.mechanicalRating,
    cosmetic_condition: f.cosmeticRating,
    interior_condition: f.interiorRating,
    history_condition: f.historyRating,
    service_history: f.serviceHistory,
    last_service_date: f.lastServiceDate || null,
    last_service_mileage: f.lastServiceMileage ? parseInt(f.lastServiceMileage.replace(/,/g, "")) : null,
    paint_evidence: f.paintEvidence,
    paint_quality: f.paintEvidence ? f.paintQuality : null,
    accident_damage: f.accidentDamage,
    accident_damage_types: f.accidentDamage ? f.accidentTypes : [],
    reconditioning_items: f.reconItems.filter((r) => r.category && amount(r.amount) > 0).map((r) => ({
      // `category` is the canonical tag; `label` is also set for the existing PDF and admin views.
      category: r.category,
      label: r.category as string,
      area: r.area?.trim() || null,
      amount_zar: amount(r.amount),
      photos: (r.photos || []).slice(0, MAX_RECON_PHOTOS),
    })),
    factory_warranty_status: f.factoryWarrantyStatus,
    maintenance_plan_status: f.maintenancePlanStatus,
    service_plan_status: f.servicePlanStatus,
    overall_condition: f.overallCondition,
    marked_panels: f.markedPanels,
  };
}

type ReconLine = ReturnType<typeof inspectionAnswers>["reconditioning_items"][number];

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
