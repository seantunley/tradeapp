/**
 * Home's data (#477). Loaded by useScopedLoad: on focus, on the foreground, per user and acting dealership, and when
 * the server says something changed (#332). A failed or unfinished load is never shown as a reassuring zero, and a
 * list cut at the server's limit is counted as "at least" (N+).
 */
import { sastMonth, sastMonthStart } from "@/src/utils/sast";
import { useEffect, useState } from "react";

import { apiFetch } from "@/src/api";
import { useAuth, type User } from "@/src/context/AuthContext";
import { useActingDealership } from "@/src/features/groups/DealershipSwitcher";
import { storage } from "@/src/utils/storage";
import { statusOf } from "../carStatus";
import { type Cover } from "../vehicle/model";
import { useScopedLoad } from "../useScopedLoad";
import { useSessionList, cutOf } from "../useSessionLists";
import { readyCars, todo, type Row } from "./model";

/** Giving cover needs cover-agent access; anyone else sees why instead of a queue they can't open. */
export const NO_AGENT = "Giving cover needs cover-agent access. Ask a TradeAPP admin to turn it on for your account.";

/** Whose Home this is: the acting dealership for a group manager (or the group, viewing all of it), else the user's. */
export function dealershipLabel(user: User | null, acting: string | null) {
  const group = user?.dealer_group;
  if (group) {
    const one = group.dealerships.find((d) => d.id === acting);
    if (one) return one.name;
    return group.name ? `${group.name} · All dealerships` : "All dealerships";
  }
  return user?.dealership?.name || user?.company_info?.company_name || "";
}

/**
 * The last visit to Home before this run of the app, per user and dealership, kept on this device: covers that came in
 * after it are "new". It holds still while the app runs, so the new covers stay marked until the next visit. Null on
 * the first visit (nothing is new yet).
 * ponytail: per device; a server-side "last signed in" would follow the dealer across devices.
 */
const seen: Record<string, number | null> = {};
export function useLastVisit(scope: string) {
  const [, bump] = useState(0);
  useEffect(() => {
    if (!scope.split("|")[0] || scope in seen) return;
    seen[scope] = null;
    const key = `redesign.home.lastVisit.${scope}`;
    storage.getItem(key, null).then((v) => {
      seen[scope] = typeof v === "number" ? v : null;
      storage.setItem(key, Date.now());
      bump((n) => n + 1);
    });
  }, [scope]);
  return seen[scope] ?? null;
}

/** Covers are read for at most this many cars ready to sell (one request each), soonest out of the feed first; the
 * screen says how many cars it couldn't check (beyond this, or a read that failed).
 * ponytail: one request per car; a single "covers on my cars" endpoint if dealers carry many cars at once. */
export const COVER_READS = 12;

/** The covers this dealer gave, newest first, from the full record (`/api/cover/mine?all=1`, #464): pages of 200 until
 * one reaches back before this month, at most GIVEN_PAGES pages. A page can come back empty while more follow (#464
 * leaves out covers on deleted cars), so only `has_more` false ends the record. Each cover is counted once, by id,
 * across pages. `cut` when the pages ran out first.
 * ponytail: paged reads for a month's count; an aggregate endpoint if an agent gives thousands of covers a month. */
const GIVEN_PAGES = 5;
export async function givenThisMonth(signal: AbortSignal, now: Date) {
  const start = sastMonthStart(sastMonth(now)).getTime(); // 00:00 SAST on the 1st (#671)
  const rows: Row[] = [];
  const seen = new Set<string>();
  for (let p = 0; p < GIVEN_PAGES; p++) {
    const r: any = await apiFetch(`/api/cover/mine?all=1&page=${p}&limit=200`, { signal });
    const page = list(r);
    for (const s of page) {
      const k = String(s.my_cover?.id ?? s.id);
      if (!seen.has(k)) { seen.add(k); rows.push(s); }
    }
    if (!r?.has_more) return { rows, cut: false };
    const oldest = Date.parse(page[page.length - 1]?.my_cover?.created_at ?? "");
    if (page.length && oldest < start) return { rows, cut: false }; // this page reached back before the month
  }
  return { rows, cut: true };
}

const list = (r: any): Row[] => (Array.isArray(r) ? r : r?.submissions ?? []);

export function useHome() {
  const { user } = useAuth();
  const acting = useActingDealership();
  const agent = !!(user?.is_cover_agent ?? user?.is_pricing_agent);
  const since = useLastVisit(`${user?.id ?? ""}|${acting ?? ""}`);
  const mineResource = useSessionList("/api/submissions/my");
  const queueResource = useSessionList("/api/cover/submissions");
  const { data: loadedData, error, loading, reload } = useScopedLoad(async (signal, auto) => {
    const at = Date.now();
    const [mineR, queueR, givenR] = await Promise.all([
      mineResource.read(signal, !auto),
      agent ? queueResource.read(signal, !auto) : null,
      agent ? givenThisMonth(signal, new Date(at)) : null,
    ]);
    const mine = list(mineR).filter((s) => !s.retracted);
    const ready = readyCars(mine).slice(0, COVER_READS);
    const read = await Promise.all(ready.map((s) => apiFetch(`/api/submissions/${s.id}/covers`, { signal })
      .then((r: any) => (r?.covers ?? []) as Cover[]).catch(() => undefined))); // a car whose covers fail shows its top cover
    const covers: Record<string, Cover[]> = {};
    ready.forEach((s, i) => { if (read[i]) covers[s.id] = read[i]!; });
    return { mine, queue: agent ? list(queueR) : [], given: givenR?.rows ?? null, givenCut: !!givenR?.cut, covers,
      unread: readyCars(mine).length - Object.keys(covers).length, // cars whose covers weren't checked
      mineCut: cutOf(mineR), queueCut: cutOf(queueR), at, mineR, queueR };
  }, { watch: true, skipUnchanged: !mineResource.enabled }); // new cars and covers show without a refresh (#332); unchanged: not read again (#556)

  const mineCached = mineResource.snapshot, queueCached = queueResource.snapshot;
  const mine = mineCached ? list(mineCached.value).filter((s) => !s.retracted) : null;
  const coreReady = !!mine && (!agent || !!queueCached);
  // Only reuse optional detail if it belongs to the same authorized list snapshots.
  const matches = loadedData && loadedData.mineR === mineCached?.value && (!agent || loadedData.queueR === queueCached?.value);
  const data = !mineResource.enabled ? loadedData : !coreReady || !mine || !mineCached ? null : matches ? loadedData : {
    mine, queue: agent ? list(queueCached?.value) : [], given: null, givenCut: false, covers: {} as Record<string, Cover[]>,
    unread: readyCars(mine).length, mineCut: cutOf(mineCached.value), queueCut: cutOf(queueCached?.value),
    at: mineCached.at, mineR: mineCached.value, queueR: queueCached?.value ?? null,
  };
  const [mounted] = useState(() => Date.now()); // before the first load: a stable time, never read during render
  const now = data?.at ?? mounted;
  const items = data ? todo(data.mine, data.queue, data.covers, since) : [];
  const calls = items.filter((t) => t.k === "call").length;
  const gives = items.filter((t) => t.k === "give").length; // the list also has your other open cars (k "mine")
  const valuing = data ? data.mine.filter((s) => statusOf(s) === "await").length : 0;
  const plus = (cut: boolean) => (cut ? "+" : "");
  const cars = (n: number, cut: boolean) => `${n}${plus(cut)} car${n === 1 && !cut ? "" : "s"}`;
  return {
    dealership: dealershipLabel(user, acting), agent, since, data, error, loading: loading && !data, reload, items, now,
    calls, gives, valuing,
    /** Said wherever new covers are counted: covers on these cars weren't checked, so the count may be short. */
    unreadLine: data?.unread && mineResource.enabled && !matches ? "Checking cover details…" : data?.unread ? `Covers on ${data.unread} of your cars couldn't be checked here. Open Submissions to see them.` : null,
    /** The page's sub line, in parts: the ready count (amber when there are any), the queue and awaiting valuation. */
    readyLine: !data ? (error ? "Couldn't check" : "Checking…") : calls ? `${cars(calls, data.mineCut)} ready to sell` : data.mineCut ? "Cars incomplete — open Submissions" : "No cars ready to sell",
    waitLine: !agent || !data ? null : gives || !data.queueCut ? `${gives}${plus(data.queueCut)} waiting for your cover` : "Queue incomplete — open to check",
    valuingLine: valuing ? `${valuing} awaiting valuation` : null,
  };
}

export type Home = ReturnType<typeof useHome>;
