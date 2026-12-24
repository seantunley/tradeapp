import { NOT_CONFIRMED, ownershipMessage, ownershipWake, scheduleOwnershipWake } from "@/src/utils/ownershipSchedule";
import { useCallback, useEffect, useRef, useState } from "react";
import { Platform, Alert } from "react-native";
import { toast } from "@/src/components/feedback/toast";
import { apiFetch } from "@/src/api";
import { resolveReconPhotos } from "@/src/utils/vehicle-detail";
import { useDesk } from "@/src/redesign/tokens";
import { useAuth } from "@/src/context/AuthContext";
import { useActingDealership } from "@/src/features/groups/DealershipSwitcher";
import { type KredoHistory, type CoverOffer, type CoverActivitySummary, type CartrustReport } from "@/src/features/vehicle/vehicleTypes";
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
    setCartrust,
  } = prev;
  const [cartrustArriving, setCartrustArriving] = useState(false);
  const [ownershipArriving, setOwnershipArriving] = useState(false);
  const [wakeAt, setWakeAt] = useState<number | null>(null);
  const [cartrustLoading, setCartrustLoading] = useState(false);
  /** The Kredo VIN accident / claim history: the cached result, or a live lookup when `refresh` is set. */
  // Never `refresh`: an answer the car already has (a reply that was lost) is returned, not paid for again (#1499).
  const fetchKredoHistory = async () => {
    if (!sub?.id || !sub.vin) return;
    setKredoLoading(true);
    try {
      const r = await apiFetch("/api/kredo/vin-history", {
        method: "POST",
        body: JSON.stringify({
          vin: sub.vin.trim().toUpperCase(),
          submission_id: sub.id,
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
  const [totalCoverOffers, setTotalCoverOffers] = useState<number | null>(null);
  // The light record can include the complete authorised gallery of display links.
  // Otherwise /media follows, keeping this car's current photos until its own media arrive (#513).
  // Both belong to one car, user and acting dealership (`scope`: the session and the X-Dealership-Id a read is sent
  // under, api.ts); a change of any of them clears the record and its media at once and loads again (#514 review).
  const { user } = useAuth();
  const acting = useActingDealership();
  const scope = `${user?.id ?? ""}|${acting ?? ""}`;
  const [mediaLoad, setMediaLoad] = useState<{ bundled?: string }>({});
  const applySub = useCallback((s: any, media: unknown) => {
    if (s === undefined) return;
    const bundled = media != null && typeof media === "object" && !Array.isArray(media);
    // An empty snapshot is authoritative too. Never keep a removed image
    // or copy unrelated response fields into the vehicle.
    setSub((prev: any) => bundled ? { ...s, ...mediaSnapshot(media) } : sameCar(prev, s));
    setLoading(false);
    if (s?.id) setMediaLoad({ bundled: bundled ? s.id : undefined });
  }, []);
  // The latest record's media, for this car, user and acting dealership only: a newer load, another car or a change of
  // user or dealership aborts the request in flight, and an aborted answer is never applied. 401/403 clears the
  // media; any other failure leaves the page working without them, and a reload tries again (#513 review).
  const mediaId = sub?.id;
  const mediaFlight = useRef<AbortController | null>(null);
  useEffect(() => {
    if (!mediaId || mediaLoad.bundled === mediaId) return;
    const c = new AbortController();
    mediaFlight.current = c;
    const put = (m: any) => setSub((p: any) => (p?.id === mediaId ? { ...p, ...mediaSnapshot(m) } : p));
    apiFetch(`/api/submissions/${mediaId}/media`, { signal: c.signal }).then(
      (r: any) => { if (!c.signal.aborted) put(r?.media); },
      (e: any) => { if (!c.signal.aborted && (e?.status === 401 || e?.status === 403)) put(null); },
    );
    return () => c.abort();
  }, [mediaId, mediaLoad, scope, setSub]);
  const failSub = useCallback((e: any) => {
    // 404 = the submission has been purged (retention window elapsed or an admin deleted it). Treat this as a soft
    // "expired" state: clear the stale sub so we can't accidentally show data from a previously-viewed vehicle, mark
    // the flag so the UI can render the "file expired" page, which says it all (no toast on top, #621).
    const msg: string = (e?.message || "").toLowerCase();
    const is404 = msg.includes("not found") || msg.includes("404") || msg.includes("submission not found");
    if (is404) {
      setSub(null);
      setExpired(true);
    } else {
      if (e?.status === 401 || e?.status === 403) setSub(null); // no access any more: nothing of the car stays
      setLoadError(e?.message || "Could not load this vehicle.");
    }
    setLoading(false);
  }, []);
  // Reset all sub-scoped state when the route id, user or acting dealership changes, so the previously-viewed vehicle
  // (or this one as another scope saw it, photos included) can never bleed into the current render (this used to
  // briefly show FB-000140 when the user navigated to an expired FB-000105, until the fetch completed and the 404 was
  // swallowed).
  const view = `${id}|${scope}`;
  const [seenView, setSeenView] = useState(view);
  if (view !== seenView) {
    setSeenView(view);
    setCartrust(null);
    setWakeAt(null);
    setOwnershipArriving(false);
    setCartrustArriving(false);
    setCartrustLoading(false);
    if (id) {
      setSub(null);
      setCoverOffers([]);
      setCoverMeta(null);
      setTotalCoverOffers(null);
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
  const readSub = useCallback((): Promise<boolean> => {
    flight.current?.abort();
    mediaFlight.current?.abort();
    if (!id) return Promise.resolve(false);
    const c = new AbortController();
    flight.current = c;
    const gallery = !isAdmin && !isCoverMode;
    return apiFetch(`/api/submissions/${id}?light=1&recon_links=1${gallery ? "&gallery=1" : ""}`, { signal: c.signal }).then(
      (r: any) => {
        if (c.signal.aborted) return false;
        if (!r?.submission) { failSub(new Error("The vehicle response was empty.")); return false; }
        applySub(resolveReconPhotos(r.submission), gallery && r.submission.id === id ? r.media : undefined);
        return true;
      },
      (e: any) => { if (!c.signal.aborted) failSub(e); return false; },
    );
  }, [id, isAdmin, isCoverMode, applySub, failSub]);
  const loadSub = useCallback(() => {
    setLoadError(null);
    setExpired(false);
    return readSub();
  }, [readSub]);
  useEffect(() => {
    void readSub();
    return () => flight.current?.abort();
  }, [readSub, scope]);
  // Auto-load cached Kredo VIN history for admins on mount. `cache_only`
  // means we NEVER hit Kredo on page load — only surface a previously
  // fetched result. The user has to click the button to make a fresh call.
  useEffect(() => {
    if (!isAdmin || !sub?.id || !sub.vin) return;
    if (sub.vin.trim().toUpperCase() === "TBC") return;
    (async () => {
      try {
        const r = await apiFetch("/api/kredo/vin-history", {
          method: "POST",
          body: JSON.stringify({
            vin: sub.vin!.trim().toUpperCase(),
            submission_id: sub.id,
            cache_only: true,
          }),
        });
        if (r?.result) setKredoHistory(r as KredoHistory);
      } catch { /* silent-ok: apiFetch reports a failed request; the Fetch button stays available */ }
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isAdmin, sub?.id, sub?.vin]);
  // Load CarTrust status on mount (dealer + admin), then poll the small status read while the report is pending or
  // its ownership enrichment is still arriving. First delivery opens the report; a one-shot
  // toast says the reports are ready.
  const reportRead = useRef<symbol | null>(null);
  const pollCartrust = cartrustArriving || ownershipArriving;
  const cartrustPrevRef = useRef<{ arriving?: boolean }>({});
  const cartrustSubId = sub?.id;
  const applyCartrust = useCallback((r: any) => {
    if (!r) return;
    const next: CartrustReport | null = r.report ? {
      ...r.report, ownership_stage: r.ownership_stage ?? r.report.ownership_stage,
      ownership_resumes_at: r.ownership_resumes_at ?? r.report.ownership_resumes_at,
      ownership_next_check_at: r.ownership_next_check_at ?? r.report.ownership_next_check_at,
    } : null;
    const scheduled = next?.ownership_stage === "scheduled";
    const arriving = !scheduled && r.arriving === true;
    setWakeAt(ownershipWake(next));
    setOwnershipArriving(!scheduled && (r.ownership_arriving === true || next?.ownership_stage === "processing"));
    if (cartrustPrevRef.current.arriving && !arriving && next?.status === "completed") {
      toast.success("Report ready", "The available vehicle report is ready to open.");
    }
    cartrustPrevRef.current = { arriving };
    setCartrustArriving(arriving);
    setCartrust(next);
  }, [setCartrust]);
  // A delayed read must never replace a newer order, or follow the dealer to a different car.
  const loadCartrustStatus = useCallback(() => {
    if (!cartrustSubId) return;
    const read = Symbol();
    reportRead.current = read;
    return apiFetch(`/api/kredo/cartrust/status/${cartrustSubId}`)
      .then((r) => { if (read === reportRead.current) applyCartrust(r); })
      .catch(() => {});  // silent-ok: apiFetch reports a failure, the next visit or active poll retries
  }, [cartrustSubId, applyCartrust]);
  useEffect(() => {
    cartrustPrevRef.current = {};
    loadCartrustStatus();
    return () => { reportRead.current = null; };
  }, [loadCartrustStatus, view]);
  useEffect(() => {
    if (!sub?.id || cartrustLoading) return;
    if (wakeAt !== null) return scheduleOwnershipWake(wakeAt, loadCartrustStatus);
    // Never poll indefinitely. A later delivery still has its own notification.
    if (!pollCartrust) return;
    let polls = 0;
    const t = setInterval(() => {
      polls += 1;
      if (polls > 65) return clearInterval(t);
      loadCartrustStatus();
    }, 30000);
    return () => clearInterval(t);
  }, [sub?.id, pollCartrust, loadCartrustStatus, wakeAt, cartrustLoading]);
  // Load Cover Offers received on this submission — backend gates the
  // response so pricing agents / other dealers get [] here.
  // They are asked for with the car, not after it. Once the car's own read has failed there is no car to ask about,
  // so what came back goes, and a retry asks for both again.
  const coverSubId = expired || loadError ? sub?.id : id;
  const coverFlight = useRef<AbortController | null>(null);
  const coverScope = `${view}|${coverSubId ?? ""}`;
  const activityScope = useRef<string | null>(null);
  const coverVersion = useRef<string | null>(null);
  const coverDenied = useRef(false);
  const desktop = useDesk() && !isAdmin && !isCoverMode;
  const [activitySnapshot, setActivitySnapshot] = useState<{ scope: string; summary: CoverActivitySummary | null; loadedAt: string | null; open?: number } | null>(null);
  const loadCoverOffers = useCallback(async (withActivity = false) => {
    if (!coverSubId) { // no car, or its own read failed: covers that answered early must not wait for a retry (#1515)
      setCoverOffers([]);
      setTotalCoverOffers(null);
      setActivitySnapshot(null);
      return false;
    }
    // After opening the desk, subsequent reloads for this car (including a sale conflict) keep the same payload.
    if (withActivity) activityScope.current = coverScope;
    const query = activityScope.current === coverScope ? "?activity=1" : "";
    coverFlight.current?.abort();
    const request = new AbortController();
    coverFlight.current = request;
    coverDenied.current = false;
    try {
      const r = await apiFetch(`/api/submissions/${coverSubId}/covers${query}`, { signal: request.signal });
      if (request.signal.aborted) return false;
      coverVersion.current = r?.change_version ?? null;
      setCoverOffers((r?.covers as CoverOffer[]) || []);
      setActivitySnapshot({ scope: coverScope, summary: r?.activity ?? null, loadedAt: new Date().toISOString(), open: r?.counts?.open });
      setTotalCoverOffers(typeof r?.counts?.all === "number" ? r.counts.all : null);
      return true;
    } catch (error: any) {
      if (!request.signal.aborted) {
        coverVersion.current = null;
        if ([401, 403, 404].includes(error?.status)) {
          coverDenied.current = true;
          setCoverOffers([]);
          setTotalCoverOffers(null);
        }
        setActivitySnapshot({ scope: coverScope, summary: null, loadedAt: null });
      }
      return false;
    } finally {
      if (coverFlight.current === request) coverFlight.current = null;
    }
  }, [coverScope, coverSubId, setCoverOffers]);
  const checkCovers = async (version: string | null): Promise<"busy" | "done" | "retry"> => {
    if (coverFlight.current) return "busy";
    if (version && coverVersion.current === version) return "done";
    const success = await loadCoverOffers(desktop);
    return success || coverDenied.current ? "done" : "retry";
  };
  useEffect(() => {
    let active = true;
    coverVersion.current = null;
    // Request the confirmed price revisions in the initial desktop read.
    queueMicrotask(() => { if (active) void loadCoverOffers(desktop); });
    return () => { active = false; coverFlight.current?.abort(); };
  }, [loadCoverOffers, scope, desktop]);
  // Cover mode already loaded the vehicle. Only refresh this dealer's controls.
  const metaFlight = useRef<AbortController | null>(null);
  const loadedId = sub?.id;
  const loadCoverMeta = useCallback(async () => {
    if (!loadedId || !isCoverMode) return;
    metaFlight.current?.abort();
    const request = new AbortController();
    metaFlight.current = request;
    try {
      const r = await apiFetch(`/api/cover/submissions/${loadedId}?meta=1`, { signal: request.signal });
      if (request.signal.aborted) return;
      setCoverMeta({
        cover_revision: r?.cover_revision,
        my_cover: r?.my_cover?.status === "cancelled" ? null : r?.my_cover || null,
        can_place: r?.can_place_cover !== false, // #454
      });
    } catch { /* silent-ok: a 403 for someone who is not a pricing agent is expected; the bottom bar stays hidden */ }
  }, [loadedId, isCoverMode, setCoverMeta]);
  useEffect(() => {
    loadCoverMeta();
    return () => metaFlight.current?.abort();
  }, [loadCoverMeta, scope]);
  const orderCartrust = async () => {
    if (!sub?.id) return;
    const order = Symbol();
    reportRead.current = order;
    setCartrustLoading(true);
    try {
      const r = await apiFetch("/api/kredo/cartrust/order", {
        method: "POST",
        body: JSON.stringify({ submission_id: sub.id }),
      });
      if (order !== reportRead.current) return;
      applyCartrust({ ...r, arriving: r?.arriving ?? r?.report?.status !== "completed" });
      if (r?.status === "ordering") {  // an earlier order the supplier hasn't confirmed: never said to have gone through (#1499)
        toast.info("Ownership report not confirmed yet", NOT_CONFIRMED);
        return;
      }
      const msg = ownershipMessage(r?.ownership_stage ? r : r?.report) ??
        "Ownership report ordered. Available information will be shown as soon as it arrives. The Trust Report and the report card " +
        "update automatically when it's ready.";
      toast.success("Ownership report ordered", msg);
    } catch (e: any) {
      if (order !== reportRead.current) return;
      setCartrustLoading(false);
      loadCartrustStatus();
      toast.error("Couldn't order the ownership report", e, "Could not place the order.");
    } finally {
      if (order === reportRead.current) setCartrustLoading(false);
    }
  };

  return {
    cartrustLoading,
    cartrustArriving,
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
    checkCovers,
    loadCoverOffers,
    coverActivity: activitySnapshot?.scope === coverScope ? activitySnapshot.summary : null,
    openCoverCount: activitySnapshot?.scope === coverScope ? activitySnapshot.open : undefined,
    coversLoadedAt: activitySnapshot?.scope === coverScope ? activitySnapshot.loadedAt : undefined,
    totalCoverOffers,
    loadCoverMeta,
    orderCartrust,
  };
}
