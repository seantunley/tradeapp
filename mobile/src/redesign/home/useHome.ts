/**
 * Home's data (#477). Loaded by useScopedLoad: on focus, on the foreground, per user and acting dealership, and when
 * the server says something changed (#332). A failed or unfinished load is never shown as a reassuring zero, and a
 * list cut at the server's limit is counted as "at least" (N+).
 */
import { sastMonth, sastMonthStart } from "@/src/utils/sast";
import { useEffect, useMemo, useState } from "react";

import { apiFetch } from "@/src/api";
import { useAuth, type User } from "@/src/context/AuthContext";
import { authGeneration } from "@/src/context/authGeneration";
import { useActingDealership } from "@/src/features/groups/DealershipSwitcher";
import { storage } from "@/src/utils/storage";
import { type Cover } from "../vehicle/model";
import { useScopedLoad } from "../useScopedLoad";
import { DASHBOARD_VEHICLES, readMyVehicles } from "../submissions/readMyVehicles";
import { readDealerList } from "../submissions/listThumbnails";
import { measurePhase } from "@/src/utils/performancePhases";
import { readyCars, todo, type Row } from "./model";

/** Giving cover needs cover-agent access; anyone else sees why instead of a queue they can't open. */
export const NO_AGENT = "Giving cover needs cover-agent access. Ask a TradeApp admin to turn it on for your account.";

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
 * The last visit to the Worklist before this run of the app, per user and dealership, kept on this device: covers that came in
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

/** One bounded request for the cars due to leave the feed soonest. */
export const COVER_READS = 12;

/** The covers this dealer gave, newest first, from the compact activity view of the full record (#464): pages of 200 until
 * one reaches back before this month, at most GIVEN_PAGES pages. A page can come back empty while more follow (#464
 * leaves out covers on deleted cars), so only `has_more` false ends the record. Each cover is counted once, by id,
 * across pages. `cut` when the pages ran out first.
 * ponytail: paged reads for a month's count; an aggregate endpoint if an agent gives thousands of covers a month. */
const GIVEN_PAGES = 5;
export async function givenThisMonth(signal: AbortSignal, now: Date) {
  return measurePhase("cover_history", "optional", signal, () => readMonthlyCovers(signal, now));
}

async function readMonthlyCovers(signal: AbortSignal, now: Date) {
  const start = sastMonthStart(sastMonth(now)).getTime(); // 00:00 SAST on the 1st (#671)
  const rows: Row[] = [];
  const seen = new Set<string>();
  let version: string | null = null;
  for (let p = 0; p < GIVEN_PAGES; p++) {
    const r: any = await apiFetch(`/api/cover/mine?all=1&activity=1&page=${p}&limit=200`, { signal });
    if (p === 0) version = r?.change_version ?? null;
    else if (version !== r?.change_version) version = null;
    const page = list(r);
    for (const s of page) {
      const k = String(s.my_cover?.id ?? s.id);
      if (!seen.has(k)) { seen.add(k); rows.push(s); }
    }
    if (!r?.has_more) return { rows, cut: false, version };
    const oldest = Date.parse(page[page.length - 1]?.my_cover?.created_at ?? "");
    if (page.length && oldest < start) return { rows, cut: false, hasOlder: true, version }; // month complete, history partial
  }
  return { rows, cut: true, version };
}

const list = (r: any): Row[] => (Array.isArray(r) ? r : r?.submissions ?? []);

type HomeData = {
  totals: Record<string, number | undefined>;
  mine: Row[]; queue: Row[]; standing: Row[]; given: Row[] | null; covers: Record<string, Cover[]>;
  mineCut: boolean; queueCut: boolean; standingCut: boolean; givenCut: boolean; hasOlder?: boolean;
  unread: number; detailsPending: boolean; at: number; version?: string | null;
};

async function receivedCovers(ready: Row[], signal: AbortSignal): Promise<Record<string, Cover[]>> {
  if (!ready.length) return {};
  const ids = ready.map(row => `ids=${encodeURIComponent(row.id)}`).join("&");
  const response = await apiFetch(`/api/cover/received-batch?${ids}`, { signal });
  return Object.fromEntries(ready.filter(row => Array.isArray(response?.covers?.[row.id]))
    .map(row => [row.id, response.covers[row.id]]));
}

export function useHome(worklist = true) {
  const { user } = useAuth();
  const acting = useActingDealership();
  const agent = !!(user?.is_cover_agent ?? user?.is_pricing_agent);
  const scope = JSON.stringify([user?.id, acting, agent]);
  const generation = authGeneration();
  type Preview = {
    mine?: { count: number; cut: boolean; totals?: HomeData["totals"] };
    queue?: HomeData["totals"];
  };
  const [early, setEarly] = useState<Preview & {
    scope: string; generation: number; signal: AbortSignal;
  } | null>(null);
  const since = useLastVisit(worklist ? `${user?.id ?? ""}|${acting ?? ""}` : "");
  const { data, error, loading, reload } = useScopedLoad<HomeData>(async (signal, auto, publishInitial) => {
    const at = Date.now();
    // Merge only figures from this load. Rows and drill-downs still wait for
    // the complete core, including standing covers.
    let preview: Preview = {};
    const show = (part: Preview) => {
      if (auto && !signal.aborted && generation === authGeneration()) {
        preview = { ...preview, ...part };
        setEarly({ scope, generation, signal, ...preview });
      }
    };
    // Only the owner list determines the bounded amount batch. It can overlap the giving queue.
    // Settle an early failure even if another core request fails first. All reads share cancellation.
    // Worklist keeps its own activity and photo contract. Home requests counts
    // independent of its bounded detail preview.
    const owned = readMyVehicles(signal, auto, worklist ? undefined : DASHBOARD_VEHICLES).then(mineR => {
      if (signal.aborted) throw new Error("Cancelled");
      const mine = list(mineR).filter((s) => !s.retracted);
      // The dashboard can count the dealer's own cars independently. Never
      // publish a partial worklist or invent zeroes for the outstanding lists.
      if (agent && !worklist && auto && generation === authGeneration()) {
        show({ mine: { totals: mineR.totals, count: mineR.totals?.mine ?? todo(mine, [], {}, null).length,
          cut: !!mineR.truncated && mineR.totals?.mine == null } });
      }
      const ready = worklist ? readyCars(mine) : [];
      const amounts = receivedCovers(ready.slice(0, COVER_READS), signal).then(
        value => ({ value }), (error: unknown) => ({ error, value: {} as Record<string, Cover[]> }));
      return { mineR, mine, ready, amounts };
    });
    // Let the first visible owner count take a connection before monthly history.
    const history = agent ? givenThisMonth(signal, new Date(at)).then(value => ({ value }),
      (error: unknown) => ({ value: null, error })) : null;
    const [{ mineR, mine, ready, amounts }, queueR, standingR] = await Promise.all([
      owned,
      // Only Worklist needs full cards and shares thumbnail keys with Give Cover.
      // A previous API ignores dashboard=1 and returns a compatible superset.
      !agent ? null : worklist
        ? readDealerList("/api/cover/submissions?worklist=1&window=40", "thumbnail", signal, "waiting")
        : apiFetch("/api/cover/submissions?worklist=1&window=40&dashboard=1&totals=1", { signal }).then(result => {
          const totals = result?.totals;
          if (totals?.available != null || totals?.today != null) show({ queue: totals });
          return result;
        }),
      !agent ? null : worklist
        ? readDealerList("/api/cover/mine?window=40", "thumbnail", signal, "given")
        : apiFetch("/api/cover/mine?window=40&dashboard=1", { signal }),
    ]);
    const core = { mine, totals: { ...mineR.totals, ...queueR?.totals },
      queue: list(queueR), standing: list(standingR), standingCut: !!standingR?.truncated,
      mineCut: !!mineR?.truncated, queueCut: !!queueR?.truncated, at };
    if (signal.aborted) throw new Error("Cancelled");
    if (ready.length || agent) publishInitial({ ...core, given: null, givenCut: false, covers: {},
      unread: ready.length, detailsPending: true });
    const [amountsResult, historyResult] = await Promise.all([amounts, history]);
    if ("error" in amountsResult && [401, 403].includes((amountsResult.error as { status?: number })?.status ?? 0))
      throw amountsResult.error;
    const covers = amountsResult.value;
    if (historyResult && "error" in historyResult && [401, 403].includes((historyResult.error as { status?: number })?.status ?? 0))
      throw historyResult.error;
    const given = historyResult?.value;
    // Parallel reads can straddle a write. Only a common starting version covers the whole worklist.
    const v = mineR.changeVersion;
    const consistent = !agent || (v === queueR?.change_version && v === standingR?.change_version && v === given?.version);
    const complete = Object.keys(covers).length === Math.min(ready.length, COVER_READS);
    return { ...core, version: consistent && complete ? v : null, given: given?.rows ?? null, givenCut: !!given?.cut,
      hasOlder: !!given?.hasOlder, covers,
      unread: ready.length - Object.keys(covers).length, detailsPending: false };
  }, { watch: true, skipUnchanged: true, clearOnDenied: true, versionOf: result => result.version });

  const [mounted] = useState(() => Date.now()); // before the first load: a stable time, never read during render
  const now = data?.at ?? mounted;
  const { items, calls, gives } = useMemo(() => {
    const items = data ? todo(data.mine, data.queue, data.covers, since, data.standing) : [];
    let calls = 0, gives = 0;
    for (const row of items) {
      if (row.k === "call") calls++;
      else if (row.k === "give") gives++;
    }
    return { items, calls: data?.totals.calls ?? calls, gives: data?.totals.available ?? gives };
  }, [data, since]);
  const plus = (cut: boolean) => (cut ? "+" : "");
  const cars = (n: number, cut: boolean) => `${n}${plus(cut)} car${n === 1 && !cut ? "" : "s"}`;
  return {
    dealership: dealershipLabel(user, acting), scope, agent, since, data, error, loading, reload, items, now,
    early: !data && !error && early?.scope === scope && early.generation === generation && !early.signal.aborted
      ? early : null,
    calls, gives,
    /** Said wherever new covers are counted: covers on these cars weren't checked, so the count may be short. */
    unreadLine: data?.detailsPending ? "Checking cover activity…" : data?.unread
      ? `Covers on ${data.unread} of your cars couldn't be checked here. Open My Valuations to see them.`
      : agent && data && !data.given ? "Cover history is unavailable." : null,
    /** The page's sub line, in parts: covers to review and the cover queue. */
    reviewLine: !data ? (error ? "Couldn't check" : "Checking…") : calls ? `${cars(calls, data.mineCut && data.totals.calls == null)} with covers to review` : data.mineCut && data.totals.calls == null ? "Cars incomplete — open My Valuations" : "No covers to review",
    waitLine: !agent || !data ? null : gives || !data.queueCut || data.totals.available != null
      ? `${gives}${plus(data.queueCut && data.totals.available == null)} waiting for your cover` : "Queue incomplete — open to check",
  };
}

export type Home = ReturnType<typeof useHome>;
