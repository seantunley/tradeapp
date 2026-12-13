import { useEffect, useRef, useState } from "react";

import { apiFetch } from "@/src/api";
import { authGeneration } from "@/src/context/authGeneration";
import type { MarkedPanel } from "@/src/features/submit/options";

type ReconLine = { body_panel?: string; category?: string | null; label?: string | null; area?: string | null; description?: string | null; amount_zar?: number | null };
type ConditionSnapshot = {
  revision: number;
  overall_condition: string | null;
  service_history: string | null;
  extras_fitted: string[] | null;
  extras_other: string | null;
  marked_panels: MarkedPanel[] | null;
  reconditioning_items: ReconLine[];
  reconditioning_total_zar: number | null;
  condition_edited_at: string | null;
  body_panels_edited_at: string | null;
};
export type ConditionPatch = Partial<Pick<ConditionSnapshot, "overall_condition" | "service_history"
  | "extras_fitted" | "extras_other" | "marked_panels">> & {
  reconditioning_items?: (Pick<ReconLine, "category" | "area" | "amount_zar"> & { index?: number })[];
};
export type ConditionOwner = { id: string; setSub: (update: (previous: any) => any) => void };

export function useConditionEdit(owner: ConditionOwner) {
  const { id, setSub } = owner;
  const [initial, setInitial] = useState<ConditionSnapshot | null>(null);
  const [error, setError] = useState("");
  const [stale, setStale] = useState(false);
  const [saving, setSaving] = useState(false);
  const writing = useRef(false);
  const generation = useRef(authGeneration());
  const path = `/api/submissions/${encodeURIComponent(id)}/condition`;

  useEffect(() => {
    const read = new AbortController();
    apiFetch(path, { generation: generation.current, signal: read.signal }).then(
      data => { if (!read.signal.aborted) setInitial(data); },
      err => { if (!read.signal.aborted) setError(err?.message || "Couldn’t load these details."); },
    );
    return () => read.abort();
  }, [path]);

  async function save(patch: ConditionPatch) {
    if (!initial || writing.current || stale) return false;
    writing.current = true;
    setSaving(true);
    setError("");
    try {
      const { revision, recon_sources, ...data }: ConditionSnapshot & { recon_sources: (number | null)[] } =
        await apiFetch(path, { method: "PATCH", body: JSON.stringify({ ...patch, revision: initial.revision }),
          generation: generation.current });
      if (generation.current !== authGeneration()) return false;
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
      return true;
    } catch (err: any) {
      setError(err?.message || "Couldn’t save these details.");
      setStale(err?.status === 409);
      return false;
    } finally {
      writing.current = false;
      setSaving(false);
    }
  }

  return { initial, error, stale, saving, save };
}
