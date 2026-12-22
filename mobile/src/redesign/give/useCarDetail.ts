/** Give cover car detail (#6c / #6d): the car as a cover agent may see it, your cover, give or decline. */
import { ownershipMessage, ownershipWake, scheduleOwnershipWake, type OwnershipSchedule } from "@/src/utils/ownershipSchedule";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { useIsFocused } from "expo-router";

import { apiFetch } from "@/src/api";
import { toast } from "@/src/components/feedback/toast";
import { authGeneration } from "@/src/context/authGeneration";
import { useActingDealership } from "@/src/features/groups/DealershipSwitcher";
import { carValues } from "@/src/features/vehicle/tuAnswer";

import { coverHint, reconTotal } from "./view";
import { conditionLabel } from "../vehicle/model";
import type { GiveCar } from "./filters";
import { useCoverSignal } from "../useCoverSignal";

/**
 * One car's detail, for one opening of it (review #234). `session` names that opening: the signed-in user, the acting
 * dealership and a counter bumped on every open. Data, errors and write results belong to the session they started
 * in; a reopen of the same car loads again, and its failure shows as an error, never as the last opening's data.
 * A write needs this session's detail loaded. One write at a time, guarded by a ref so a second tap in the same
 * frame (before `busy` renders) is refused; Previous / Next ask `pending()` too.
 */
export type CoverDraft = { amount: number | null | undefined; edit: (change: (amount: number | null | undefined) => number | null) => void };

function historyState(r: OwnershipSchedule & { history_arriving?: boolean }) {
  return {
    historyArriving: r?.history_arriving === true && r.ownership_stage !== "scheduled",
    historyMessage: ownershipMessage(r, true),
    processing: r?.ownership_stage === "processing",
    wakeAt: ownershipWake(r),
  };
}

function readDetail(id: string) {
  const request = new AbortController();
  const generation = authGeneration();
  const response = apiFetch(`/api/cover/submissions/${id}`, { signal: request.signal, generation });
  return { id, request, generation, response };
}

// Start on a committed tap, never on a swipe or preview. Browse is keyed by session and dealership.
// The detail effect takes ownership once. Until then, leaving Browse must cancel an unclaimed read.
export function useDetailLaunch(focused: boolean) {
  const launch = useRef<ReturnType<typeof readDetail> | null>(null);
  useLayoutEffect(() => () => {
    launch.current?.request.abort();
    launch.current = null;
  }, [focused]);
  const start = useCallback((id: string) => {
    if (!focused || launch.current) return false;
    launch.current = readDetail(id);
    // A rejection can arrive before mount. Keep the original promise for the detail's error and Retry UI.
    void launch.current.response.catch(() => {}); // silent-ok: an abandoned opening has no error screen
    return launch.current.request.signal;
  }, [focused]);
  const take = useCallback(() => {
    const started = launch.current;
    launch.current = null;
    return started;
  }, []);
  return { take, start };
}

export type DetailLaunch = ReturnType<typeof useDetailLaunch>["take"];

// Only inherit a local draft when the facts the dealer typed against still agree.
function draftBasis(car: GiveCar, revision?: number) {
  return JSON.stringify([car.id, revision, car.mileage, car.unseen === true,
    conditionLabel(car), reconTotal(car), carValues(car)]);
}

export function useCarDetail(id: string | null, session = "", recordView = false, draft?: CoverDraft, launch?: DetailLaunch,
  card?: GiveCar) {
  const key = id ? `${session}#${id}` : null;
  const focused = useIsFocused();
  const acting = useActingDealership();
  const [data, setData] = useState<ReturnType<typeof historyState> & { key: string; generation: number; coverRevision?: number; sub: any; reports: any[]; hasTrustReport: boolean; canDownloadCertificate: boolean; mine: any; canPlace: boolean; feedUntil: string | null } | null>(null);
  const [loadedAmount, setLoadedAmount] = useState<number | null>(null);
  const val = draft?.amount === undefined ? loadedAmount : draft.amount;
  const edited = useRef(false);
  const basis = useRef<string | null>(null);
  const setVal = (amount: number | null) => {
    if (opening) basis.current = draftBasis(opening, opening.opening_revision);
    edited.current = true;
    if (draft) draft.edit(() => amount);
    else setLoadedAmount(amount);
  };
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState<{ key: string; message: string; status?: number } | null>(null);
  const [attempt, setAttempt] = useState(0);
  const inflight = useRef(false);
  const liveKey = useRef<string | null>(key);
  useEffect(() => { liveKey.current = key; });
  // Unmounted (the row shut or switched, a filter dropped it, another list or dealership): a write still in flight
  // answers as stale, so it never moves on from a car that is no longer open (review #618).
  useEffect(() => () => { liveKey.current = null; }, []);

  useEffect(() => {
    if (!id || !key) return;
    let live = true;
    const started = launch?.();
    const match = started && started.id === id && started.generation === authGeneration() && !started.request.signal.aborted;
    if (!match) started?.request.abort();
    const { generation, request, response } = match ? started : readDetail(id);
    response
      .then((r: any) => {
        if (!live || generation !== authGeneration()) return;
        if (launch && r?.submission?.id !== id) throw new Error("Couldn't verify this vehicle. Please try again.");
        setData({ key, generation, coverRevision: r?.cover_revision, sub: r?.submission, reports: r?.report_orders ?? [], hasTrustReport: r?.has_trust_report === true, canDownloadCertificate: r?.can_download_certificate === true, ...historyState(r), mine: r?.my_cover ?? null,
          canPlace: r?.can_place_cover !== false, feedUntil: r?.feed_until ?? null }); // #454: false once it left the live feed or the deal concluded
        const keep = basis.current !== null && !r.my_cover && r.can_place_cover === true &&
          basis.current === draftBasis(r.submission, r.cover_revision);
        if (basis.current !== null && !keep) toast.error("Vehicle updated", "Review the vehicle before entering a new amount.");
        basis.current = null;
        edited.current = keep;
        if (!keep) setLoadedAmount(r?.my_cover?.status === "cancelled" ? null : r?.my_cover?.price_zar ?? null);
      })
      .catch((e: any) => { if (live && generation === authGeneration()) setFailed({ key, message: e?.message || "Couldn't open this car", status: e?.status }); });
    return () => { live = false; request.abort(); basis.current = null; };
  }, [id, key, attempt, launch]);

  // Only read history status, preserving the draft cover. Scheduled orders wake once at reopening.
  const wakeAt = data?.wakeAt ?? null;
  const heldKey = data?.key === key && (data.historyArriving || data.processing || wakeAt !== null) ? key : null;
  useEffect(() => {
    if (!heldKey || !id || !focused) return;
    const generation = authGeneration();
    // Bounded (#839 re-review): stop on a terminal answer (403/404: not ours to see, or off the feed), after 5
    // failures in a row, or after 65 checks (~32 minutes).
    let timer: ReturnType<typeof setInterval> | undefined;
    let checks = 0;
    let failures = 0;
    const request = new AbortController();
    let pending = false;
    let cancelWake: (() => void) | undefined;
    const check = () => {
      if (++checks > 65) return clearInterval(timer);
      if (pending) return;
      pending = true;
      apiFetch(`/api/cover/submissions/${id}/history-arriving`, { signal: request.signal })
        .then((r: any) => {
          failures = 0;
          if (request.signal.aborted || typeof r?.history_arriving !== "boolean" || generation !== authGeneration()) return;
          setData((d) => (d && d.key === heldKey ? { ...d, ...historyState(r) } : d));
        })
        .catch((e: any) => {
          if (e?.status === 403 || e?.status === 404 || ++failures >= 5) {
            cancelWake?.();
            clearInterval(timer);
          }
        })
        .finally(() => { pending = false; });
    };
    if (wakeAt !== null) {
      cancelWake = scheduleOwnershipWake(wakeAt, check);
      return () => { cancelWake?.(); request.abort(); };
    }
    timer = setInterval(check, 30_000);
    return () => { clearInterval(timer); request.abort(); };
  }, [heldKey, id, focused, wakeAt]);

  const error = failed && failed.key === key ? failed.message : null;
  const errorStatus = error ? failed?.status ?? null : null;
  const current = !error && data && data.key === key ? data : null;
  const sub = current?.sub ?? null;
  const recorded = useRef<string | null>(null);
  useEffect(() => {
    if (!recordView || !focused || acting === "all" || !id || !current || current.sub?.id !== id
        || current.generation !== authGeneration() || recorded.current === key) return;
    recorded.current = key;
    // Only opened detail screens opt in. Placing a cover, a prefetch or a late result from a switched account
    // must never be registered as a view. A failed view request doesn't block opening the car.
    void apiFetch(`/api/cover/views/${encodeURIComponent(id)}`, { method: "PUT", generation: current.generation })
      .catch(() => {});  // silent-ok: apiFetch reports a failed request; a missed view never blocks opening the car
  }, [acting, current, focused, id, key, recordView]);

  // Only read the agent's own offer controls, never the car, photos or supplier reports.
  const checking = useRef<AbortController | null>(null);
  useEffect(() => () => { checking.current?.abort(); checking.current = null; }, [key, attempt, focused]);
  useCoverSignal(recordView && current && focused ? key : null, "version", async () => {
    if (!current || !key || current.generation !== authGeneration()) return "done";
    if (inflight.current || checking.current) return "busy";
    const request = new AbortController();
    checking.current = request;
    const stale = () => request.signal.aborted || key !== liveKey.current || current.generation !== authGeneration();
    try {
      const r = await apiFetch(`/api/cover/submissions/${id}?meta=1`, { signal: request.signal, generation: current.generation });
      if (stale()) return "done";
      if ((r.cover_revision ?? 0) !== (current.coverRevision ?? 0)) {
        // Do not attach the new revision to a price based on the previous inspection.
        setData(null);
        setFailed({ key, message: "The vehicle changed. Reload and review its condition before placing a cover." });
        return "done";
      }
      const mine = r.my_cover ?? null;
      setData(d => d?.key === key ? { ...d, mine, canPlace: r.can_place_cover === true,
        canDownloadCertificate: r.can_download_certificate === true } : d);
      if (!edited.current) setLoadedAmount(mine?.status === "cancelled" ? null : mine?.price_zar ?? null);
      return "done";
    } catch (e: any) {
      if (stale()) return "done";
      if (![401, 403, 404].includes(e?.status)) return "retry";
      setData(null);
      setFailed({ key, message: "This vehicle is no longer available.", status: e.status });
      return "done";
    } finally {
      if (checking.current === request) checking.current = null;
    }
  });
  const opening = !current && !error && !attempt && card && card.id === id && card.can_place_cover === true &&
    !card.my_cover && !card.needs_new_cover && typeof card.unseen === "boolean" &&
    typeof card.opening_revision === "number" && Number.isSafeInteger(card.opening_revision) && card.opening_revision >= 0 ? card : null;
  const values = carValues(sub ?? opening); // TransUnion's trade and retail, or the estimate, flagged (#704)

  /** Run one write for this session's car. False when refused, failed, or answered after the detail moved on. */
  const write = async (path: string, body: object | undefined, failText: string) => {
    if (!id || !current || inflight.current) return false;
    checking.current?.abort();
    inflight.current = true;
    const started = key;
    setBusy(true);
    try {
      await apiFetch(path, { method: "POST", ...(body ? { body: JSON.stringify(body) } : {}) });
      return liveKey.current === started;
    } catch (e: any) {
      if (liveKey.current === started) toast.error(failText, e);
      return false;
    } finally {
      inflight.current = false;
      setBusy(false);
    }
  };

  return {
    opening, sub, reports: current?.reports ?? [], hasTrustReport: current?.hasTrustReport ?? false, canDownloadCertificate: current?.canDownloadCertificate ?? false, historyMessage: current?.historyMessage ?? null, historyArriving: current?.historyArriving ?? false, mine: current?.mine ?? null,
    canPlace: current?.canPlace ?? false, feedUntil: current?.feedUntil ?? null, loading: !!id && !current && !error, error, errorStatus,
    retry: () => { setFailed(null); setAttempt((n) => n + 1); },
    // the steps start from the trade value: TransUnion's, or the estimate when it stands in (#704)
    val, setVal, adjust: (n: number) => {
      if (opening) basis.current = draftBasis(opening, opening.opening_revision);
      edited.current = true;
      const step = (amount: number | null | undefined) => Math.max(0, ((amount === undefined ? loadedAmount : amount) ?? values.trade ?? 0) + n);
      if (draft) draft.edit(step);
      else setLoadedAmount(step);
    },
    busy,
    /** A write is in flight (read synchronously, before `busy` has rendered). */
    pending: () => inflight.current,
    hint: coverHint(val, values.trade, values.retail, values.estimate),
    give: () => (val && current?.canPlace ? write(`/api/submissions/${id}/covers`, { price_zar: Math.round(val), cover_revision: current.coverRevision }, "Couldn't give the cover") : Promise.resolve(false)),
    decline: () => write(`/api/cover/submissions/${id}/decline`, undefined, "Couldn't decline"),
  };
}

export type CarDetail = ReturnType<typeof useCarDetail>;
