/** A car and its covers, for Covers received (04): loaded together, reloaded after every change. */
import { useCallback, useEffect, useState } from "react";

import { apiFetch } from "@/src/api";
import type { Cover } from "../vehicle/model";

export function useCarCovers(id: string | undefined) {
  const [sub, setSub] = useState<any>(null);
  const [covers, setCovers] = useState<Cover[]>([]);
  const [error, setError] = useState<string | null>(null);

  const reloadCovers = useCallback(async () => {
    if (!id) return;
    const r = await apiFetch(`/api/submissions/${id}/covers`);
    setCovers(r?.covers ?? []);
  }, [id]);

  useEffect(() => {
    if (!id) return;
    let live = true;
    Promise.all([apiFetch(`/api/submissions/${id}`), apiFetch(`/api/submissions/${id}/covers`)])
      .then(([s, c]) => { if (live) { setSub(s?.submission ?? s); setCovers(c?.covers ?? []); } })
      .catch((e: any) => live && setError(e?.message || "Couldn't load this car"));
    return () => { live = false; };
  }, [id]);

  return { sub, setSub, covers, reloadCovers, error };
}
