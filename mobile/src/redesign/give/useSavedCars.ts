/**
 * Cars saved for later in Give cover (owner, 9 Dec 2026, #687; the prototype's Save on each car). Kept per user on the
 * server. The saved ids arrive with the cars (GET /api/cover/submissions, `saved_ids`) in Give cover's own scoped load,
 * so they are always the signed-in user's and acting dealership's, and a late answer for another one is dropped there.
 *
 * Writes (PUT / DELETE /api/cover/saved-cars/{id}) are this hook's, all through `write`:
 * - A press shows at once (`pending`), and each car's writes go one at a time in press order, so a quick double tap
 *   can't land out of order. Only the newest press of a car settles it: an older write's failure never undoes a newer
 *   press, and the failure of the newest says so and drops the press, so the car shows what the server last said (an
 *   earlier answer kept in `settled`, else the loaded list). Remove-the-unavailable goes through the same per-car order.
 * - After a write the server answered, the car keeps that state (`settled`) until a load that STARTED after the write
 *   arrives: that load is the server's word. A load that was already in flight when the write happened can't undo it.
 * - The session fence (#688 re-review): every write is decided under the session generation of the PRESS
 *   (src/context/authGeneration.ts) and is refused by apiFetch if the session has changed since, so it can never go out
 *   as the next person, even when this screen unmounted at sign-out or the same user signed in again. The hook also
 *   checks that generation before sending and after the answer, and drops everything on a scope change or unmount.
 */
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";

import { apiFetch } from "@/src/api";
import { toast } from "@/src/components/feedback/toast";
import { authGeneration } from "@/src/context/authGeneration";
import { useReadScope } from "../useSessionLists";
import { subscribeListInvalidation } from "../listInvalidation";

type Mark = { want: boolean; scope: string };
/** ok: the server answered; failed: it refused or couldn't be reached; dropped: the session or scope changed, so it was
 *  never sent or its answer is ignored. */
type Outcome = "ok" | "failed" | "dropped";

export function useSavedCars(serverIds: string[] | null, loadStartedAt: number | null, localRefresh = false) {
  const { scope, generation: auth } = useReadScope();
  const generation = useRef(0);
  const seq = useRef(new Map<string, number>()); // each car's newest press
  const chain = useRef(new Map<string, Promise<unknown>>()); // each car's writes, in order
  const pending = useRef(new Map<string, Mark>()); // pressed, not yet answered: the newest wish
  const settled = useRef(new Map<string, Mark & { at: number }>()); // answered by the server, until a later load
  const [, rerender] = useState(0);
  const poke = useCallback(() => rerender((n) => n + 1), []);

  // Everything of the old scope goes, and its queued writes are never sent. It is the effect's CLEANUP, so it runs on a
  // new user or dealership AND when the screen unmounts (sign-out, account switch). The render for the new scope
  // already ignores the old scope's marks, so there is no state to set here.
  const fence = useCallback(() => {
    generation.current += 1;
    pending.current.clear();
    settled.current.clear();
    seq.current.clear();
    chain.current.clear();
  }, []);
  useLayoutEffect(() => fence, [scope, fence]);
  useEffect(() => subscribeListInvalidation((mode) => { if (mode === "clear") { fence(); poke(); } }), [fence, poke]);
  useEffect(() => {
    if (loadStartedAt === null) return;
    for (const [id, mark] of settled.current) if (mark.at < loadStartedAt) settled.current.delete(id);
  }, [loadStartedAt]);

  const mine = useMemo(() => new Set(serverIds ?? []), [serverIds]);
  const has = (id: string): boolean => {
    const p = pending.current.get(id);
    if (p && p.scope === scope) return p.want;
    const s = settled.current.get(id);
    if (s && s.scope === scope && s.at >= (loadStartedAt ?? 0)) return s.want; // no load since the answer: it is the truth
    return mine.has(id);
  };

  /** One write, queued behind this car's earlier ones. `loud`: say so when it is the newest press and it works or fails
   *  (a single Save press; Remove-the-unavailable says one thing for all of them). */
  const write = (id: string, want: boolean, loud: boolean): Promise<Outcome> => {
    if (auth !== authGeneration()) return Promise.resolve("dropped");
    const gen = generation.current;
    const session = auth; // originating render, not a possibly newer credential
    const sc = scope;
    const mySeq = (seq.current.get(id) ?? 0) + 1;
    seq.current.set(id, mySeq);
    pending.current.set(id, { want, scope: sc });
    poke();
    const stale = () => generation.current !== gen || session !== authGeneration();
    const drop = (): Outcome => { // the scope changed (its marks are already gone) or the same person's session did
      if (generation.current === gen && seq.current.get(id) === mySeq) { pending.current.delete(id); poke(); }
      return "dropped";
    };
    const run = async (): Promise<Outcome> => {
      if (stale()) return drop(); // the person, dealership or session changed while this waited: never sent
      try {
        await apiFetch(`/api/cover/saved-cars/${encodeURIComponent(id)}`, { method: want ? "PUT" : "DELETE", generation: session });
      } catch (e) {
        if (stale()) return drop();
        if (seq.current.get(id) === mySeq) { // the newest press failed: drop it, so the car shows what the server last said
          pending.current.delete(id);
          poke();
          if (loud) toast.error(want ? "Couldn't save this car" : "Couldn't remove this car", e);
        }
        return "failed";
      }
      if (stale()) return drop();
      settled.current.set(id, { want, scope: sc, at: Date.now() });
      if (seq.current.get(id) === mySeq) {
        pending.current.delete(id);
        poke();
        if (loud) toast.success(want ? "Saved for later" : "Removed from saved");
      }
      return "ok";
    };
    const next = (chain.current.get(id) ?? Promise.resolve()).then(run);
    chain.current.set(id, next);
    void next.finally(() => { if (chain.current.get(id) === next) { chain.current.delete(id); seq.current.delete(id); } });
    return next;
  };

  const toggle = (id: string) => write(id, !has(id), true);

  /** Remove saved cars that are gone from every list (taken off the market, sold, or no longer visible to this agent).
   *  DELETE only removes the caller's own saved row, whatever the car is now. */
  const forget = async (ids: string[], reload: () => void) => {
    const results = await Promise.all(ids.map((id) => write(id, false, false)));
    if (results.includes("dropped")) return; // not this person's or session's any more: nothing to say, nothing to reload
    if (results.includes("failed")) toast.error("Couldn't remove some saved cars");
    else toast.success("Removed from saved");
    if (!localRefresh || results.includes("failed")) reload(); // successful shared writes already invalidated Waiting
  };

  return { has, toggle, forget };
}
