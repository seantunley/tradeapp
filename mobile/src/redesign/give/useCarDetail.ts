/** Give cover car detail (#6c / #6d): the car as a cover agent may see it, your cover, give or decline. */
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { useMountedDetailLease } from "../useMountedDetailLease";
import { sharedListsEnabled } from "../useSessionLists";

import { apiFetch } from "@/src/api";
import { authGeneration } from "@/src/context/authGeneration";
import { useSessionCoverPreview } from "../useSessionLists";
import { toast } from "@/src/components/feedback/toast";
import { carValues } from "@/src/features/vehicle/tuAnswer";

/** Where a cover sits against the TransUnion values (the prototype's hint, with one trade value). */
/** Where a cover sits against the trade value; against the estimated one when that stands in (#704). */
export function coverHint(val: number | null, trade: number | null, retail: number | null, estimate = false) {
  const tv = estimate ? "the estimated trade value" : "the trade value";
  if (!val) return "Inside the band is where most covers land";
  if (retail && val > retail) return estimate ? "Above the estimated retail. Double-check." : "Above retail. Double-check.";
  if (trade && val > trade * 1.05) return `Above ${tv}`;
  if (trade && val < trade * 0.95) return `Below ${tv}`;
  return trade ? `Close to ${tv}` : "";
}

/**
 * One car's detail, for one opening of it (review #234). `session` names that opening: the signed-in user, the acting
 * dealership and a counter bumped on every open. Data, errors and write results belong to the session they started
 * in; a reopen of the same car loads again, and its failure shows as an error, never as the last opening's data.
 * A write needs this session's detail loaded. One write at a time, guarded by a ref so a second tap in the same
 * frame (before `busy` renders) is refused; Previous / Next ask `pending()` too.
 */
export function useCarDetail(id: string | null, session = "") {
  const preview = useSessionCoverPreview(id);
  const { generation, scope, invalidate } = preview;
  const key = id ? JSON.stringify([scope, session, id]) : null;
  const [data, setData] = useState<{ key: string; sub: any; reports: any[]; mine: any; canPlace: boolean; feedUntil: string | null; at: number } | null>(null);
  const [val, setVal] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState<{ key: string; message: string; status?: number } | null>(null);
  const [attempt, setAttempt] = useState(0);
  const inflight = useRef(false);
  const flight = useRef<AbortController | null>(null);
  const permissionFence = useRef(0);
  const lastLoaded = useRef<string | null>(null);
  const liveKey = useRef<string | null>(key);
  useLayoutEffect(() => { liveKey.current = key; permissionFence.current += 1; lastLoaded.current = null; }, [key]);
  // Unmounted (the row shut or switched, a filter dropped it, another list or dealership): a write still in flight
  // answers as stale, so it never moves on from a car that is no longer open (review #618).
  useEffect(() => () => { liveKey.current = null; }, []);

  useEffect(() => {
    if (!id || !key) return;
    let live = true;
    const controller = new AbortController();
    flight.current = controller;
    const started = Date.now(), fence = permissionFence.current;
    apiFetch(`/api/cover/submissions/${id}`, { signal: controller.signal, generation })
      .then((r: any) => {
        if (!live || controller.signal.aborted || fence !== permissionFence.current || liveKey.current !== key || generation !== authGeneration()) return;
        if (r?.submission?.id !== id) throw new Error("Invalid vehicle response");
        setData({ key, sub: r?.submission, reports: r?.report_orders ?? [], mine: r?.my_cover ?? null,
          canPlace: r?.can_place_cover !== false, feedUntil: r?.feed_until ?? null, at: started }); // #454: false once it left the live feed or the deal concluded
        setFailed(null);
        if (lastLoaded.current !== key) setVal(r?.my_cover?.price_zar ?? null);
        lastLoaded.current = key;
      })
      .catch((e: any) => {
        if (!live || controller.signal.aborted || fence !== permissionFence.current || liveKey.current !== key || generation !== authGeneration()) return;
        if ([401, 403, 404].includes(e?.status)) { permissionFence.current += 1; lastLoaded.current = null; invalidate(); setData(null); setVal(null); }
        setFailed({ key, message: e?.message || "Couldn't open this car", status: e?.status });
      }).finally(() => { if (flight.current === controller) flight.current = null; });
    return () => { live = false; controller.abort(); if (flight.current === controller) flight.current = null; };
  }, [id, key, attempt, generation, invalidate]);

  const error = failed && failed.key === key ? failed.message : null;
  const errorStatus = error ? failed?.status ?? null : null;
  const current = data && data.key === key ? data : null;
  useMountedDetailLease(sharedListsEnabled(), key, current?.at ?? null, () => {
    if (!flight.current && !inflight.current) setAttempt(n => n + 1);
  }, () => {
    permissionFence.current += 1; lastLoaded.current = null;
    flight.current?.abort(); flight.current = null; invalidate();
    setData(null); setVal(null); if (key) setFailed({ key, message: "Access must be rechecked." });
  });
  const sub = current?.sub ?? null;
  const values = carValues(sub); // TransUnion's trade and retail, or the estimate, flagged (#704)

  /** Run one write for this session's car. False when refused, failed, or answered after the detail moved on. */
  const write = async (path: string, body: object | undefined, failText: string) => {
    if (!id || !current || error || liveKey.current !== key || inflight.current || generation !== authGeneration()) return false;
    inflight.current = true;
    const started = key, fence = permissionFence.current;
    setBusy(true);
    try {
      await apiFetch(path, { method: "POST", generation, ...(body ? { body: JSON.stringify(body) } : {}) });
      return liveKey.current === started && generation === authGeneration() && fence === permissionFence.current;
    } catch (e: any) {
      if (liveKey.current === started && generation === authGeneration()) toast.error(failText, e);
      return false;
    } finally {
      inflight.current = false;
      setBusy(false);
    }
  };

  return {
    preview: !error && !current && preview.snapshot?.value.submission.id === id ? preview.snapshot.value.submission : null,
    sub, reports: current?.reports ?? [], mine: current?.mine ?? null, canPlace: !error && (current?.canPlace ?? false), feedUntil: current?.feedUntil ?? null, loading: !!id && !current && !error, error, errorStatus,
    retry: () => { if (!flight.current) { setFailed(null); setAttempt((n) => n + 1); } },
    // the steps start from the trade value: TransUnion's, or the estimate when it stands in (#704)
    val, setVal, adjust: (n: number) => setVal((v) => Math.max(0, (v ?? values.trade ?? 0) + n)),
    busy,
    /** A write is in flight (read synchronously, before `busy` has rendered). */
    pending: () => inflight.current,
    hint: coverHint(val, values.trade, values.retail, values.estimate),
    give: () => (val ? write(`/api/submissions/${id}/covers`, { price_zar: Math.round(val) }, "Couldn't give the cover") : Promise.resolve(false)),
    decline: () => write(`/api/cover/submissions/${id}/decline`, undefined, "Couldn't decline"),
  };
}

export type CarDetail = ReturnType<typeof useCarDetail>;
