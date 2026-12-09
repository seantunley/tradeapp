/**
 * Cars saved for later in Give cover (owner, 9 Dec 2026, #687; the prototype's Save on each car). Kept per user on the
 * server. The saved ids arrive with the cars (GET /api/cover/submissions, `saved_ids`) in Give cover's own scoped load,
 * so they are always the signed-in user's and acting dealership's, and a late answer for another one is dropped there.
 *
 * Writes (PUT / DELETE /api/cover/saved-cars/{id}) are this hook's:
 * - A press shows at once (`pending`), and each car's writes go one at a time in press order, so a quick double tap
 *   can't land out of order. Only the newest press of a car settles it: an older write's failure never undoes a newer
 *   press, and the failure of the newest says so and returns to what was last confirmed.
 * - After a write the server answered, the car keeps that state (`settled`) until a load that STARTED after the write
 *   arrives: that load is the server's word. A load that was already in flight when the write happened can't undo it.
 * - Everything is keyed by the user and dealership (`scope`). A write still waiting its turn when they change is never
 *   sent (it would go out as the other person), and a late answer neither updates the new scope nor toasts into it.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { apiFetch } from "@/src/api";
import { toast } from "@/src/components/feedback/toast";
import { useAuth } from "@/src/context/AuthContext";
import { useActingDealership } from "@/src/features/groups/DealershipSwitcher";

type Mark = { want: boolean; scope: string };

export function useSavedCars(serverIds: string[] | null, loadStartedAt: number | null) {
  const { user } = useAuth();
  const acting = useActingDealership();
  const scope = `${user?.id ?? ""}|${acting ?? ""}`;
  const generation = useRef(0);
  const seq = useRef(new Map<string, number>()); // each car's newest press
  const chain = useRef(new Map<string, Promise<void>>()); // each car's writes, in order
  const pending = useRef(new Map<string, Mark>()); // pressed, not yet answered: the newest wish
  const settled = useRef(new Map<string, Mark & { at: number }>()); // answered by the server, until a later load
  const [, rerender] = useState(0);
  const poke = useCallback(() => rerender((n) => n + 1), []);

  useEffect(() => { // a new user or dealership: nothing of the old one carries over, and its queued writes are never sent
    generation.current += 1; // (the render for the new scope already ignores the old scope's marks: no state to set here)
    pending.current.clear();
    settled.current.clear();
    seq.current.clear();
    chain.current.clear();
  }, [scope]);

  const mine = useMemo(() => new Set(serverIds ?? []), [serverIds]);
  const has = (id: string): boolean => {
    const p = pending.current.get(id);
    if (p && p.scope === scope) return p.want;
    const s = settled.current.get(id);
    if (s && s.scope === scope && s.at > (loadStartedAt ?? 0)) return s.want; // no load since the answer: it is the truth
    return mine.has(id);
  };
  const confirmed = (id: string): boolean => {
    const s = settled.current.get(id);
    return s && s.scope === scope && s.at > (loadStartedAt ?? 0) ? s.want : mine.has(id);
  };

  const toggle = (id: string) => {
    const gen = generation.current;
    const sc = scope;
    const want = !has(id);
    const mySeq = (seq.current.get(id) ?? 0) + 1;
    seq.current.set(id, mySeq);
    pending.current.set(id, { want, scope: sc });
    poke();
    const run = async () => {
      if (generation.current !== gen) return; // the person or dealership changed while this waited: never sent
      try {
        await apiFetch(`/api/cover/saved-cars/${encodeURIComponent(id)}`, { method: want ? "PUT" : "DELETE" });
      } catch (e) {
        if (generation.current !== gen) return;
        if (seq.current.get(id) === mySeq) { // the newest press failed: back to what was last confirmed, and say so
          const back = confirmed(id);
          pending.current.delete(id);
          settled.current.set(id, { want: back, scope: sc, at: Date.now() });
          poke();
          toast.error(want ? "Couldn't save this car" : "Couldn't remove this car", e);
        }
        return;
      }
      if (generation.current !== gen) return;
      settled.current.set(id, { want, scope: sc, at: Date.now() });
      if (seq.current.get(id) === mySeq) {
        pending.current.delete(id);
        poke();
        toast.success(want ? "Saved for later" : "Removed from saved");
      }
    };
    const next = (chain.current.get(id) ?? Promise.resolve()).then(run);
    chain.current.set(id, next);
    return next;
  };

  /** Remove saved cars that are gone from every list (taken off the market, sold, or no longer visible to this agent).
   *  DELETE only removes the caller's own saved row, whatever the car is now. */
  const forget = async (ids: string[], reload: () => void) => {
    const gen = generation.current;
    const results = await Promise.allSettled(ids.map((id) => apiFetch(`/api/cover/saved-cars/${encodeURIComponent(id)}`, { method: "DELETE" })));
    if (generation.current !== gen) return;
    if (results.some((r) => r.status === "rejected")) toast.error("Couldn't remove some saved cars");
    else toast.success("Removed from saved");
    reload();
  };

  return { has, toggle, forget };
}
