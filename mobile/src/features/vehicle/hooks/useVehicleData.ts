import { useCallback, useEffect, useRef, useState } from "react";
import { useLoadOnOpen } from "@/src/hooks/useLoadOnOpen";
import { Platform, Alert } from "react-native";
import { apiFetch } from "@/src/api";
import { type KredoHistory, type CoverOffer, type CartrustReport } from "@/src/features/vehicle/vehicleTypes";
import type { useVehicleCore } from "@/src/features/vehicle/hooks/useVehicleCore";
import type { useVehicleIdentity } from "@/src/features/vehicle/hooks/useVehicleIdentity";
import type { useVehicleDeal } from "@/src/features/vehicle/hooks/useVehicleDeal";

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
  // Per-fetch price the dealer pays for a live Kredo VIN accident /
  // claim history lookup. Cache hits are free — the charge is recorded
  // exactly once per submission by the backend. Kept in sync with
  // KREDO_VIN_HISTORY_DEALER_COST_ZAR on the server.
  const KREDO_VIN_HISTORY_DEALER_COST_ZAR = 100;
  const fetchKredoHistory = async (refresh = false, opts?: { skipConfirm?: boolean }) => {
    if (!sub?.id || !sub.vin) return;
    // Dealers must explicitly accept the R100 charge — only when this
    // will actually hit Kredo (i.e., no cache yet OR they tapped Refresh).
    // When invoked from the unified "Order a VIN-Linked Report" flow the
    // dealer has already confirmed the charge in the modal, so skip the
    // second confirmation to avoid double-prompting.
    const willBill = !isAdmin && (refresh || !kredoHistory);
    if (willBill && !opts?.skipConfirm) {
      // React Native Web's Alert.alert() polyfill silently discards
      // multi-button `onPress` callbacks, so the confirmation Promise
      // never resolves on web (the button click just did nothing).
      // Branch on Platform to use the native `window.confirm()` there,
      // and keep the rich Alert on iOS/Android.
      const confirmMessage =
        `A live Kredo VIN accident-and-claim check for ${sub.vin} will be added to your next invoice at R${KREDO_VIN_HISTORY_DEALER_COST_ZAR}. Continue?`;
      let proceed = false;
      if (Platform.OS === "web") {
        const w = (globalThis as unknown as { window?: Window & { confirm?: (m: string) => boolean } }).window;
        // No confirm dialog available: don't order (APP-14: this used to default to charging).
        proceed = typeof w?.confirm === "function" ? !!w.confirm(confirmMessage) : false;
      } else {
        proceed = await new Promise<boolean>((resolve) => {
          Alert.alert(
            "Accident / Claim History",
            confirmMessage,
            [
              { text: "Cancel", style: "cancel", onPress: () => resolve(false) },
              { text: `Charge R${KREDO_VIN_HISTORY_DEALER_COST_ZAR}`, style: "default", onPress: () => resolve(true) },
            ],
            { cancelable: true, onDismiss: () => resolve(false) },
          );
        });
      }
      if (!proceed) return;
    }
    setKredoLoading(true);
    try {
      const r = await apiFetch("/api/kredo/vin-history", {
        method: "POST",
        body: JSON.stringify({
          vin: sub.vin.trim().toUpperCase(),
          submission_id: sub.id,
          refresh,
          accepted_charge: willBill,
        }),
      });
      setKredoHistory(r as KredoHistory);
    } catch (e: any) {
      Alert.alert(
        "Accident / Claim History",
        e?.message || "Could not fetch accident history from Kredo.",
      );
    } finally {
      setKredoLoading(false);
    }
  };
  const [loadError, setLoadError] = useState<string | null>(null);
  const [expired, setExpired] = useState(false);
  const subRequest = useCallback(async () => (id ? (await apiFetch(`/api/submissions/${id}`)).submission : undefined), [id]);
  const applySub = useCallback((s: any) => {
    if (s === undefined) return;
    setSub(s);
    setLoading(false);
  }, []);
  const failSub = useCallback((e: any) => {
    // 404 = the submission has been purged (retention window elapsed or an admin deleted it). Treat this as a soft
    // "expired" state: clear the stale sub so we can't accidentally show data from a previously-viewed vehicle, mark
    // the flag so the UI can render the "file expired" notice + Alert popup.
    const msg: string = (e?.message || "").toLowerCase();
    const is404 = msg.includes("not found") || msg.includes("404") || msg.includes("submission not found");
    if (is404) {
      setSub(null);
      setExpired(true);
      Alert.alert(
        "Submission expired",
        "This submission is no longer available — its retention window has elapsed or it was archived. Please re-submit the vehicle to generate a fresh valuation.",
        [{ text: "OK" }],
      );
    } else {
      setLoadError(e?.message || "Could not load this vehicle.");
    }
    setLoading(false);
  }, []);
  // Reset all sub-scoped state when the route id changes, so the previously-viewed vehicle can never bleed into the
  // current render (this used to briefly show FB-000140 when the user navigated to an expired FB-000105, until the
  // fetch completed and the 404 was swallowed).
  const [seenId, setSeenId] = useState(id);
  if (id !== seenId) {
    setSeenId(id);
    if (id) {
      setSub(null);
      setCoverOffers([]);
      setCoverOffersOpen(false);
      setPriceHistoryOpen(false);
      setLoadError(null);
      setExpired(false);
      setLoading(true);
    }
  }
  useLoadOnOpen(subRequest, { apply: applySub, fail: failSub });
  const loadSub = useCallback(async () => {
    setLoadError(null);
    setExpired(false);
    try {
      applySub(await subRequest());
    } catch (e: any) {
      failSub(e);
    }
  }, [subRequest, applySub, failSub]);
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
      } catch {
        // Silent — the manual "Fetch" button remains available in the UI.
      }
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isAdmin, sub?.id, sub?.vin]);
  // Load CarTrust status on mount (dealer + admin), then poll while
  // either the report itself OR the NaTIS ownership feed is still
  // pending. When the NaTIS query flips from pending → populated we
  // pop a one-shot success alert so the dealer knows the disc-owner
  // data has landed and the tile now has more to show.
  const cartrustPrevRef = useRef<{ status?: string; ownership?: string }>({});
  const cartrustSubId = sub?.id;
  const loadCartrustStatus = useCallback(async () => {
    if (!cartrustSubId) return;
    try {
      const r = await apiFetch(`/api/kredo/cartrust/status/${cartrustSubId}`);
      const next = (r?.report as CartrustReport | null) || null;
      // Detect NaTIS pending → populated transition.
      const prev = cartrustPrevRef.current;
      const wasPending = prev.status === "completed" && prev.ownership === "pending";
      const nowPopulated =
        next?.status === "completed" && next?.ownership_status === "populated";
      if (wasPending && nowPopulated) {
        Alert.alert(
          "NaTIS ownership query complete",
          "Kredo has finished the NaTIS owners query for this VIN — open the CarTrust report to see the current registered owner and history.",
        );
      }
      cartrustPrevRef.current = {
        status: next?.status,
        ownership: next?.ownership_status || undefined,
      };
      setCartrust(next);
    } catch {
      // Silent — the polling loop will try again on the next tick.
    }
  }, [cartrustSubId]);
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
    try {
      const r = await apiFetch(`/api/submissions/${coverSubId}/covers`);
      setCoverOffers((r?.covers as CoverOffer[]) || []);
    } catch {
      // 403s expected for non-owners; ignore.
    }
  }, [coverSubId]);
  useEffect(() => {
    loadCoverOffers();
  }, [loadCoverOffers]);
  // Cover-mode: pull my own cover + billing cost from the cover endpoint.
  const loadCoverMeta = useCallback(async () => {
    if (!coverSubId || !isCoverMode) return;
    try {
      const r = await apiFetch(`/api/cover/submissions/${coverSubId}`);
      setCoverMeta({
        my_cover: r?.my_cover || null,
        cover_cost_zar: r?.cover_cost_zar ?? 10,
      });
    } catch {
      // Non-agents will get 403 — leave meta null so the bottom bar
      // stays hidden.
    }
  }, [coverSubId, isCoverMode]);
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
        "CarTrust ordered — Kredo is preparing your report. This can take " +
        "a few minutes. The report card will update automatically when it's ready.";
      if (Platform.OS === "web") {
        // react-native Alert.alert is a no-op on react-native-web (empty
        // function in react-native-web/dist/exports/Alert) — fall back to
        // the browser's native alert so dealers actually see feedback.
        globalThis.alert?.(msg);
      } else {
        Alert.alert("CarTrust ordered", msg);
      }
    } catch (e: any) {
      const errMsg = e?.message || "Could not place the order.";
      if (Platform.OS === "web") {
        globalThis.alert?.(`CarTrust order failed\n\n${errMsg}`);
      } else {
        Alert.alert("CarTrust order failed", errMsg);
      }
    } finally {
      setCartrustLoading(false);
    }
  };

  return {
    cartrustLoading,
    setCartrustLoading,
    KREDO_VIN_HISTORY_DEALER_COST_ZAR,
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
