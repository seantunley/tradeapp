/**
 * Vehicle-detail helpers shared between the mobile `vehicle/[id].tsx`
 * detail page and the web `WebAdminDashboard.tsx` admin cockpit.
 *
 * Extracted 2026-08-09 as part of a small, low-risk file-hygiene pass
 * so both call sites use one canonical implementation and the
 * vehicle-detail file no longer duplicates these utility helpers.
 */

import { dialog } from "@/src/components/feedback/dialog";
import { parseTime, sastLocaleDateString } from "@/src/utils/sast";

/**
 * Pick a photo out of a `{key: base64/url}` map, falling back to a
 * second key if the primary one is missing. Tolerates undefined maps
 * so callers don't need to null-check before invoking.
 */
export function resolvePhoto(
  photos: Record<string, string> | undefined | null,
  key: string,
  fallback?: string,
): string {
  if (!photos) return "";
  return photoUri(photos[key] || (fallback ? photos[fallback] : "") || "");
}

/** A photo as an image source: the server's photo links (#546: a display copy at a hashed `/api/...` path, with its
 *  grant) are on the API's host, so they are made absolute; a data URL or an older https link is used as it is. */
export function photoUri(v: string | null | undefined): string {
  if (!v) return "";
  return v.startsWith("/api/") ? `${(process.env.EXPO_PUBLIC_BACKEND_URL || "").replace(/\/$/, "")}${v}` : v;
}

/** Resolve only this vehicle's signed recon links. Older servers still send inline photos. */
export function resolveReconPhotos<T extends { id?: string; reconditioning_items?: { photo?: string | null; photos?: string[] }[] }>(record: T): T {
  if (!record.id || !Array.isArray(record.reconditioning_items)) return record;
  const prefix = `/api/submissions/${record.id}/photos/`;
  const uri = (v: string) => typeof v === "string" && v.startsWith(prefix)
    && /^[a-f0-9]{40}\?access_token=[A-Za-z0-9_.-]+$/.test(v.slice(prefix.length)) ? photoUri(v) : v;
  return {
    ...record,
    reconditioning_items: record.reconditioning_items.map(line => !line ? line : ({
      ...line,
      ...(line.photo ? { photo: uri(line.photo) } : {}),
      ...(Array.isArray(line.photos) ? { photos: line.photos.map(uri) } : {}),
    })),
  };
}

/** Format a Kredo market-value amount in R with no decimals. */
export function formatMV(v: number | null | undefined): string {
  if (v == null || Number.isNaN(v) || v === 0) return "—";
  return `R${Number(v).toLocaleString("en-ZA", { maximumFractionDigits: 0 })}`;
}

/** Compact "fetched X ago" label for the Kredo market-values footer. */
export function formatFetched(iso: string | Date | null | undefined): string {
  if (!iso) return "";
  try {
    const d = typeof iso === "string" ? parseTime(iso) ?? new Date(NaN) : iso; // no zone = UTC (#672)
    if (Number.isNaN(d.getTime())) return "";
    const diffSec = Math.max(0, (Date.now() - d.getTime()) / 1000);
    if (diffSec < 60) return "just now";
    if (diffSec < 3600) return `${Math.floor(diffSec / 60)} min ago`;
    if (diffSec < 86400) return `${Math.floor(diffSec / 3600)} hr ago`;
    return sastLocaleDateString(d, "en-ZA");
  } catch {
    return "";
  }
}

/** Cross-platform "OK / Cancel" confirmation: the themed dialog on the web, the platform's own on phones. */
export function confirmAsync(
  title: string,
  message: string,
  confirmLabel = "Confirm",
): Promise<boolean> {
  return dialog.confirm({ title, message, confirmLabel });
}
