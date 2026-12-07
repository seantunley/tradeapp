/**
 * Home's data (#477). Loaded by useScopedLoad: on focus, on the foreground, per user and acting dealership, and when
 * the server says something changed (#332). A failed or unfinished load is never shown as a reassuring zero, and a
 * list cut at the server's limit is counted as "at least" (N+).
 */
import { useEffect, useState } from "react";

import { apiFetch } from "@/src/api";
import { useAuth, type User } from "@/src/context/AuthContext";
import { useActingDealership } from "@/src/features/groups/DealershipSwitcher";
import { storage } from "@/src/utils/storage";
import { stageOf, type Cover } from "../vehicle/model";
import { useScopedLoad } from "../useScopedLoad";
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

/** Covers are read for at most this many cars ready to sell (one request each), soonest out of the feed first.
 * ponytail: one request per car; a single "covers on my cars" endpoint if dealers carry many cars at once. */
const COVER_READS = 12;

const list = (r: any): Row[] => (Array.isArray(r) ? r : r?.submissions ?? []);

export function useHome() {
  const { user } = useAuth();
  const acting = useActingDealership();
  const agent = !!(user?.is_cover_agent ?? user?.is_pricing_agent);
  const since = useLastVisit(`${user?.id ?? ""}|${acting ?? ""}`);
  const { data, error, loading, reload } = useScopedLoad(async (signal) => {
    const [mineR, queueR, givenR] = await Promise.all([
      apiFetch("/api/submissions/my", { signal }),
      agent ? apiFetch("/api/cover/submissions", { signal }) : null,
      agent ? apiFetch("/api/cover/mine", { signal }) : null,
    ]);
    const mine = list(mineR).filter((s) => !s.retracted);
    const ready = readyCars(mine).slice(0, COVER_READS);
    const read = await Promise.all(ready.map((s) => apiFetch(`/api/submissions/${s.id}/covers`, { signal })
      .then((r: any) => (r?.covers ?? []) as Cover[]).catch(() => undefined))); // a car whose covers fail shows its top cover
    const covers: Record<string, Cover[]> = {};
    ready.forEach((s, i) => { if (read[i]) covers[s.id] = read[i]!; });
    return { mine, queue: agent ? list(queueR) : [], given: agent ? list(givenR) : null, covers,
      mineCut: !!mineR?.truncated, queueCut: !!queueR?.truncated, at: Date.now() };
  }, { watch: true }); // new cars and covers show without a refresh (#332)

  const now = data?.at ?? Date.now();
  const items = data ? todo(data.mine, data.queue, data.given ?? [], data.covers, since, now) : [];
  const calls = items.filter((t) => t.k === "call").length;
  const gives = items.length - calls;
  const valuing = data ? data.mine.filter((s) => stageOf(s) === "await").length : 0;
  const plus = (cut: boolean) => (cut ? "+" : "");
  const cars = (n: number, cut: boolean) => `${n}${plus(cut)} car${n === 1 && !cut ? "" : "s"}`;
  return {
    dealership: dealershipLabel(user, acting), agent, since, data, error, loading, reload, items, now,
    calls, gives, valuing,
    /** The page's sub line, in parts: the ready count (amber when there are any), the queue and awaiting valuation. */
    readyLine: !data ? (error ? "Couldn't check" : "Checking…") : calls ? `${cars(calls, data.mineCut)} ready to sell` : data.mineCut ? "Cars incomplete — open Submissions" : "No cars ready to sell",
    waitLine: !agent || !data ? null : gives || !data.queueCut ? `${gives}${plus(data.queueCut)} waiting for your cover` : "Queue incomplete — open to check",
    valuingLine: valuing ? `${valuing} awaiting valuation` : null,
  };
}

export type Home = ReturnType<typeof useHome>;
