/** A car and its covers, for Covers received (04): loaded together, reloaded after every change. */
import { useCallback, useEffect, useRef, useState } from "react";

import { apiFetch, setRecordDealership } from "@/src/api";
import type { Cover } from "../vehicle/model";

export function useCarCovers(id: string | undefined) {
  const [sub, setSub] = useState<any>(null);
  const [covers, setCovers] = useState<Cover[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [unavailable, setUnavailable] = useState(false);
  const flight = useRef<AbortController | null>(null);

  const reloadCovers = useCallback(() => {
    if (!id) return;
    flight.current?.abort();
    const controller = new AbortController();
    flight.current = controller;
    const { signal } = controller;
    const path = `/api/submissions/${encodeURIComponent(id)}`;
    void Promise.all([apiFetch(path, { signal }), apiFetch(`${path}/covers`, { signal })])
      .then(([s, c]) => {
        if (signal.aborted) return;
        if (!s?.submission?.id && !s?.id) throw new Error("The vehicle response was empty.");
        const car = s?.submission ?? s;
        setRecordDealership(car.id, car.dealership_id); // a group manager's changes here are for this car's dealership
        setError(null);
        setUnavailable(false);
        setSub(car);
        setCovers(c?.covers ?? []);
      })
      .catch((e: any) => {
        if (signal.aborted) return;
        controller.abort();
        const lostAccess = [401, 403, 404].includes(e?.status);
        setSub(null);
        setCovers([]);
        setUnavailable(lostAccess);
        setError(lostAccess ? "This vehicle is no longer available to this dealership." : "Couldn’t load the vehicle and its covers.");
      });
  }, [id]);

  useEffect(() => {
    reloadCovers();
    return () => flight.current?.abort();
  }, [reloadCovers]);

  const retry = useCallback(() => {
    setError(null);
    setUnavailable(false);
    reloadCovers();
  }, [reloadCovers]);
  return { sub, setSub, covers, reloadCovers: retry, error, unavailable };
}
