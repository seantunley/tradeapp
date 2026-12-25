/** What the search box finds (#1546): pages and dealerships from what is already here, cars and dealers from the server. */
import { useEffect, useState } from "react";

import { apiFetch } from "@/src/api";
import { authGeneration } from "@/src/context/authGeneration";
import type { VehicleListIdentity } from "../VehicleListName";

export type FoundCar = VehicleListIdentity & { id: string; reference?: string | null; license_number?: string | null; vin?: string | null;
  status?: string; deal?: { done?: boolean | null } };
type Kind<T> = { rows: T[]; more: boolean };
export type Found = { cars: Kind<FoundCar>; waiting: Kind<FoundCar>; given: Kind<FoundCar>; dealers: Kind<{ id: string; name: string }> };

export const MIN_LETTERS = 2;

/** One read once typing rests. The last answer stays on screen while the next one loads; a late one is dropped. */
export function useFind(term: string) {
  const [answer, setAnswer] = useState<{ term: string; found?: Found; error?: boolean }>();
  const [attempt, setAttempt] = useState(0);
  const asked = term.length >= MIN_LETTERS ? term : "";
  useEffect(() => {
    if (!asked) return;
    const flight = new AbortController();
    apiFetch("/api/find", { method: "POST", body: JSON.stringify({ q: asked }), signal: flight.signal, generation: authGeneration() })
      .then((found: Found) => { if (!flight.signal.aborted) setAnswer({ term: asked, found }); },
        () => { if (!flight.signal.aborted) setAnswer({ term: asked, error: true }); });
    return () => flight.abort();
  }, [asked, attempt]);
  const settled = answer?.term === asked;
  return { found: asked ? answer?.found : undefined, loading: !!asked && !settled, error: settled && !!answer?.error,
    retry: () => { setAnswer(undefined); setAttempt(n => n + 1); } };
}
