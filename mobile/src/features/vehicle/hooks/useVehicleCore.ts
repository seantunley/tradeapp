import { useCallback, useEffect, useMemo, useRef, useState, type Dispatch, type SetStateAction } from "react";
import { Platform, Alert, LayoutAnimation, useWindowDimensions } from "react-native";
import { toast } from "@/src/components/feedback/toast";
import { useLocalSearchParams, useRouter } from "expo-router";
import type { Submission, ReportOrder } from "@/src/types/vehicle";
import { makeStyles } from "@/src/styles/vehicleDetail";
import { useThemeColors } from "@/src/theme/ThemeContext";
import { apiFetch, setRecordDealership } from "@/src/api";
import { useAuth } from "@/src/context/AuthContext";
import { type TuValuesState } from "@/src/features/vehicle/vehicleTypes";
import { latestNoPrice } from "@/src/features/vehicle/tuAnswer";
import { sameCar } from "@/src/features/vehicle/hooks/useVehicleData";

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
  const [sub, setSubState] = useState<Submission | null>(null);
  // No record the server sends carries the photos (they come from /media, #546), so a record for the same car
  // keeps the media already shown, unless it names them itself (useVehicleData's /media answer does, to clear one).
  const setSub = useCallback<Dispatch<SetStateAction<Submission | null>>>(
    (next) => setSubState((prev) => sameCar(prev, typeof next === "function" ? next(prev) : next)),
    [],
  );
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
  // dealership can place VIN-linked report orders. Admins are
  // blocked at the API layer (`POST /submissions/{id}/reports` returns
  // 403 for role=admin) and non-managerial dealers never had a server
  // guard here, so the pre-Change-18 UX was: button spins, maybe fails
  // silently, dealer wonders why. Now we intercept client-side and show
  // a clear "contact your manager" alert BEFORE firing the API call.
  const canOrderReports = isOwningDealer && !!(user?.is_manager ?? user?.is_pricing_agent);
  // Shown as a warning toast on every platform.
  const showNoManagerAlert = useCallback(() => {
    const title = "Access restricted";
    const message = "You don't have permission to order this report. Please contact your dealership manager.";
    toast.warning(title, message);
  }, []);
  const [loading, setLoading] = useState(true);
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
    { type: ReportOrder["type"]; name: string } | null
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
  // While the backend is still fetching Kredo values, quietly re-poll
  // every 3s so the card transitions from "Fetching…" → the real values
  // without the user having to tap Refresh. It reads only the market
  // values (a few hundred bytes), never the whole car record (#551).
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
          const r = await apiFetch(`/api/submissions/${id}/market-values`);
          const mv = r?.market_values;
          if (mv && mv.status !== "loading") {
            setSub((prev) => (prev ? { ...prev, market_values: mv } : prev));
            return;
          }
        } catch { /* silent-ok: apiFetch reports a failed request; polled again on the next tick */ }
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
      toast.error("Couldn't refresh market values", e);
    } finally {
      setMarketValuesLoading(false);
    }
  };
  const [tuValues, setTuValues] = useState<TuValuesState>({ kind: "idle" });
  const _tuFromSub = useCallback((s: any): TuValuesState | null => {
    if (!s) return null;
    const vin = String(s.vin ?? "").trim();
    if (!vin || vin.toUpperCase() === "TBC") return { kind: "vin_required" };
    return tuState(s);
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
  // The record as last rendered, for the lookup's answer to be read against (its last good valuation, #571).
  const subRef = useRef<Submission | null>(null);
  useEffect(() => {
    subRef.current = sub;
  }, [sub]);
  /** One TransUnion lookup (paid). `auto` marks the car page's own lookup on opening: the server then never repeats
   *  an answer it already holds, and after a failure waits before trying again (#553). No hidden second attempt:
   *  it could pay twice. */
  const fetchTuValues = useCallback(async (opts?: { auto?: boolean }) => {
    if (!id) return;
    setTuValues({ kind: "loading" });
    let r: any = null;
    try {
      r = await apiFetch(`/api/kredo/tu-values`, {
        method: "POST",
        body: JSON.stringify({ submission_id: id, auto: opts?.auto === true }),
      });
    } catch (err: any) {
      const status = err?.status || err?.response?.status;
      if (status === 502) {
        // The edge may have cut the reply off while the server finished the lookup: re-read the car.
        setTimeout(async () => {
          const next = await refetchSub();
          setTuValues((next && _tuFromSub(next)) || { kind: "error", message: "Market values unavailable" });
        }, 8000);
      } else {
        // A specific reason (missing VIN or plate, try again later): shown as the server words it.
        const detail = (typeof err?.data?.detail === "string" && err.data.detail) || err?.message;
        setTuValues({ kind: "error", message: detail || "Market values unavailable" });
      }
      return;
    }
    const trade = typeof r?.trade === "number" ? r.trade : null;
    const retail = typeof r?.retail === "number" ? r.retail : null;
    // `list_price` (Kredo's NewListPrice) is patched in so the NEW LIST PRICE row shows at once after Refresh.
    const listPrice = typeof r?.list_price === "number" ? r.list_price : null;
    const priced = trade !== null || retail !== null || listPrice !== null;
    const at = r?.last_attempt_at ?? r?.fetched_at ?? null;
    // The record as the server now holds it: this answer as the latest, and the last good valuation replaced only by a
    // priced answer (an answer without a price keeps the older one, shown as "Previous details", #571).
    const patch = {
      tu_values_attempt: { key: r?.key ?? null, at, trade, retail, list_price: listPrice, mm_code: r?.mm_code ?? null,
                           result_code: r?.result_code ?? null },
      tu_values_last_attempt_at: at,
      tu_values_result_code: r?.result_code ?? null,
      ...(priced ? { tu_values_trade: trade, tu_values_retail: retail, tu_values_mm_code: r?.mm_code ?? null,
                     tu_values_list_price: listPrice, tu_values_fetched_at: r?.fetched_at ?? at,
                     tu_values_valued_key: r?.key ?? null } : {}),
    };
    setTuValues(tuState({ ...subRef.current, ...patch }) ?? { kind: "error", message: "Market values unavailable" });
    setSub((prev) => (prev ? { ...prev, ...patch } : prev));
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

/** The TransUnion card's state from a car's stored answer, or null when TransUnion hasn't answered yet. An answer
 *  without a price (e.g. not in the catalogue) is an answer too: it is shown, not looked up again (#553). */
export function tuState(s: any): TuValuesState | null {
  // The latest answer had no price: it is the card's state, with any older price as a labelled line (#571).
  const latest = latestNoPrice(s);
  if (latest) {
    const extra = { fetchedAt: latest.at, previous: latest.previous, note: latest.note };
    return latest.kind === "catalogued_no_values"
      ? { kind: "catalogued_no_values", mmCode: latest.mmCode ?? "", listPrice: null, ...extra }
      : { kind: "not_in_catalogue", resultCode: latest.resultCode, ...extra };
  }
  const fetchedAt: string | null = s.tu_values_fetched_at ?? s.tu_values_last_attempt_at ?? null;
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
}
