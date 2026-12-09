/**
 * Home's data (#477). Loaded by useScopedLoad: on focus, on the foreground, per user and acting dealership, and when
 * the server says something changed (#332). A failed or unfinished load is never shown as a reassuring zero, and a
 * list cut at the server's limit is counted as "at least" (N+).
 */
import { parseTime, sastMonth, sastMonthStart } from "@/src/utils/sast";
import { useEffect, useState } from "react";

import { apiFetch } from "@/src/api";
import { startPhase, phaseOutcome } from "@/src/utils/performancePhases";
import { affects } from "../listInvalidation";
import { useAuth, type User } from "@/src/context/AuthContext";
import { useActingDealership } from "@/src/features/groups/DealershipSwitcher";
import { storage } from "@/src/utils/storage";
import { statusOf } from "../carStatus";
import { type Cover } from "../vehicle/model";
import { useScopedLoad } from "../useScopedLoad";
import { useIdleListPrefetch } from "../useIdleListPrefetch";
import { useSessionList, useSessionBoard, useSessionHomeCore, homeCoreEnabled, homeCoreOrLegacy, cutOf, type ListReply } from "../useSessionLists";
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

/** Covers are read in a bounded batch for at most this many cars ready to sell; the existing route remains a deployment fallback. */
export const COVER_READS = 12;

/** The covers this dealer gave, newest first, from the full record (`/api/cover/mine?all=1`, #464): pages of 200 until
 * one reaches back before this month, at most GIVEN_PAGES pages. A page can come back empty while more follow (#464
 * leaves out covers on deleted cars), so only `has_more` false ends the record. Each cover is counted once, by id,
 * across pages. `cut` when the pages ran out first.
 * ponytail: paged reads for a month's count; an aggregate endpoint if an agent gives thousands of covers a month. */
const GIVEN_PAGES = 5;
// Compact history is independently optional; legacy fallback is only for an older server or explicit legacy-date coverage.
export async function homeGivenHistory(signal: AbortSignal, now: Date) {
  let legacyIncomplete = false;
  try {
    const r: any = await apiFetch('/api/cover/home-history', { signal });
    if (r?.complete === true && Number.isSafeInteger(r.count) && r.count >= 0 && Array.isArray(r.recent)) {
      const date = new Date(r.as_of);
      if (Number.isFinite(date.getTime()) && sastMonth(date) === sastMonth(now)) {
        return { rows: r.recent as Row[], cut: false, count: r.count as number };
      }
    }
    if (r?.complete !== false || r?.legacy !== true) throw new Error('Invalid or outdated Home history');
    legacyIncomplete = true;
  } catch (e: any) {
    if (signal.aborted || (e?.status !== 404 && e?.status !== 405)) throw e;
  }
  const legacy = await givenThisMonth(signal, now);
  return { ...legacy, count: legacyIncomplete ? null : undefined };
}
export async function givenThisMonth(signal: AbortSignal, now: Date) {
  const start = sastMonthStart(sastMonth(now)).getTime(); // 00:00 SAST on the 1st (#671)
  const rows: Row[] = [];
  const seen = new Set<string>();
  for (let p = 0; p < GIVEN_PAGES; p++) {
    const r: any = await apiFetch(`/api/cover/mine?all=1&page=${p}&limit=200`, { signal });
    if (!Array.isArray(r?.submissions) || typeof r.has_more !== "boolean") throw new Error("Invalid cover history page");
    const page = list(r);
    for (const s of page) {
      const k = String(s.my_cover?.id ?? s.id);
      if (!seen.has(k)) { seen.add(k); rows.push(s); }
    }
    if (!r?.has_more) return { rows, cut: false };
    const oldest = parseTime(page[page.length - 1]?.my_cover?.created_at)?.getTime() ?? NaN;
    if (page.length && oldest < start) return { rows, cut: false }; // this page reached back before the month
  }
  return { rows, cut: true };
}

const list = (r: any): Row[] => (Array.isArray(r) ? r : r?.submissions ?? []);

/** One bounded batch, with the legacy route available during independent frontend/backend rollouts.
 * Missing entries are deliberately not treated as empty successful reads. */
export async function readHomeCovers(ids: string[], signal: AbortSignal): Promise<Record<string, Cover[]>> {
  if (!ids.length || signal.aborted) return {};
  const wanted = new Set(ids);
  try {
    const params = ids.map((id) => `ids=${encodeURIComponent(id)}`).join("&");
    const r: any = await apiFetch(`/api/cover/received-batch?${params}`, { signal });
    if (signal.aborted || !Array.isArray(r?.rows)) return {};
    return Object.fromEntries(r.rows
      .filter((row: any) => wanted.has(row?.submission_id) && Array.isArray(row?.covers))
      .map((row: any) => [row.submission_id, row.covers]));
  } catch (e: any) {
    if (signal.aborted || (e?.status !== 404 && e?.status !== 405)) return {};
    // Older backend only: keep the old request contract until the batch route is deployed.
    const read = await Promise.all(ids.map((id) => apiFetch(`/api/submissions/${id}/covers`, { signal })
      .then((r: any) => Array.isArray(r?.covers) ? r.covers as Cover[] : undefined).catch(() => undefined)));
    return signal.aborted ? {} : Object.fromEntries(ids.flatMap((id, i) => read[i] ? [[id, read[i]!]] : []));
  }
}

type HomeData = {
  mine: Row[]; queue: Row[]; given: Row[] | null; givenCut: boolean; givenCount?: number | null; covers: Record<string, Cover[]>;
  unread: number; mineCut: boolean; queueCut: boolean; at: number;
  mineR: import("../useSessionLists").ListReply; queueR: import("../useSessionLists").ListReply | null;
  detailsPending: boolean; givenFailed?: boolean; source: "core" | "legacy";
};

const HOME_PROJECTIONS = ["home", "submissions"] as const;
export function useHome() {
  const { user } = useAuth();
  const acting = useActingDealership();
  const agent = !!(user?.is_cover_agent ?? user?.is_pricing_agent);
  const since = useLastVisit(`${user?.id ?? ""}|${acting ?? ""}`);
  const mineResource = useSessionList("/api/submissions/my");
  const boardResource = useSessionBoard();
  const queueResource = useSessionList("/api/cover/submissions");
  const coreResource = useSessionHomeCore();
  const coreOn = homeCoreEnabled();
  const { data: loadedData, error, loading, reload } = useScopedLoad<HomeData>(async (signal, auto, publishInitial, hint) => {
    const at = Date.now();
    const loadGiven = () => {
      const end = agent ? startPhase("cover_home_history", "optional") : undefined;
      return (agent ? (coreOn ? homeGivenHistory(signal, new Date(at)) : givenThisMonth(signal, new Date(at)).then(value => ({ ...value, count: undefined }))) : Promise.resolve(null))
        .then((value) => { end?.(signal.aborted ? "cancelled" : value?.cut ? "failed" : "ok"); return { value, error: null as unknown }; },
          (error: unknown) => { end?.(phaseOutcome(error, signal)); return { value: null, error }; });
    };
    const legacy = (): Promise<[ListReply, ListReply | null]> => Promise.all([
      mineResource.read(signal, !auto && affects(hint, ["submissions"])), agent ? queueResource.read(signal, !auto && affects(hint, ["waiting"])) : null,
    ]);
    // With the purpose-built API, the first HTTP request is exclusively for the usable dashboard.
    const backgroundGiven = coreOn ? null : loadGiven();
    const coreReply = coreOn
      ? await homeCoreOrLegacy(() => coreResource.read(signal, !auto && affects(hint, ["home"])), legacy, agent, coreResource.invalidate)
      : await legacy().then(([mineR, queueR]) => ({ source: "legacy" as const, mineR, queueR }));
    const { source, mineR, queueR } = coreReply;
    if (signal.aborted) throw new Error("Cancelled");
    const givenPromise = backgroundGiven ?? loadGiven();
    const mine = list(mineR).filter((s) => !s.retracted);
    const allReady = readyCars(mine);
    const ready = allReady.slice(0, COVER_READS);
    const core = { mine, queue: agent ? list(queueR) : [], mineCut: cutOf(mineR), queueCut: cutOf(queueR), at, mineR, queueR, source };
    if (signal.aborted) throw new Error("Cancelled");
    if (agent || ready.length) publishInitial({ ...core, given: null, givenCut: false, covers: {},
      unread: allReady.length, detailsPending: true });
    const finishCovers = ready.length ? startPhase("received_covers_batch", "optional") : undefined;
    const coverPromise = readHomeCovers(ready.map((row) => row.id), signal).then((covers) => {
      finishCovers?.(signal.aborted ? "cancelled" : Object.keys(covers).length === ready.length ? "ok" : "failed");
      return covers;
    }, (error) => { finishCovers?.(phaseOutcome(error, signal)); throw error; });
    const [covers, givenResult] = await Promise.all([coverPromise, givenPromise]);
    return { ...core, given: givenResult.value?.rows ?? null, givenCut: !!givenResult.value?.cut, givenCount: givenResult.value?.count, covers,
      unread: allReady.length - Object.keys(covers).length, detailsPending: false, givenFailed: !!givenResult.error };
  }, { performanceTarget: "home", watch: true, watchLocalWrites: mineResource.enabled || coreResource.enabled, projections: HOME_PROJECTIONS, skipUnchanged: !mineResource.enabled && !coreOn });

  const cachedCore = coreOn ? coreResource.snapshot : null;
  const mineCached = cachedCore ? { value: cachedCore.value.mine, at: cachedCore.at } : mineResource.snapshot;
  const queueCached = cachedCore ? (cachedCore.value.queue ? { value: cachedCore.value.queue, at: cachedCore.at } : null) : queueResource.snapshot;
  const source = cachedCore ? "core" : "legacy";
  const mine = mineCached ? list(mineCached.value).filter((s) => !s.retracted) : null;
  const coreReady = !!mine && (!agent || !!queueCached);
  const matches = loadedData && loadedData.source === source && loadedData.mineR === mineCached?.value && (!agent || loadedData.queueR === queueCached?.value);
  // A denied/expired dedicated resource cannot fall back to previously retained legacy rows.
  const eligible = !coreOn || !!cachedCore || loadedData?.source === "legacy";
  const data: HomeData | null = !mineResource.enabled && !coreResource.enabled ? loadedData :
    !eligible || !coreReady || !mine || !mineCached ? null : matches ? loadedData : {
      mine, queue: agent ? list(queueCached?.value) : [], given: null, givenCut: false, covers: {} as Record<string, Cover[]>,
      unread: readyCars(mine).length, mineCut: cutOf(mineCached.value), queueCut: cutOf(queueCached?.value),
      at: mineCached.at, mineR: mineCached.value, queueR: queueCached?.value ?? null, detailsPending: true, source,
    };
  useIdleListPrefetch(boardResource.enabled && coreOn && data?.source === "core", boardResource.read);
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
    unreadLine: data?.unread && data.detailsPending ? "Checking cover details…" : data?.unread ? `Covers on ${data.unread} of your cars couldn't be checked here. Open Submissions to see them.` : null,
    /** The page's sub line, in parts: the ready count (amber when there are any), the queue and awaiting valuation. */
    readyLine: !data ? (error ? "Couldn't check" : "Checking…") : calls ? `${cars(calls, data.mineCut)} ready to sell` : data.mineCut ? "Cars incomplete — open Submissions" : "No cars ready to sell",
    waitLine: !agent || !data ? null : gives || !data.queueCut ? `${gives}${plus(data.queueCut)} waiting for your cover` : "Queue incomplete — open to check",
    valuingLine: valuing ? `${valuing} awaiting valuation` : null,
  };
}

export type Home = ReturnType<typeof useHome>;
