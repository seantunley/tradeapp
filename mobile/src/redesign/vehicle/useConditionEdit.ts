import { useEffect, useRef, useState } from "react";

import { apiFetch } from "@/src/api";
import { authGeneration } from "@/src/context/authGeneration";
import { sendWithUploads } from "@/src/utils/photoUploads";
import type { MarkedPanel } from "@/src/features/submit/options";
import type { Area } from "../submit/model";

type ReconLine = { body_panel?: string; category?: string | null; label?: string | null; area?: string | null; description?: string | null; amount_zar?: number | null };
/** The four areas' stored 1-10 ratings, behind the overall word (#1037). */
export type AreaRatings = Record<`${Area}_condition`, number | null>;
type ConditionSnapshot = AreaRatings & {
  revision: number;
  unseen: boolean;
  overall_condition: string | null;
  service_history: string | null;
  extras_fitted: string[] | null;
  extras_other: string | null;
  marked_panels: MarkedPanel[] | null;
  panel_photo_ids?: string[];
  reconditioning_items: ReconLine[];
  reconditioning_total_zar: number | null;
  condition_edited_at: string | null;
  body_panels_edited_at: string | null;
};
export type ConditionPatch = Partial<Pick<ConditionSnapshot, keyof AreaRatings | "overall_condition" | "service_history"
  | "extras_fitted" | "extras_other" | "marked_panels">> & {
  panel_photos?: Record<string, string>;
  reconditioning_items?: (Pick<ReconLine, "category" | "area" | "amount_zar"> & { index?: number })[];
};
type Confirmation = { changed: boolean; count: number; token: string; patch: ConditionPatch };
export type ConditionOwner = { id: string; admin?: boolean; onCancelled?: (ids: string[]) => void; setSub: (update: (previous: any) => any) => void };

export function useConditionEdit(owner: ConditionOwner) {
  const { id, setSub } = owner;
  const [initial, setInitial] = useState<ConditionSnapshot | null>(null);
  const [error, setError] = useState("");
  const [stale, setStale] = useState(false);
  const [saving, setSaving] = useState(false);
  const [confirmation, setConfirmation] = useState<Confirmation | null>(null);
  const writing = useRef(false);
  const [generation] = useState(authGeneration);
  const path = `/api/submissions/${encodeURIComponent(id)}/condition`;

  useEffect(() => {
    const read = new AbortController();
    apiFetch(path, { generation, signal: read.signal }).then(
      data => { if (!read.signal.aborted) setInitial(data); },
      err => { if (!read.signal.aborted) setError(err?.message || "Couldn’t load these details."); },
    );
    return () => read.abort();
  }, [path, generation]);

  async function save(patch: ConditionPatch, token?: string) {
    if (!initial || writing.current || stale || generation !== authGeneration()) return false;
    writing.current = true;
    setSaving(true);
    setError("");
    try {
      const send = (photos?: Record<string, string>) => apiFetch(path, {
        method: "PATCH", generation,
        body: JSON.stringify({ ...patch, panel_photos: photos, revision: initial.revision, confirm_covers: token }),
      });
      const { revision, recon_sources, cancelled_covers, ...data }: ConditionSnapshot & {
        recon_sources: (number | null)[]; cancelled_covers?: string[];
      } =
        patch.panel_photos ? await sendWithUploads(patch.panel_photos, generation, send) : await send();
      if (generation !== authGeneration()) return false;
      setSub((previous: any) => {
        if (previous?.id !== id || (previous.condition_revision ?? 0) > revision) return previous;
        const sameRevision = (previous.condition_revision ?? 0) === initial.revision;
        const recon = data.reconditioning_items.map((line, index) => {
          const source = recon_sources[index];
          const original = sameRevision && source != null ? previous.reconditioning_items?.[source] : undefined;
          return { ...original, ...line };
        });
        return { ...previous, ...data, condition_revision: revision, reconditioning_items: recon };
      });
      if (cancelled_covers?.length) owner.onCancelled?.(cancelled_covers);
      setConfirmation(null);
      return true;
    } catch (err: any) {
      const detail = err?.data?.detail;
      if (err?.status === 409 && detail?.code === "confirm_cover_cancellation" && detail.count > 0 && detail.token) {
        setConfirmation({ patch, changed: !!token, count: detail.count, token: detail.token });
        return false;
      }
      setConfirmation(null);
      setError(err?.message || "Couldn’t save these details.");
      setStale(err?.status === 409);
      return false;
    } finally {
      writing.current = false;
      setSaving(false);
    }
  }

  return { initial, error, stale, saving, save, generation, confirmation, cancel: () => setConfirmation(null) };
}
