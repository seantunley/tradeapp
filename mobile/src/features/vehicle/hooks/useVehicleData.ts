import { measurePhase } from "@/src/utils/performancePhases";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { useMountedDetailLease } from "@/src/redesign/useMountedDetailLease";
import { Platform, Alert } from "react-native";
import { toast } from "@/src/components/feedback/toast";
import { apiFetch } from "@/src/api";
import { authGeneration } from "@/src/context/authGeneration";
import { sharedListsEnabled, useReadScope, useSessionOwnerPreview } from "@/src/redesign/useSessionLists";
import { type KredoHistory, type CoverOffer, type CartrustReport } from "@/src/features/vehicle/vehicleTypes";
import type { useVehicleCore } from "@/src/features/vehicle/hooks/useVehicleCore";
import type { useVehicleIdentity } from "@/src/features/vehicle/hooks/useVehicleIdentity";
import type { useVehicleDeal } from "@/src/features/vehicle/hooks/useVehicleDeal";

/** The parts of a car's record that arrive after it opens (#513; backend routes/submissions.py _MEDIA). */
export const MEDIA_KEYS = ["photos", "license_disk_photo", "submitter_profile_pic", "submitter_cover_photo"] as const;
export const keepMedia = (s: any) => Object.fromEntries(MEDIA_KEYS.filter((k) => s?.[k] !== undefined).map((k) => [k, s[k]]));
/** No record the server sends carries the media (#546): one for the same car keeps the media already here,
 *  unless it names them itself (a /media snapshot does, to clear one). Another car's record replaces everything. */
export const sameCar = (prev: any, s: any) => (s && prev && prev.id === s.id ? { ...keepMedia(prev), ...s } : s);
/** A /media answer is the whole snapshot: a key it leaves out is cleared, so a removed image goes (#513 review). */
const mediaSnapshot = (m: any) => Object.fromEntries(MEDIA_KEYS.map((k) => [k, m?.[k]]));

/** Loading the submission, Kredo history, CarTrust status and cover offers. */
export function useVehicleData(prev: ReturnType<typeof useVehicleCore> & ReturnType<typeof useVehicleIdentity> & ReturnType<typeof useVehicleDeal>) {
  const {
    id,
    isAdmin,
    isCoverMode,
    sub,
    setSub,
    setLoading,
    kredoHistory,
    setKredoHistory,
    setKredoLoading,
    setCoverOffers,
    setCoverOffersOpen,
    setPriceHistoryOpen,
    setCoverMeta,
    cartrust,
    setCartrust,
  } = prev;
  const [cartrustLoading, setCartrustLoading] = useState(false);
  /** The Kredo VIN accident / claim history: the cached result, or a live lookup when `refresh` is set. */
  const fetchKredoHistory = async (refresh = false) => {
    if (!sub?.id || !sub.vin) return;
    setKredoLoading(true);
    try {
      const r = await apiFetch("/api/kredo/vin-history", {
        method: "POST",
        body: JSON.stringify({
          vin: sub.vin.trim().toUpperCase(),
          submission_id: sub.id,
          refresh,
        }),
      });
      setKredoHistory(r as KredoHistory);
    } catch (e: any) {
      toast.error("Couldn't fetch the accident history", e, "Could not fetch the accident history.");
    } finally {
      setKredoLoading(false);
    }
  };
  const [loadError, setLoadError] = useState<string | null>(null);
  const [expired, setExpired] = useState(false);
  const [authorizedAt, setAuthorizedAt] = useState<number | null>(null);
  const permissionFence = useRef(0);
  // The record opens without its photos (about 0.2 MB instead of 4), so the page shows at once; the photos follow from
  // /media (the effect below). A reload keeps the photos already here for the same car until its own media arrive (#513).
  // Both belong to one car, user and acting dealership (`scope`: the session and the X-Dealership-Id a read is sent
  // under, api.ts); a change of any of them clears the record and its media at once and loads again (#514 review).
  const { scope, generation } = useReadScope();
  const { invalidate } = useSessionOwnerPreview(id ?? null);
  const [mediaLoad, setMediaLoad] = useState(0); // one per applied record: each fetches its car's media afresh
  const applySub = useCallback((s: any) => {
    if (s === undefined) return;
    setSub((prev: any) => sameCar(prev, s));
    setLoading(false);
    if (s?.id) setMediaLoad((n) => n + 1);
    setLoadError(null); setExpired(false);
  }, []);
  // The latest record's media, for this car, user and acting dealership only: a newer load, another car or a change of
  // user or dealership aborts the request in flight, and an aborted answer is never applied. 401/403 clears the
  // media; any other failure leaves the page working without them, and a reload tries again (#513 review).
  const mediaId = sub?.id;
  const mediaFlight = useRef<AbortController | null>(null);
  useEffect(() => {
    if (!mediaId) return;
    const c = new AbortController();
    mediaFlight.current = c;
    const put = (m: any) => setSub((p: any) => (p?.id === mediaId ? { ...p, ...mediaSnapshot(m) } : p));
    measurePhase("vehicle_media", "optional", c.signal, () => apiFetch(`/api/submissions/${mediaId}/media`, { signal: c.signal, generation })).then(
      (r: any) => { if (!c.signal.aborted && generation === authGeneration()) put(r?.media); },
      (e: any) => { if (!c.signal.aborted && generation === authGeneration() && [401, 403, 404].includes(e?.status)) put(null); },
    );
    return () => c.abort();
  }, [mediaId, mediaLoad, scope, generation, setSub]);
  const clearDetail = useCallback(() => {
    permissionFence.current += 1;
    mediaFlight.current?.abort(); invalidate();
    setSub(null); setAuthorizedAt(null); setCoverOffers([]); setKredoHistory(null); setCartrust(null); setCoverMeta(null);
    setCoverOffersOpen(false); setPriceHistoryOpen(false);
  }, [invalidate, setSub, setCoverOffers, setKredoHistory, setCartrust, setCoverMeta, setCoverOffersOpen, setPriceHistoryOpen]);
  const failSub = useCallback((e: any) => {
    // 404 = the submission has been purged (retention window elapsed or an admin deleted it). Treat this as a soft
    // "expired" state: clear the stale sub so we can't accidentally show data from a previously-viewed vehicle, mark
    // the flag so the UI can render the "file expired" page, which says it all (no toast on top, #621).
    const msg: string = (e?.message || "").toLowerCase();
    const is404 = e?.status === 404 || msg.includes("not found") || msg.includes("404") || msg.includes("submission not found");
    if (is404 || [401, 403].includes(e?.status)) clearDetail();
    if (is404) {
      setSub(null);
      setExpired(true);
    } else {
      if (e?.status === 401 || e?.status === 403) setSub(null); // no access any more: nothing of the car stays
      setLoadError(e?.message || "Could not load this vehicle.");
    }
    setLoading(false);
  }, [clearDetail]);
  // Reset all sub-scoped state when the route id, user or acting dealership changes, so the previously-viewed vehicle
  // (or this one as another scope saw it, photos included) can never bleed into the current render (this used to
  // briefly show FB-000140 when the user navigated to an expired FB-000105, until the fetch completed and the 404 was
  // swallowed).
  const view = `${id}|${scope}`;
  const [seenView, setSeenView] = useState(view);
  useLayoutEffect(() => { permissionFence.current += 1; return () => { permissionFence.current += 1; }; }, [view]);
  if (view !== seenView) {
    setSeenView(view);
    if (id) {
      setSub(null);
      setAuthorizedAt(null); setKredoHistory(null); setCartrust(null); setCoverMeta(null);
      setCoverOffers([]);
      setCoverOffersOpen(false);
      setPriceHistoryOpen(false);
      setLoadError(null);
      setExpired(false);
      setLoading(true);
    }
  }
  // One light read in flight per screen: each load (on open, on a change of scope, or a reload) aborts the one before,
  // and the media read in flight, so only the newest answer is applied and a late older one can't replace it, its
  // photos (the licence disc's included, #540 review) or start a media load; the newest answer fetches the media again.
  // readSub sets state only once its answer arrives, so the open/scope effect never sets state synchronously (the
  // view change above already reset the error and expired flags); a manual reload resets them first (loadSub).
  const flight = useRef<AbortController | null>(null);
  // (State is set only in the .then callbacks, as in the media effect above: the lint counts an async body as synchronous.)
  const readSub = useCallback((background = false): Promise<void> => {
    if (background && flight.current && !flight.current.signal.aborted) return Promise.resolve();
    flight.current?.abort();
    mediaFlight.current?.abort();
    if (!id) return Promise.resolve();
    const c = new AbortController();
    flight.current = c;
    const started = Date.now(), fence = permissionFence.current;
    return apiFetch(`/api/submissions/${id}?light=1${background ? "&revalidate=1" : ""}`, { signal: c.signal, generation }).then(
      (r: any) => {
        if (c.signal.aborted || generation !== authGeneration() || fence !== permissionFence.current) return;
        if (r?.submission?.id !== id) { failSub(new Error("Invalid vehicle response")); return; }
        applySub(r.submission); setAuthorizedAt(started);
      },
      (e: any) => { if (!c.signal.aborted && generation === authGeneration() && fence === permissionFence.current) failSub(e); },
    ).finally(() => { if (flight.current === c) flight.current = null; });
  }, [id, generation, applySub, failSub]);
  const loadSub = useCallback(() => {
    setLoadError(null);
    setExpired(false);
    return readSub();
  }, [readSub]);
  useEffect(() => {
    void readSub();
    return () => flight.current?.abort();
  }, [readSub, scope]);
  useMountedDetailLease(sharedListsEnabled() && !!id, view, authorizedAt, () => { void readSub(true); }, () => {
    flight.current?.abort(); flight.current = null; clearDetail(); setLoadError("Access must be rechecked."); setLoading(false);
  });
  // Auto-load cached Kredo VIN history for admins on mount. `cache_only`
  // means we NEVER hit Kredo on page load — only surface a previously
  // fetched result. The user has to click the button to make a fresh call.
  useEffect(() => {
    if (!isAdmin || !sub?.id || !sub.vin) return;
    if (sub.vin.trim().toUpperCase() === "TBC") return;
    const c = new AbortController(), fence = permissionFence.current;
    (async () => {
      try {
        const r = await apiFetch("/api/kredo/vin-history", {
          signal: c.signal, generation,
          method: "POST",
          body: JSON.stringify({
            vin: sub.vin!.trim().toUpperCase(),
            submission_id: sub.id,
            cache_only: true,
          }),
        });
        if (r?.result && !c.signal.aborted && fence === permissionFence.current && generation === authGeneration()) setKredoHistory(r as KredoHistory);
      } catch {
        // Silent — the manual "Fetch" button remains available in the UI.
      }
    })();
    return () => c.abort();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isAdmin, sub?.id, sub?.vin, scope, generation]);
  // Load CarTrust status on mount (dealer + admin), then poll while
  // either the report itself OR the NaTIS ownership feed is still
  // pending. When the NaTIS query flips from pending → populated we
  // pop a one-shot success alert so the dealer knows the disc-owner
  // data has landed and the tile now has more to show.
  const cartrustPrevRef = useRef<{ status?: string; ownership?: string }>({});
  const cartrustSubId = sub?.id;
  const loadCartrustStatus = useCallback(async () => {
    if (!cartrustSubId) return;
    const fence = permissionFence.current;
    try {
      const r = await apiFetch(`/api/kredo/cartrust/status/${cartrustSubId}`, { generation });
      if (fence !== permissionFence.current || generation !== authGeneration()) return;
      const next = (r?.report as CartrustReport | null) || null;
      // Detect NaTIS pending → populated transition.
      const prev = cartrustPrevRef.current;
      const wasPending = prev.status === "completed" && prev.ownership === "pending";
      const nowPopulated =
        next?.status === "completed" && next?.ownership_status === "populated";
      if (wasPending && nowPopulated) {
        toast.success("Ownership history ready", "The registered owner history for this VIN is in. Open the ownership report to see it.");
      }
      cartrustPrevRef.current = {
        status: next?.status,
        ownership: next?.ownership_status || undefined,
      };
      setCartrust(next);
    } catch {
      // Silent — the polling loop will try again on the next tick.
    }
  }, [cartrustSubId, scope, generation]);
  useEffect(() => {
    if (!sub?.id) return;
    loadCartrustStatus();
  }, [sub?.id, loadCartrustStatus]);
  useEffect(() => {
    if (!sub?.id) return;
    // Keep polling while the report itself is still processing OR
    // (report done but NaTIS owners feed is still pending). Once
    // both are settled we stop the timer to avoid unnecessary calls.
    const stillPending =
      cartrust?.status === "pending" ||
      (cartrust?.status === "completed" && cartrust?.ownership_status === "pending");
    if (!stillPending) return;
    // Poll every 8 s for at most 15 minutes, then stop (APP-14: it polled for as long as the screen stayed
    // open). Reopening the vehicle checks again.
    let polls = 0;
    const t = setInterval(() => {
      polls += 1;
      if (polls > 112) return clearInterval(t);
      loadCartrustStatus();
    }, 8000);
    return () => clearInterval(t);
  }, [sub?.id, cartrust?.status, cartrust?.ownership_status, loadCartrustStatus]);
  // Load Cover Offers received on this submission — backend gates the
  // response so pricing agents / other dealers get [] here.
  const coverSubId = sub?.id;
  const loadCoverOffers = useCallback(async () => {
    if (!coverSubId) return;
    const fence = permissionFence.current;
    try {
      const r = await apiFetch(`/api/submissions/${coverSubId}/covers`, { generation });
      if (fence !== permissionFence.current || generation !== authGeneration()) return;
      setCoverOffers((r?.covers as CoverOffer[]) || []);
    } catch {
      // 403s expected for non-owners; ignore.
    }
  }, [coverSubId, scope, generation]);
  useEffect(() => {
    loadCoverOffers();
  }, [loadCoverOffers]);
  // Cover-mode: pull my own cover from the cover endpoint.
  const loadCoverMeta = useCallback(async () => {
    if (!coverSubId || !isCoverMode) return;
    const fence = permissionFence.current;
    try {
      const r = await apiFetch(`/api/cover/submissions/${coverSubId}`, { generation });
      if (fence !== permissionFence.current || generation !== authGeneration()) return;
      setCoverMeta({
        my_cover: r?.my_cover || null,
        can_place: r?.can_place_cover !== false, // #454
      });
    } catch {
      // Non-agents will get 403 — leave meta null so the bottom bar
      // stays hidden.
    }
  }, [coverSubId, isCoverMode, scope, generation]);
  useEffect(() => {
    loadCoverMeta();
  }, [loadCoverMeta]);
  const orderCartrust = async () => {
    if (!sub?.id) return;
    setCartrustLoading(true);
    try {
      const r = await apiFetch("/api/kredo/cartrust/order", {
        method: "POST",
        body: JSON.stringify({ submission_id: sub.id }),
      });
      setCartrust((r?.report as CartrustReport | null) || null);
      const msg =
        "Ownership report ordered. It can take " +
        "a few minutes. The report card will update automatically when it's ready.";
      toast.success("Ownership report ordered", msg);
    } catch (e: any) {
      toast.error("Couldn't order the ownership report", e, "Could not place the order.");
    } finally {
      setCartrustLoading(false);
    }
  };

  return {
    cartrustLoading,
    setCartrustLoading,
    fetchKredoHistory,
    loadError,
    setLoadError,
    expired,
    setExpired,
    loadSub,
    cartrustPrevRef,
    cartrustSubId,
    loadCartrustStatus,
    coverSubId,
    loadCoverOffers,
    loadCoverMeta,
    orderCartrust,
  };
}
