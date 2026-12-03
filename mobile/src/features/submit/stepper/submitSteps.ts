/**
 * Submit stepper 5a / 5b (docs/design/README.md): the four steps, which step a validation message belongs to, and
 * the live summary rail. Pure, so it is tested without rendering.
 */
import { PHOTO_ORDER, ratingLabelFor, type PhotoKey } from "@/src/features/submit/options";

export const SUBMIT_STEPS = ["Vehicle", "Service history & plans", "Condition & photos", "Recon & submit"] as const;
export const LAST_STEP = SUBMIT_STEPS.length - 1;

/** The step (0-based) holding the field a `validate()` message is about, so Submit can take the dealer there. */
export function stepForError(msg: string): number {
  const m = msg.toLowerCase();
  if (m.includes("recon line")) return 3;
  if (m.includes("service history")) return 1;
  if (m.includes("photo missing") || m.includes("rate the") || m.includes("paint") || m.includes("accident")) return 2;
  return 0; // spec fields, year registered, mileage, colour, dealership
}

type SummaryInput = {
  mileage: string; serviceHistory: string | null; historyRating: number | null; unseen: boolean;
  photos: Record<PhotoKey, string>; reconTotal: number;
};

/** The right rail's rows: Mileage, Service, Overall, Photos N/6, Recon est. */
export function summaryRows(v: SummaryInput): { label: string; value: string }[] {
  const km = parseInt((v.mileage || "").replace(/[^\d]/g, ""), 10);
  const shot = PHOTO_ORDER.filter((p) => !!v.photos[p.key]).length;
  return [
    { label: "Mileage", value: isNaN(km) ? "—" : `${km.toLocaleString("en-ZA")} km` },
    { label: "Service", value: v.unseen ? "Unseen" : v.serviceHistory || "—" },
    { label: "Overall", value: v.unseen ? "Unseen" : ratingLabelFor(v.historyRating) },
    { label: "Photos", value: `${shot}/${PHOTO_ORDER.length}` },
    { label: "Recon est.", value: v.reconTotal > 0 ? `R ${Math.round(v.reconTotal).toLocaleString("en-ZA")}` : "—" },
  ];
}
