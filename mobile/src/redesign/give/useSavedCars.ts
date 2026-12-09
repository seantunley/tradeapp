/**
 * Cars saved for later in Give cover (owner, 9 Dec 2026, #687; the prototype's Save on each car). Kept per user on the
 * server (/api/cover/saved-cars), so they follow the dealer across devices. A press shows at once and is undone, with
 * a message, if the server refuses it.
 */
import { useCallback, useEffect, useState } from "react";

import { apiFetch } from "@/src/api";
import { toast } from "@/src/components/feedback/toast";

export function useSavedCars() {
  const [ids, setIds] = useState<Set<string>>(() => new Set());
  useEffect(() => {
    let live = true;
    apiFetch("/api/cover/saved-cars").then((r: any) => { if (live) setIds(new Set(r?.ids ?? [])); }).catch(() => {}); // none shown
    return () => { live = false; };
  }, []);
  const flip = (id: string, on: boolean) => setIds((s) => { const n = new Set(s); if (on) n.add(id); else n.delete(id); return n; });
  const toggle = useCallback(async (id: string) => {
    const on = !ids.has(id);
    flip(id, on);
    try {
      await apiFetch(`/api/cover/saved-cars/${encodeURIComponent(id)}`, { method: on ? "PUT" : "DELETE" });
      toast.success(on ? "Saved for later" : "Removed from saved");
    } catch (e) {
      flip(id, !on);
      toast.error(on ? "Couldn't save this car" : "Couldn't remove this car", e);
    }
  }, [ids]);
  return { has: (id: string) => ids.has(id), toggle };
}
