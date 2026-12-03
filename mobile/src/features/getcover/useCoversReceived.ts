/**
 * Get cover 4b / 4c (#193): the covers on one of the dealer's cars, choosing one, and accepting it, declining them all
 * or undoing (routes/cover_accept.py). The server records the outcome and tells the cover dealers; this only loads,
 * calls and reloads.
 */
import { useCallback, useState } from "react";
import { apiFetch } from "@/src/api";
import { toast } from "@/src/components/feedback/toast";
import { useLoadOnOpen } from "@/src/hooks/useLoadOnOpen";
import type { CoverOffer } from "@/src/features/vehicle/vehicleTypes";
import { rankCovers } from "@/src/features/vehicle/trade/tradeModel";

export type Busy = null | "accept" | "decline" | "undo";

export function useCoversReceived(id: string | undefined) {
  const [sub, setSub] = useState<any>(null);
  const [covers, setCovers] = useState<CoverOffer[]>([]);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [picked, setPicked] = useState<string | null>(null);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [busy, setBusy] = useState<Busy>(null);

  // Fetches only; the result is put in state by `apply` (useLoadOnOpen: never set state inside an effect).
  const request = useCallback(async () => {
    if (!id) return null;
    const [s, c] = await Promise.all([apiFetch(`/api/submissions/${id}`), apiFetch(`/api/submissions/${id}/covers`)]);
    return { sub: s?.submission ?? s, covers: rankCovers((c?.covers as CoverOffer[]) || []) };
  }, [id]);
  const apply = useCallback((r: { sub: any; covers: CoverOffer[] } | null) => {
    if (!r) return;
    setSub(r.sub);
    setCovers(r.covers);
    setLoadError(null);
  }, []);
  useLoadOnOpen(request, { apply, fail: (e) => setLoadError(e?.message || "We couldn't load this vehicle.") });
  const load = useCallback(async () => apply(await request()), [apply, request]);

  const chosen = covers.find((c) => c.id === picked) ?? covers[0] ?? null;
  const done = sub?.deal?.done;
  const accepted = done === true ? covers.find((c) => c.id === sub?.deal?.buyer?.cover_id) ?? null : null;

  const act = async (kind: Exclude<Busy, null>, path: string, ok: string) => {
    setBusy(kind);
    try {
      await apiFetch(`/api/submissions/${id}/covers/${path}`, { method: "POST" });
      setConfirmOpen(false);
      toast.success(ok);
      await load();
    } catch (e) {
      toast.error("That didn't go through", e);
    } finally {
      setBusy(null);
    }
  };

  return {
    sub, covers, loadError, load, chosen, picked: chosen?.id ?? null, setPicked, busy,
    state: done === true ? ("accepted" as const) : done === false ? ("declined" as const) : covers.length ? ("open" as const) : ("empty" as const),
    accepted,
    confirm: { open: confirmOpen, show: () => setConfirmOpen(true), close: () => setConfirmOpen(false) },
    accept: () => chosen && act("accept", `${chosen.id}/accept`, "Cover accepted. The dealer has been told."),
    declineAll: () => act("decline", "decline-all", "All covers declined."),
    undo: () => act("undo", "undo", "Undone. The covers are open again."),
  };
}

export type CoversReceived = ReturnType<typeof useCoversReceived>;
