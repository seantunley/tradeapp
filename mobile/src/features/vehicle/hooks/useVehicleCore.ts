import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Platform, Alert, LayoutAnimation, useWindowDimensions } from "react-native";
import { useLocalSearchParams, useRouter } from "expo-router";
import type { Submission, ReportOrder } from "@/src/types/vehicle";
import { makeStyles } from "@/src/styles/vehicleDetail";
import { useThemeColors } from "@/src/theme/ThemeContext";
import { apiFetch, setRecordDealership } from "@/src/api";
import { useAuth } from "@/src/context/AuthContext";
import { type TuValuesState } from "@/src/features/vehicle/vehicleTypes";

/** Screen state, section toggles and TransUnion market values. */
export function useVehicleCore() {
  const colors = useThemeColors();
  const styles = useMemo(() => makeStyles(colors), [colors]);
  const { width: _winWidth } = useWindowDimensions();
  // Change 20a — on web ≥1200px widen the content container from the
  // default 820px cap (set in vehicleDetailStyles.scroll) to 1600px so
  // the page can breathe on desktop monitors. Native pixel-identical
  // (Platform.OS !== "web" => this style merge is a no-op). The 3-col
  // dashboard refactor itself lands in Change 20b.
  const _isWideWeb = Platform.OS === "web" && _winWidth >= 1200;
  const { id, cover, attach, from, openAdBlurb } = useLocalSearchParams<{ id: string; cover?: string; attach?: string; from?: string; openAdBlurb?: string }>();
  const router = useRouter();
  const { user } = useAuth();
  const isAdmin = user?.role === "admin";
  // Cover-mode: pricing agent inspecting a submission to place a
  // binding cover. Renders the SAME vehicle detail page but hides the
  // TradeAPP offer / offer history / admin controls, and swaps the
  // bottom action bar for a cover-placement input. Backend also
  // sanitises the response so admin_pricing / offer numbers never leak.
  const isCoverMode = cover === "1" || cover === "true";
  // Which of the collapsible content blocks are currently expanded. All
  // sections start closed by default so the valuation screen looks tidy
  // on first load — dealers/admin tap to reveal the details they want.
  // Persisted only in-memory; a hard refresh resets to the defaults.
  const [openSections, setOpenSections] = useState<Set<string>>(
    () => new Set<string>(["reports", "market-values"]),
  );
  const toggleSection = useCallback((key: string) => {
    // Small LayoutAnimation for smooth reveal on both native and web.
    if (Platform.OS !== "web" && LayoutAnimation) {
      LayoutAnimation.configureNext(LayoutAnimation.Presets.easeInEaseOut);
    }
    setOpenSections((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  }, []);
  const isOpen = useCallback(
    (key: string) => openSections.has(key),
    [openSections],
  );
  const [sub, setSub] = useState<Submission | null>(null);
  // True when the currently signed-in user belongs to the same
  // dealership that submitted the vehicle. Any colleague on the same
  // dealership can SEE deal-tracking / dealer-offer data — only the
  // managerial (`is_pricing_agent`) users on that dealership can EDIT
  // it. Computed as a plain expression so it stays in sync with `sub`
  // on every render — hooks aren't needed here.
  // Dealer groups: changes made from this screen are for this car's dealership (see api.ts).
  const subDealership = sub?.dealership_id ?? null;
  useEffect(() => {
    setRecordDealership(subDealership);
    return () => setRecordDealership(null);
  }, [subDealership]);
  const isOwningDealer = !!(
    user?.role === "dealer" &&
    sub &&
    (
      ((sub.dealership_id) && (user.dealership_id) &&
        (sub.dealership_id === user.dealership_id)) ||
      // a group manager owns every car in the group
      (!!sub.dealership_id && (user.dealership_ids || []).includes(sub.dealership_id)) ||
      (sub.dealer_id && sub.dealer_id === user?.id)
    )
  );
  // Change 18 — Only managerial users (is_pricing_agent) on the owning
  // dealership can place billable VIN-linked report orders. Admins are
  // blocked at the API layer (`POST /submissions/{id}/reports` returns
  // 403 for role=admin) and non-managerial dealers never had a server
  // guard here, so the pre-Change-18 UX was: button spins, maybe fails
  // silently, dealer wonders why. Now we intercept client-side and show
  // a clear "contact your manager" alert BEFORE firing the API call.
  const canOrderReports = isOwningDealer && !!(user?.is_manager ?? user?.is_pricing_agent);
  // Cross-platform alert — `Alert.alert` doesn't render on RN Web, so
  // fall back to the browser's native `window.alert` there. Native
  // iOS/Android use the normal RN Alert with the single OK button.
  const showNoManagerAlert = useCallback(() => {
    const title = "Access restricted";
    const message = "You don't have permission to order this report. Please contact your dealership manager.";
    if (Platform.OS === "web" && typeof window !== "undefined") {
      window.alert(`${title}\n\n${message}`);
    } else {
      Alert.alert(title, message);
    }
  }, []);
  const [loading, setLoading] = useState(true);
  const [priceModal, setPriceModal] = useState(false);
  const [priceInput, setPriceInput] = useState("");
  const [notesInput, setNotesInput] = useState("");
  const [changeCommentInput, setChangeCommentInput] = useState("");
  const [submittingPrice, setSubmittingPrice] = useState(false);
  const [carouselIdx, setCarouselIdx] = useState<number | null>(null);
  // Desktop web gallery stage cursor. `carouselIdx` opens the full-screen
  // modal (any non-null index); the stage cursor is a separate index so
  // dismissing the modal doesn't blow away the inline selection. Reused
  // across left/right arrows + thumb strip taps on web only.
  const [carouselStageIdx, setCarouselStageIdx] = useState<number>(0);
  // Web desktop only — scroll-more affordance on the horizontal
  // Vehicle Photos strip. We track the two booleans from the ScrollView's
  // scrollLeft / scrollWidth / clientWidth; overlays are rendered
  // conditionally. Native + narrow web never hit the Web-Desktop branch
  // that renders the strip, so these are effectively dead there.
  const [webPhotoStripShowLeft, setWebPhotoStripShowLeft] = useState(false);
  const [webPhotoStripShowRight, setWebPhotoStripShowRight] = useState(false);
  const updateWebPhotoStripChevrons = useCallback(
    (contentW: number, layoutW: number, offsetX: number) => {
      const hasOverflow = contentW > layoutW + 1;
      setWebPhotoStripShowLeft(hasOverflow && offsetX > 1);
      setWebPhotoStripShowRight(
        hasOverflow && offsetX + layoutW < contentW - 1,
      );
    },
    [],
  );
  const webPhotoStripLayoutRef = useRef<{ w: number; cw: number; x: number }>({
    w: 0,
    cw: 0,
    x: 0,
  });
  const [conditionInfoOpen, setConditionInfoOpen] = useState(false);
  const [analysing, setAnalysing] = useState(false);
  const [estimatingTyres, setEstimatingTyres] = useState(false);
  const [deleting, setDeleting] = useState(false);
  // VIN reports & valuation PDF
  const [orderingReportType, setOrderingReportType] = useState<ReportOrder["type"] | null>(null);
  const [confirmReport, setConfirmReport] = useState<
    { type: ReportOrder["type"]; name: string; cost_zar: number } | null
  >(null);
  const [downloadingPdf, setDownloadingPdf] = useState(false);
  const [viewingReport, setViewingReport] = useState<ReportOrder | null>(null);
  // Kredo market values (new list / M&M / trade / retail) — cached on the
  // submission document. `marketValues` mirrors `sub.market_values` so the
  // refresh CTA can flip the panel to a "loading" state without waiting
  // for the whole GET to re-fetch.
  const [marketValuesLoading, setMarketValuesLoading] = useState(false);
  // Kredo market values snapshot mirrored off the submission. `null` means
  // the endpoint hasn't returned yet (initial fetch pending).
  const marketValues: any = (sub as any)?.market_values ?? null;
  // While the backend is still fetching Kredo values, quietly re-poll the
  // submission every 3s so the card transitions from "Fetching…" → the
  // real values without the user having to tap Refresh.
  useEffect(() => {
    if (!id) return;
    if (!marketValues || marketValues.status !== "loading") return;
    let cancelled = false;
    let attempts = 0;
    const poll = async () => {
      while (!cancelled && attempts < 20) {
        attempts += 1;
        await new Promise((r) => setTimeout(r, 3000));
        if (cancelled) return;
        try {
          const r = await apiFetch(`/api/submissions/${id}`);
          const mv = r?.submission?.market_values;
          if (mv && mv.status !== "loading") {
            setSub((prev) => (prev ? { ...prev, market_values: mv } : prev));
            return;
          }
        } catch {
          // ignore — try again next tick
        }
      }
    };
    poll();
    return () => {
      cancelled = true;
    };
  }, [id, marketValues?.status]);
  const refreshMarketValues = async () => {
    if (!id || marketValuesLoading) return;
    setMarketValuesLoading(true);
    try {
      const r = await apiFetch(`/api/submissions/${id}/market-values/refresh`, {
        method: "POST",
      });
      setSub((prev) => (prev ? { ...prev, market_values: r.market_values } : prev));
    } catch (e: any) {
      Alert.alert("Refresh failed", e?.message || "Could not refresh market values.");
    } finally {
      setMarketValuesLoading(false);
    }
  };
  const [tuValues, setTuValues] = useState<TuValuesState>({ kind: "idle" });
  const _tuFromSub = useCallback((s: any): TuValuesState | null => {
    if (!s) return null;
    const vin = String(s.vin ?? "").trim();
    if (!vin || vin.toUpperCase() === "TBC") return { kind: "vin_required" };
    const fetchedAt: string | null = s.tu_values_fetched_at ?? null;
    if (!fetchedAt) return null;
    const trade = typeof s.tu_values_trade === "number" ? s.tu_values_trade : null;
    const retail = typeof s.tu_values_retail === "number" ? s.tu_values_retail : null;
    const mmCode = s.tu_values_mm_code ?? null;
    if (trade === null && retail === null) {
      // Discriminate three "no price" sub-cases:
      //   1. MSG039 → vehicle not in TU catalogue at all.
      //   2. Legacy / coerced empty mm_code → treat as not_in_catalogue.
      //   3. Real non-empty mm_code → TU recognises the vehicle but
      //      hasn't published trade/retail yet (common for new or
      //      low-volume models). Surface the MM code + list price as
      //      a reference anchor so the dealer isn't left guessing.
      const resultCode: string | null =
        typeof s.tu_values_result_code === "string" && s.tu_values_result_code
          ? s.tu_values_result_code
          : null;
      const mmLooksEmpty = !mmCode || mmCode === "[]" || mmCode === "0";
      if (resultCode === "MSG039" || (resultCode === null && mmLooksEmpty)) {
        return { kind: "not_in_catalogue", resultCode, fetchedAt };
      }
      if (!mmLooksEmpty) {
        const listPrice =
          typeof s.tu_values_list_price === "number"
            ? s.tu_values_list_price
            : null;
        return {
          kind: "catalogued_no_values",
          mmCode: String(mmCode),
          listPrice,
          fetchedAt,
        };
      }
      return { kind: "error", message: "Market values unavailable" };
    }
    return { kind: "ok", trade, retail, mmCode, fetchedAt };
  }, []);
  const refetchSub = useCallback(async (): Promise<any | null> => {
    if (!id) return null;
    try {
      const r = await apiFetch(`/api/submissions/${id}`);
      const next = r?.submission;
      if (next) setSub(next);
      return next;
    } catch {
      return null;
    }
  }, [id]);
  const fetchTuValues = useCallback(async (opts?: { autoRetry?: boolean }) => {
    if (!id) return;
    const autoRetry = opts?.autoRetry === true;
    setTuValues({ kind: "loading" });
    // Transparent single auto-retry wrapper. The Cloudflare edge in
    // front of our FastAPI pod occasionally 502s the ~6 s Kredo
    // roundtrip even though the backend eventually gets a successful
    // response, and Kredo itself has intermittent timeouts under
    // load. Historically the initial Vehicle Detail mount would
    // surface the failure immediately and the dealer had to click
    // Refresh — which almost always worked. One automatic retry at a
    // 2 s delay eliminates the user-visible double-tap for 5xx /
    // network / unknown failures on the initial mount only. The
    // manual Refresh button opts out (`autoRetry` defaults false) —
    // dealers who click Refresh want a single quick re-try, not
    // another hidden spin, so a second hidden attempt would feel
    // unresponsive.
    const attempt = async () => {
      return (await apiFetch(`/api/kredo/tu-values`, {
        method: "POST",
        body: JSON.stringify({ submission_id: id }),
      })) as any;
    };
    let r: any = null;
    const finalizeFailure = (err: any) => {
      const status = err?.status || err?.response?.status;
      if (status === 502) {
        // Backend may have persisted after Cloudflare pre-empted the
        // response. Give it a moment, then re-read the submission.
        setTimeout(async () => {
          const next = await refetchSub();
          const resolved = next ? _tuFromSub(next) : null;
          if (resolved && resolved.kind === "ok") {
            setTuValues(resolved);
          } else {
            setTuValues({ kind: "error", message: "Market values unavailable" });
          }
        }, 8000);
      } else if (status === 400) {
        // Backend returned a specific, actionable reason — surface it
        // verbatim so the dealer knows exactly what to do.
        const detailStr =
          (typeof err?.data?.detail === "string" && err.data.detail) ||
          err?.message ||
          "Market values unavailable";
        setTuValues({ kind: "error", message: detailStr });
      } else {
        setTuValues({ kind: "error", message: err?.message || "Market values unavailable" });
      }
    };
    try {
      r = await attempt();
    } catch (e: any) {
      const status = e?.status || e?.response?.status;
      // Retry on 5xx, network failure, or unknown (no status). Skip
      // retry for 4xx — those are deterministic dealer-input problems
      // (missing VIN / plate) and retrying only wastes a Kredo call.
      // Also skip when `autoRetry` is false (manual Refresh button).
      const retriable =
        autoRetry &&
        (typeof status !== "number" || (status >= 500 && status < 600));
      if (!retriable) {
        finalizeFailure(e);
        return;
      }
      await new Promise((res) => setTimeout(res, 2000));
      try {
        r = await attempt();
      } catch (e2: any) {
        finalizeFailure(e2);
        return;
      }
    }
    // Success path — unified for first-attempt-ok and retry-ok.
    const trade = typeof r?.trade === "number" ? r.trade : null;
    const retail = typeof r?.retail === "number" ? r.retail : null;
    const mmCode = r?.mm_code ?? null;
    const fetchedAt = r?.fetched_at ?? null;
    // The route also returns `list_price` (populated when the Kredo
    // envelope has NewListPrice). Patching it into local state here
    // is what makes the unified card's NEW LIST PRICE row render
    // immediately after Refresh instead of only on hard reload.
    const listPrice = typeof r?.list_price === "number" ? r.list_price : null;
    if (trade === null && retail === null) {
      setTuValues({ kind: "error", message: "Market values unavailable" });
    } else {
      setTuValues({ kind: "ok", trade, retail, mmCode, fetchedAt });
    }
    setSub((prev) => (prev ? {
      ...prev,
      tu_values_trade: trade,
      tu_values_retail: retail,
      tu_values_mm_code: mmCode,
      tu_values_list_price: listPrice,
      tu_values_fetched_at: fetchedAt,
    } : prev));
  }, [id, _tuFromSub, refetchSub]);

  return {
    colors,
    styles,
    _winWidth,
    _isWideWeb,
    id,
    cover,
    attach,
    from,
    openAdBlurb,
    router,
    user,
    isAdmin,
    isCoverMode,
    openSections,
    setOpenSections,
    toggleSection,
    isOpen,
    sub,
    setSub,
    isOwningDealer,
    canOrderReports,
    showNoManagerAlert,
    loading,
    setLoading,
    priceModal,
    setPriceModal,
    priceInput,
    setPriceInput,
    notesInput,
    setNotesInput,
    changeCommentInput,
    setChangeCommentInput,
    submittingPrice,
    setSubmittingPrice,
    carouselIdx,
    setCarouselIdx,
    carouselStageIdx,
    setCarouselStageIdx,
    webPhotoStripShowLeft,
    setWebPhotoStripShowLeft,
    webPhotoStripShowRight,
    setWebPhotoStripShowRight,
    updateWebPhotoStripChevrons,
    webPhotoStripLayoutRef,
    conditionInfoOpen,
    setConditionInfoOpen,
    analysing,
    setAnalysing,
    estimatingTyres,
    setEstimatingTyres,
    deleting,
    setDeleting,
    orderingReportType,
    setOrderingReportType,
    confirmReport,
    setConfirmReport,
    downloadingPdf,
    setDownloadingPdf,
    viewingReport,
    setViewingReport,
    marketValuesLoading,
    setMarketValuesLoading,
    marketValues,
    refreshMarketValues,
    tuValues,
    setTuValues,
    _tuFromSub,
    refetchSub,
    fetchTuValues,
  };
}
