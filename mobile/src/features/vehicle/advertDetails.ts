/** What an AutoTrader advert's own page adds to its listing (#1529): previous owners, service history, last updated and
 *  the seller's note. The search doesn't carry them, so the first exact matches load by themselves, in one request,
 *  after the results are on screen, and any other advert when asked. */
import { useCallback, useEffect, useRef, useState } from "react";

import { authGeneration } from "@/src/context/authGeneration";
import { readLiveListings } from "@/src/features/vehicle/readLiveListings";

export type AdvertDetails = {
  owners: number | null; service: string | null; updated: string | null; note: string | null;
  /** What the note says happened to the car: "Stolen and recovered", "Rebuilt", "Accident damaged". */
  warnings: string[];
};
/** undefined: not asked for. null: couldn't be read, or the advert is gone. */
export type HeldDetails = AdvertDetails | "loading" | null | undefined;

/** As many as the server reads in one request (advert_details.MAX_ADVERTS). */
export const AUTO_ADVERTS = 10;

/** `key`: the search on screen; another search drops these answers and stops their reads. `auto`: load by themselves. */
export function useAdvertDetails(key: string | null, auto: string[]) {
  const [held, setHeld] = useState<{ key: string | null; by: Record<string, HeldDetails> }>({ key, by: {} });
  const reads = useRef<{ running: Set<AbortController>; asked: Set<string> } | null>(null);

  useEffect(() => {
    const mine = { running: new Set<AbortController>(), asked: new Set<string>() };
    reads.current = mine;
    return () => {
      reads.current = null;
      mine.running.forEach((c) => c.abort());
    };
  }, [key]);

  const load = useCallback((urls: string[]) => {
    const mine = reads.current;
    const wanted = urls.filter((u) => !mine?.asked.has(u)).slice(0, AUTO_ADVERTS);
    if (!mine || !wanted.length) return;
    const keep = (answer: (url: string) => HeldDetails) => {
      if (reads.current !== mine) return; // another search, or the screen closed
      setHeld((h) => ({ key, by: { ...(h.key === key ? h.by : {}), ...Object.fromEntries(wanted.map((u) => [u, answer(u)])) } }));
    };
    wanted.forEach((u) => mine.asked.add(u));
    keep(() => "loading");
    const query = wanted.map((u) => `advert=${encodeURIComponent(u)}`).join("&");
    const controller = new AbortController(); // its own: a read that runs out of time aborts it, and only itself
    mine.running.add(controller);
    readLiveListings<{ adverts?: Record<string, AdvertDetails | null> }>(`/api/live-listings/details?${query}`, controller, authGeneration())
      .then((r) => r?.adverts ?? {}, () => ({} as Record<string, AdvertDetails | null>)) // the card says it couldn't load
      .then((adverts) => {
        mine.running.delete(controller);
        wanted.forEach((u) => { if (!adverts[u]) mine.asked.delete(u); }); // so "Try again" can ask again
        keep((u) => adverts[u] ?? null);
      });
  }, [key]);

  const list = auto.slice(0, AUTO_ADVERTS).join("|");
  useEffect(() => { if (key && list) load(list.split("|")); }, [key, list, load]);

  return { of: (url: string): HeldDetails => (held.key === key ? held.by[url] : undefined), load };
}
