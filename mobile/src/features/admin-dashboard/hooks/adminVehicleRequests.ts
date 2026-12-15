import { apiFetch } from "@/src/api";
import { resolveReconPhotos } from "@/src/utils/vehicle-detail";
import type { SubmissionFull } from "@/src/features/admin-dashboard/types";

/** Independent, side-effect-free reads: rendering the core record never waits for media or VIN history. */
export function adminVehicleRequests(id: string | null) {
  return {
    record: async (): Promise<SubmissionFull | null> => {
      if (!id) return null;
      const r = await apiFetch(`/api/submissions/${id}?light=1&recon_links=1`);
      return r?.submission ? resolveReconPhotos(r.submission) : null;
    },
    media: async () => {
      if (!id) return null;
      try { return (await apiFetch(`/api/submissions/${id}/media`))?.media ?? null; }
      catch { return null; }
    },
    vin: async (): Promise<any[]> => {
      if (!id) return [];
      try { return (await apiFetch(`/api/admin/submissions/${id}/vin-history`))?.matches ?? []; }
      catch { return []; }
    },
  };
}

/** Only the documented media fields may supplement a core record, not arbitrary response properties. */
export function mergeAdminVehicle(record: SubmissionFull, media: any): SubmissionFull {
  if (!media) return record;
  const fields = ["photos", "license_disk_photo", "submitter_profile_pic", "submitter_cover_photo"];
  return { ...record, ...Object.fromEntries(fields.map((k) => [k, media[k]])) };
}
