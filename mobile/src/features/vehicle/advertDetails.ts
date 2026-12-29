/** What an AutoTrader advert's own page adds to its listing (#1529): previous owners, service history, last updated and
 *  the seller's note. The search doesn't carry them. The first few load with the results and the next few as the person
 *  scrolls towards them, each shown as soon as it is in (#1540). */
import { useCallback, useEffect, useRef, useState } from "react";

import { authGeneration } from "@/src/context/authGeneration";
import { readLiveListings } from "@/src/features/vehicle/readLiveListings";

export type AdvertDetails = {
  owners: number | null; service: string | null; updated: string | null; note: string | null;
  /** What the note says happened to the car: "Stolen and recovered", "Rebuilt", "Accident damaged". */
  warnings: string[];
};
/** What a Cars.co.za advert says, part of its search answer (#1607). */
export type ListingAdvert = { condition: string | null; roadworthy: boolean | null; note: string | null; warnings: string[] };
/** undefined: not here yet. null: couldn't be read, or the advert is gone. */
export type HeldDetails = AdvertDetails | ListingAdvert | null | undefined;
type Answers = Record<string, AdvertDetails | null>;

const BATCH = 10; // as many as the server reads in one request (advert_details.MAX_ADVERTS)
const GATHER_MS = 50; // cards that come on screen together ask together
const AHEAD = 8; // adverts asked for at a time, from the card on screen down the list
const NEAR = 4; // ... once one of this many is still to be asked for

const pathOf = (urls: string[]) => `/api/live-listings/details?${urls.map((u) => `advert=${encodeURIComponent(u)}`).join("&")}`;

/** `key`: the search on screen; another search drops these answers and stops their reads. `order`: its adverts, top to
 *  bottom. */
export function useAdvertDetails(key: string | null, order: string[]) {
  const [held, setHeld] = useState<{ key: string | null; by: Answers }>({ key, by: {} });
  const reads = useRef<{ running: Set<AbortController>; asked: Set<string>; next: string[]; timer?: ReturnType<typeof setTimeout> } | null>(null);

  useEffect(() => {
    const mine: NonNullable<typeof reads.current> = { running: new Set(), asked: new Set(), next: [] };
    reads.current = mine;
    return () => {
      reads.current = null;
      clearTimeout(mine.timer);
      mine.running.forEach((c) => c.abort());
    };
  }, [key]);

  const ask = useCallback((url: string) => {
    const mine = reads.current;
    if (!mine || mine.asked.has(url)) return;
    const read = (wanted: string[]) => {
      const controller = new AbortController(); // its own: a read that runs out of time aborts it, and only itself
      mine.running.add(controller);
      const keep = (urls: string[], adverts: Answers) => {
        if (reads.current !== mine) return; // another search, or the screen closed
        setHeld((h) => ({ key, by: { ...(h.key === key ? h.by : {}), ...Object.fromEntries(urls.map((u) => [u, adverts[u] ?? null])) } }));
      };
      let left = wanted;
      readLiveListings<{ adverts?: Answers }>(pathOf(left), controller, authGeneration(), undefined, ({ adverts = {} }) => {
        const here = left.filter((u) => u in adverts);
        if (!here.length) return null;
        keep(here, adverts);
        left = left.filter((u) => !here.includes(u));
        return pathOf(left);
      })
        .then((r) => r?.adverts ?? {}, () => ({} as Answers)) // the card says it couldn't load
        .then((adverts) => { mine.running.delete(controller); keep(left, adverts); });
    };
    mine.asked.add(url);
    mine.next.push(url);
    mine.timer ??= setTimeout(() => {
      mine.timer = undefined;
      while (mine.next.length) read(mine.next.splice(0, BATCH));
    }, GATHER_MS);
  }, [key]);

  const list = order.join("|");
  /** This card is on screen: its advert and the next few, a few at a time. */
  const load = useCallback((url: string) => {
    const urls = list.split("|");
    const from = Math.max(0, urls.indexOf(url));
    if (urls.slice(from, from + NEAR).some((u) => !reads.current?.asked.has(u))) urls.slice(from, from + AHEAD).forEach(ask);
  }, [ask, list]);
  useEffect(() => { if (key && list) load(list.split("|")[0]); }, [key, list, load]);

  /** Every advert that couldn't be read, not only the one pressed: they mostly fail together. */
  const retry = () => {
    const failed = Object.keys(held.by).filter((u) => held.by[u] === null);
    setHeld({ key, by: Object.fromEntries(Object.entries(held.by).filter(([, d]) => d)) });
    failed.forEach((u) => { reads.current?.asked.delete(u); ask(u); });
  };

  return { of: (url: string): HeldDetails => (held.key === key ? held.by[url] : undefined), load, retry };
}
