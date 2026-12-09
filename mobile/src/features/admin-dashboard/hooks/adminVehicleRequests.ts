import { apiFetch } from "@/src/api";
import type { SubmissionFull } from "../types";

export function isDetailDenial(error: unknown) {
  return [401, 403, 404].includes((error as { status?: number } | undefined)?.status ?? 0);
}

/** Primary and optional requests are distinct; the full record is never speculative.
 * A focused refresh skips vendor enrichment. Optional failures propagate to the
 * lifecycle owner so denial cannot be mistaken for missing media or empty covers.
 */
export function adminVehicleRequests(id: string, generation: number, signal: AbortSignal, refresh = false) {
  const path = "/api/submissions/" + encodeURIComponent(id);
  const options = { generation, signal };
  return {
    record: async (): Promise<SubmissionFull> => {
      const r = await apiFetch(path + "?light=1" + (refresh ? "&revalidate=1" : ""), options);
      if (!r?.submission || r.submission.id !== id) throw new Error("Invalid vehicle response");
      return r.submission;
    },
    media: async () => (await apiFetch(path + "/media", options))?.media ?? null,
    vin: async (): Promise<any[]> => {
      const matches = (await apiFetch("/api/admin/submissions/" + encodeURIComponent(id) + "/vin-history", options))?.matches;
      if (!Array.isArray(matches)) throw new Error("Invalid VIN history response");
      return matches;
    },
    covers: async () => {
      const covers = (await apiFetch(path + "/covers", options))?.covers;
      if (!Array.isArray(covers)) throw new Error("Invalid cover response");
      return covers;
    },
  };
}

export function mergeAdminVehicle(record: SubmissionFull, media: any): SubmissionFull {
  if (!media) return record;
  // Media cannot inject record identity, prices, permission or action metadata.
  const fields = ["photos", "license_disk_photo", "submitter_profile_pic", "submitter_cover_photo"];
  return { ...record, ...Object.fromEntries(fields.map(k => [k, media[k]])) };
}
