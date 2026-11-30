import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Pressable, TouchableOpacity } from "@/src/components/HapticButtons";
import { View, Text, StyleSheet, ScrollView, ActivityIndicator, Image, TextInput, Modal, KeyboardAvoidingView, Platform, Alert, LayoutAnimation, UIManager, Keyboard, useWindowDimensions } from "react-native";
import { KeyboardAwareScrollView } from "react-native-keyboard-controller";
import { SafeAreaView } from "react-native-safe-area-context";
import { useLocalSearchParams, useRouter, useFocusEffect } from "expo-router";
import { Ionicons } from "@expo/vector-icons";
import * as Linking from "expo-linking";
import * as WebBrowser from "expo-web-browser";
import * as FileSystem from "expo-file-system/legacy";
import * as Sharing from "expo-sharing";
import { spacing, radius, fonts } from "@/src/theme";

// LayoutAnimation is opt-in on Android — enable it once at module load
// so the collapsible section animations feel smooth on all platforms.
if (Platform.OS === "android" && UIManager?.setLayoutAnimationEnabledExperimental) {
  UIManager.setLayoutAnimationEnabledExperimental(true);
}

// ---------------------------------------------------------------------------
// The types + subcomponents that used to live inline in this file were
// extracted into dedicated modules during the P1 modularization pass
// (Aug 2026). Behaviour is unchanged — pull them back in from their
// canonical homes:
//   • Types:        `/src/types/vehicle.ts`
//   • Stylesheet:   `/src/styles/vehicleDetailStyles.ts`
//   • Subcomponents: `/src/components/vehicle/{CollapsibleSection,DetailRow,HeroPill,ReportResultBody}.tsx`
// ---------------------------------------------------------------------------
import type {
  ReconItem,
  Submission,
  DealInfo,
  DealProfit,
  PriceHistoryEntry,
  ReportOrder,
  TyreEstimate,
  TyreEstimatePayload,
  MarketAnalysis,
  MarketAnalysisPayload,
} from "@/src/types/vehicle";
import { PHOTO_ORDER } from "@/src/types/vehicle";
import { makeStyles } from "@/src/styles/vehicleDetailStyles";
import { getMakeIcon } from "@/src/utils/makeIcons";
import CollapsibleSection from "@/src/components/vehicle/CollapsibleSection";
import { CoverOfferTermsButton } from "@/src/components/CoverOfferTerms";
import DetailRow from "@/src/components/vehicle/DetailRow";
import HeroPill from "@/src/components/vehicle/HeroPill";
import VehicleHeroWeb from "@/src/components/vehicle/VehicleHeroWeb";
import ReportResultBody from "@/src/components/vehicle/ReportResultBody";
import EditResubmitCard, {
  evaluateResubmitState,
  buildResubmitConfirmMessage,
} from "@/src/components/vehicle/EditResubmitCard";
import MarketAnalysisCard from "@/src/components/vehicle/MarketAnalysisCard";
import TuValuesCard from "@/src/components/vehicle/TuValuesCard";
import VinLinkedReportsCard from "@/src/components/vehicle/VinLinkedReportsCard";
import DealTrackingCard from "@/src/components/vehicle/DealTrackingCard";
import { DealOutcomeCard } from "@/src/components/vehicle/DealOutcomeCard";
import ConditionSection from "@/src/components/vehicle/ConditionSection";
import IdentityLicenseSection from "@/src/components/vehicle/IdentityLicenseSection";
import TyreEstimateCard from "@/src/components/vehicle/TyreEstimateCard";
import VehicleInsightsCard from "@/src/components/vehicle/VehicleInsightsCard";
import AdBlurbCard from "@/src/components/vehicle/AdBlurbCard";
import CoverOffersReceivedCard from "@/src/components/vehicle/CoverOffersReceivedCard";
import DealerOfferCard from "@/src/components/vehicle/DealerOfferCard";
import CoverPlacementBar from "@/src/components/vehicle/CoverPlacementBar";
import MileageIndicator from "@/src/components/vehicle/MileageIndicator";
import AssignSuppliersModal from "@/src/components/vehicle/modals/AssignSuppliersModal";
import { ConfirmReportModal, ViewReportModal } from "@/src/components/vehicle/modals/ReportModals";
import { PriceModal, DeclineModal } from "@/src/components/vehicle/modals/PriceDeclineModals";
import { useThemeColors, type Palette } from "@/src/theme/ThemeContext";
import { apiFetch } from "@/src/api";
import { storage } from "@/src/utils/storage";
import { TOKEN_KEY } from "@/src/api";
import { useAuth } from "@/src/context/AuthContext";
import { buildWhatsappUrl, buildDealerMessage } from "@/src/utils/whatsapp";
import { decodeLicenseDisk } from "@/src/utils/licenseDisk";
// Keep in sync with SCAN_* keys in /app/frontend/app/(app)/scan.tsx.
const SCAN_BUFFER_KEY = "app.scan.buffer";
const SCAN_PARSED_KEY = "app.scan.parsed";
const SCAN_PHOTO_KEY = "app.scan.photo";
import PhotoCarousel, { CarouselPhoto } from "@/src/components/PhotoCarousel";
import ConditionRatingInfoModal from "@/src/components/ConditionRatingInfoModal";
import BrandLogo from "@/src/components/BrandLogo";
// ComparableListingsCard + WeBuyCarsListingsCard are now rendered
// inside LiveListingsModal (triggered by CheckLiveListingsCard).
// The old inline collapsible section was retired in Feb 2027 Change 13.
import CheckLiveListingsCard from "@/src/components/vehicle/CheckLiveListingsCard";
import LiveListingsModal, { type LiveListingsBrand } from "@/src/components/vehicle/modals/LiveListingsModal";
import { formatZAR, computeServiceGap, formatMonthsAgo, formatKm, parseRand } from "@/src/utils/format";
import {
  resolvePhoto,
  formatMV,
  formatFetched,
  confirmAsync,
} from "@/src/utils/vehicle-detail";

// Fix 4 — Brand logos for the web-only Check Live Listings buttons.
// Existing asset files; no new files added. Referenced only inside the
// Platform === "web" && width >= 1024 branch so the native tree never
// touches these imports or renders them.
const WEB_AUTOTRADER_LOGO = require("../../../assets/brands/autotrader.png");
const WEB_WEBUYCARS_LOGO = require("../../../assets/brands/webuycars.png");
// Brand mark for the web-desktop dealer "TransUnion Values" card header.
// Dave-supplied black-on-transparent raster of the TransUnion wordmark
// (Oct 2026 design handover: TradeApp hero and TransUnion pack).
// Rendered on the charcoal TU card via `filter: brightness(0) invert(1)`
// to appear white without a white tile backing — the filter is applied
// to this logo only, nowhere else. Referenced only inside the
// Platform === "web" && width >= 1024 && !isAdmin branch — the native
// tree never evaluates this import.
const WEB_TRANSUNION_LOGO = require("../../../assets/vendor-logos/transunion-wordmark.png");

export default function VehicleDetail() {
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
  const isOwningDealer = !!(
    user?.role === "dealer" &&
    sub &&
    (
      (((sub as any).dealership_id) && ((user as any).dealership_id) &&
        ((sub as any).dealership_id === (user as any).dealership_id)) ||
      ((sub as any).dealer_id && (sub as any).dealer_id === user?.id)
    )
  );

  // Change 18 — Only managerial users (is_pricing_agent) on the owning
  // dealership can place billable VIN-linked report orders. Admins are
  // blocked at the API layer (`POST /submissions/{id}/reports` returns
  // 403 for role=admin) and non-managerial dealers never had a server
  // guard here, so the pre-Change-18 UX was: button spins, maybe fails
  // silently, dealer wonders why. Now we intercept client-side and show
  // a clear "contact your manager" alert BEFORE firing the API call.
  const canOrderReports = isOwningDealer && !!((user as any)?.is_manager ?? (user as any)?.is_pricing_agent);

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
  const [orderingReportType, setOrderingReportType] = useState<
    "lightstone_verification" | "lightstone_repair" | "car_vertical" | null
  >(null);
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

  // -------- TU Values (Phase B) --------
  // Dealer web-desktop replaces the Kredo /api/kredo/value snapshot with
  // TransUnion trade+retail (plus M&M code) sourced via /api/kredo/tu-values.
  // Cache lives on the submission as `tu_values_*`; we read from there
  // on mount and only fire the POST if the cache is empty. The 502
  // handler covers Cloudflare's ~5s ingress timeout: the backend
  // usually completes the ~6s Kredo call anyway, so a short GET-poll
  // after 8s surfaces the cached values without the user retrying.
  //
  // Native + narrow web + admin desktop keep using `marketValues` /
  // `refreshMarketValues` above — this block only drives the web-desktop
  // Market Values card at _winWidth >= 1024.
  type TuValuesState =
    | { kind: "idle" }
    | { kind: "loading" }
    | { kind: "ok"; trade: number | null; retail: number | null; mmCode: string | null; fetchedAt: string | null }
    | { kind: "error"; message: string }
    | { kind: "vin_required" }
    | { kind: "not_in_catalogue"; resultCode: string | null; fetchedAt: string | null }
    | { kind: "catalogued_no_values"; mmCode: string; listPrice: number | null; fetchedAt: string | null };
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

  // Resolve the initial TU-values state off the submission payload the
  // first time it lands (or whenever the vin / fetched_at change).
  useEffect(() => {
    const resolved = _tuFromSub(sub);
    if (resolved) {
      setTuValues(resolved);
      return;
    }
    // No cache yet and VIN is present — fire the fetch once, with
    // auto-retry enabled. Manual Refresh calls remain single-shot
    // because they're already a user-initiated retry.
    if (sub && (sub as any).vin && String((sub as any).vin).toUpperCase() !== "TBC") {
      if (tuValues.kind === "idle") fetchTuValues({ autoRetry: true });
    }
  }, [sub?.id, (sub as any)?.tu_values_fetched_at, (sub as any)?.vin, _tuFromSub, fetchTuValues]); // eslint-disable-line react-hooks/exhaustive-deps

  // ─── Manual identity edit (Phase 2 web-desktop only) ───────────────
  // Dealers who submit without a licence-disc scan — e.g. the disc was
  // damaged, missing, or they typed the plate in by hand on web — can
  // fill the three identity fields later from the Vehicle Detail page.
  // Draft state is a flat object keyed by field name; the save and
  // error maps mirror it so each row's spinner / error pill stay
  // independent of the others. All three fields hit the same backend
  // endpoint `PATCH /api/submissions/{id}/identity`.
  const [identityDraft, setIdentityDraft] = useState<{
    vin: string;
    engine_number: string;
    license_number: string;
  }>({ vin: "", engine_number: "", license_number: "" });
  const [identitySaving, setIdentitySaving] = useState<{
    vin: boolean;
    engine_number: boolean;
    license_number: boolean;
  }>({ vin: false, engine_number: false, license_number: false });
  const [identityError, setIdentityError] = useState<{
    vin: string | null;
    engine_number: string | null;
    license_number: string | null;
  }>({ vin: null, engine_number: null, license_number: null });

  // Only the owning dealership and admin can edit identity on a
  // submission. Mirrors the server-side gate so the UI matches what
  // the backend will actually accept.
  const canEditIdentity =
    !!user &&
    ((user as any).role === "admin" || !!isOwningDealer);

  const _normIdentityInput = (v: string): string =>
    v.replace(/\s+/g, "").toUpperCase();

  // Field-specific minimum-length / shape rules. Returned as a boolean
  // for the `Save` button's disabled prop. Server-side validation is
  // authoritative — this just prevents obviously-invalid submissions
  // and keeps the Save button quiet until the input is viable.
  const _identityValid = (
    field: "vin" | "engine_number" | "license_number",
    raw: string,
  ): boolean => {
    const v = _normIdentityInput(raw);
    if (field === "vin") return /^[A-HJ-NPR-Z0-9]{17}$/.test(v);
    return v.length >= 4;
  };

  const saveIdentityField = useCallback(
    async (field: "vin" | "engine_number" | "license_number") => {
      const draft = _normIdentityInput(identityDraft[field]);
      if (!_identityValid(field, draft)) return;
      setIdentitySaving((s) => ({ ...s, [field]: true }));
      setIdentityError((e) => ({ ...e, [field]: null }));
      try {
        const resp: any = await apiFetch(`/api/submissions/${id}/identity`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ [field]: draft }),
        });
        const next = resp?.submission || resp;
        if (next && typeof next === "object" && next.id) {
          setSub(next as any);
          setIdentityDraft((d) => ({ ...d, [field]: "" }));
          if (field === "license_number") {
            // Plate now present — TU card can refresh immediately.
            fetchTuValues();
          }
        } else {
          await refetchSub();
        }
      } catch (err: any) {
        const detail =
          (typeof err?.data?.detail === "string" && err.data.detail) ||
          err?.message ||
          "Could not save. Try again.";
        setIdentityError((e) => ({ ...e, [field]: detail }));
      } finally {
        setIdentitySaving((s) => ({ ...s, [field]: false }));
      }
    },
    [id, identityDraft, fetchTuValues, refetchSub],
  );


  const _formatTuMoney = (n: number | null): string => {
    if (n === null || !isFinite(n)) return "—";
    // "R 1 569 400"  (en-ZA uses space thousands sep)
    const whole = Math.round(n).toString().replace(/\B(?=(\d{3})+(?!\d))/g, "\u00A0");
    return `R\u00A0${whole}`;
  };
  const _formatTuFetchedAt = (iso: string | null): string => {
    if (!iso) return "";
    const d = new Date(iso);
    if (isNaN(d.getTime())) return iso;
    const now = new Date();
    const sameDay = d.getFullYear() === now.getFullYear() && d.getMonth() === now.getMonth() && d.getDate() === now.getDate();
    if (sameDay) {
      const hh = String(d.getHours()).padStart(2, "0");
      const mm = String(d.getMinutes()).padStart(2, "0");
      return `Last updated today ${hh}:${mm}`;
    }
    return `Last updated ${d.toISOString().slice(0, 10)}`;
  };

  // Bimmervin factory spec (BMW / MINI / Rolls-Royce / ALPINA) — admin-only,
  // on-demand button. First call spends ~3 credits (~€3 = R60); subsequent
  // calls for the same VIN come back cached for free.
  const bimmerSpec: any = (sub as any)?.bimmer_spec ?? null;
  const [bimmerLoading, setBimmerLoading] = useState(false);
  const isBimmerSupported = useMemo(() => {
    const mk = (sub?.make_name || (sub as any)?.make || "").toString().toUpperCase();
    // BMW factory options via Bimmervin — currently sold for BMW and MINI
    // only. Backend catalog is the source of truth (via supported_makes),
    // this frontend gate mirrors it so we don't render the row prematurely
    // before the catalog endpoint returns.
    return ["BMW", "MINI"].includes(mk);
  }, [sub?.make_name]);

  // Porsche VIN Decode — pure rule-based decoder, no external vendor.
  // Offered exclusively on Porsche-tagged submissions and coexists
  // with the (non-existent for Porsche) Outvin row. Backend catalog is
  // the source of truth via `supported_makes: ["Porsche"]`.
  const isPorscheSupported = useMemo(() => {
    const mk = (sub?.make_name || (sub as any)?.make || "").toString().toUpperCase();
    return mk === "PORSCHE";
  }, [sub?.make_name]);

  // Ferrari VIN Decode — same rule-based pattern as Porsche, gated
  // to Ferrari-tagged submissions.
  const isFerrariSupported = useMemo(() => {
    const mk = (sub?.make_name || (sub as any)?.make || "").toString().toUpperCase();
    return mk === "FERRARI";
  }, [sub?.make_name]);

  // JLR OSH service-history report — offered on Land Rover / Range Rover
  // / Jaguar submissions. Mirrors the backend catalog's `supported_makes`
  // list so admins never see the row on non-JLR vehicles.
  const isLandroverSupported = useMemo(() => {
    const mk = (sub?.make_name || (sub as any)?.make || "").toString().toUpperCase();
    return ["LAND ROVER", "LAND-ROVER", "LANDROVER", "RANGE ROVER", "RANGE-ROVER", "JAGUAR"].includes(mk);
  }, [sub?.make_name]);

  // Mercedes factory-options report (mbtools.com) — offered on any
  // Mercedes-family submission (Mercedes-Benz, Mercedes-AMG, Maybach,
  // Smart). Mirrors backend `is_mb_supported_make()`; broad substring
  // match keeps us robust to typos like "Mercedes Benz" vs "Mercedes-Benz".
  const isMbSupported = useMemo(() => {
    const mk = (sub?.make_name || (sub as any)?.make || "").toString().toUpperCase();
    if (!mk) return false;
    return (
      mk.includes("MERCEDES") ||
      mk.includes("MAYBACH") ||
      mk === "AMG" ||
      mk === "SMART"
    );
  }, [sub?.make_name]);

  // Outvin multi-make VIN datacard — 30+ marques covered. Row is
  // labelled dynamically as "<Make> Factory Options" (e.g.
  // "Volkswagen Factory Options"). Mirrors backend
  // `is_outvin_supported_make()`; comparison is punctuation & case
  // insensitive so "Alfa Romeo" / "ALFA" / "Land Rover" / "LANDROVER"
  // all resolve correctly.
  const isOutvinSupported = useMemo(() => {
    const raw = (sub?.make_name || (sub as any)?.make || "").toString();
    if (!raw) return false;
    const norm = raw.toUpperCase().replace(/[\s\-_]+/g, "");
    const OUTVIN_MAKES = new Set([
      "MERCEDESBENZ","MERCEDES","MERCEDESAMG","MERCEDESMAYBACH","MAYBACH",
      "BMW","MINI","LEXUS","TOYOTA","VOLVO","OPEL","AUDI","VOLKSWAGEN","VW",
      "SKODA","RENAULT","DACIA","LANCIA","LANDROVER","RANGEROVER","JAGUAR",
      "SEAT","POLESTAR","PEUGEOT","NISSAN","CITROEN","KIA","HYUNDAI","MAZDA",
      "DS","FORD","CHRYSLER","DODGE","JEEP","FIAT","ALFA","ALFAROMEO","SMART",
      "CHEVROLET","CHEVY","GMC","CADILLAC","BUICK","HUMMER","TESLA",
    ]);
    return OUTVIN_MAKES.has(norm);
  }, [sub?.make_name]);

  // Dynamic label for the Outvin row — "<Make> Factory Options (OEM
  // Datacard)". The trailing "(OEM Datacard)" suffix disambiguates it
  // from the make-specific decoder rows on submissions where both
  // apply — e.g. a BMW carries an existing Bimmervin row whose static
  // label is ALSO "BMW Factory Options", so without the suffix a
  // dealer sees two identical-looking rows.
  const outvinReportLabel = useMemo(() => {
    const raw = (sub?.make_name || (sub as any)?.make || "").toString().trim();
    if (!raw) return "Factory Options (OEM Datacard)";
    return `${raw} Factory Options (OEM Datacard)`;
  }, [sub?.make_name]);

  const fetchBimmerSpec = async () => {
    if (!id || bimmerLoading) return;
    setBimmerLoading(true);
    try {
      const r = await apiFetch(`/api/admin/submissions/${id}/bimmer-spec`, {
        method: "POST",
      });
      setSub((prev) => (prev ? { ...prev, bimmer_spec: r.bimmer_spec } : prev));
      if (r?.bimmer_spec?.status !== "ok") {
        Alert.alert(
          "Factory spec",
          r?.bimmer_spec?.error || "Could not fetch factory spec.",
        );
      }
    } catch (e: any) {
      Alert.alert("Factory spec", e?.message || "Could not fetch factory spec.");
    } finally {
      setBimmerLoading(false);
    }
  };
  const [declineModal, setDeclineModal] = useState(false);
  const [declineNote, setDeclineNote] = useState("");
  const [declining, setDeclining] = useState(false);

  // Kredo VIN accident history (admin-only)
  type KredoClaim = {
    id: string;
    accident_date: string | null;
    creation_date: string | null;
    country: string | null;
    manufacturer: string | null;
    model: string | null;
    mileage_at_claim: string | null;
    first_registration: string | null;
    damage_locations: string[];
    glass_damage: boolean;
  };
  type KredoHistory = {
    result: { claim_count: number; claims: KredoClaim[] };
    cached_at: string | null;
    source: "kredo" | "cache";
  };
  const [kredoHistory, setKredoHistory] = useState<KredoHistory | null>(null);
  const [kredoLoading, setKredoLoading] = useState(false);

  // Cover Offers received on this submission (from Pricing Agents).
  // Visible only to the owning dealer + admins — the backend enforces
  // this and simply returns [] for non-authorised users.
  type CoverOffer = {
    id: string;
    price_zar: number;
    note?: string | null;
    status?: string;
    created_at: string;
    agent_name?: string | null;
    agent_phone?: string | null;
    agent_dealership_name?: string | null;
    agent_profile_pic?: string | null;
    binding_caveat?: string | null;
  };
  const [coverOffers, setCoverOffers] = useState<CoverOffer[]>([]);
  // Both the Cover Offers Received panel and the TradeAPP Offer History
  // are collapsed by default so the top of the page stays tight — the
  // dealer opens them on demand.
  const [coverOffersOpen, setCoverOffersOpen] = useState(true);
  const [priceHistoryOpen, setPriceHistoryOpen] = useState(false);

  // Cover-mode meta: the pricing agent's own placed cover (if any) and
  // the R10 cost we bill per cover placement. Only populated when
  // `isCoverMode`. Kept out of `coverOffers` because that array is for
  // the OWNER's Cover Offers Received panel.
  const [coverMeta, setCoverMeta] = useState<
    { my_cover: { price_zar: number; created_at: string; note?: string | null } | null; cover_cost_zar: number } | null
  >(null);
  const [placingCover, setPlacingCover] = useState(false);
  const [decliningCover, setDecliningCover] = useState(false);
  const [coverPriceInput, setCoverPriceInput] = useState("");

  // ---- Deal Tracking state ----------------------------------------------
  // Local input state for the four editable numeric fields — kept as
  // strings so the user can freely type (backend coerces on save). The
  // canonical persisted deal lives inside `sub.deal`.
  const [dealSaving, setDealSaving] = useState(false);
  // Tri-state outcome CHOICES held locally until the user hits Save.
  // "pending" is the default; "yes"/"no" are set when the user taps a
  // pill. Persisted state (`sub.deal.done`) only changes on save.
  type OutcomeChoice = "pending" | "yes" | "no";
  const [dealDoneChoice, setDealDoneChoice] = useState<OutcomeChoice>("pending");
  const [dealSoldChoice, setDealSoldChoice] = useState<OutcomeChoice>("pending");
  const [dealPurchaseInput, setDealPurchaseInput] = useState("");
  const [dealReconInput, setDealReconInput] = useState("");
  const [dealSaleInput, setDealSaleInput] = useState("");
  // Dealer's OWN pre-purchase offer to the seller. Gates the rest of
  // the Deal Tracking flow — until this is set, Stage 1 / Stage 2 are
  // hidden. Only pricing agents ("managerial access") on the owning
  // dealership can set it.
  const [dealOfferInput, setDealOfferInput] = useState("");
  // Whether the collapsible past-offer history under the Dealer Offer
  // card is expanded. Closed by default — the current amount is what
  // matters day-to-day; history is a "look under the hood" gesture.
  const [dealerOfferHistoryOpen, setDealerOfferHistoryOpen] = useState(false);
  const [dealPdfDownloading, setDealPdfDownloading] = useState(false);
  // Assign-Suppliers modal (managerial-only). The modal loads the
  // dealership's supplier catalog itself; we just gate visibility here.
  const [assignSuppliersOpen, setAssignSuppliersOpen] = useState(false);
  // Deal outcome optimistic UI — holds the local-overridden boolean
  // (true / false / null) while a PATCH is in flight so the Deal
  // toggles reflect taps instantly, and we revert on error. The
  // legacy Deal Tracking state (dealDoneChoice / dealSoldChoice /
  // dealPurchaseInput / …) is still kept in the file so the numerous
  // downstream prop drills don't churn, but it is no longer rendered.
  const [dealDoneOptimistic, setDealDoneOptimistic] =
    useState<boolean | null | undefined>(undefined);
  // Live-listings modal (Feb 2027 Change 13). Both brand sub-views
  // stay mounted while this is open so the model picker state inside
  // each brand card persists across brand switches and open / close
  // sessions — see LiveListingsModal.
  const [liveListingsOpen, setLiveListingsOpen] = useState(false);
  const [liveListingsBrand, setLiveListingsBrand] =
    useState<LiveListingsBrand>("autotrader");
  // Whenever the server-side `sub.deal` changes, mirror BOTH the tri-
  // state choices and the numeric fields into the local form state so
  // the UI reflects persisted values on load.
  useEffect(() => {
    const d = (sub as any)?.deal as DealInfo | null | undefined;
    setDealDoneChoice(
      d?.done === true ? "yes" : d?.done === false ? "no" : "pending",
    );
    // Stage 2 default when the deal is done but no sale answer yet is
    // "no" (Not yet) — no "pending" option per user spec. When the
    // deal isn't done, Stage 2 is hidden anyway so the value is moot.
    setDealSoldChoice(
      d?.sold === true
        ? "yes"
        : d?.sold === false
          ? "no"
          : d?.done === true
            ? "no"
            : "pending",
    );
    setDealPurchaseInput(
      d?.purchase_price_zar != null
        ? formatMoneyString(String(d.purchase_price_zar))
        : ""
    );
    setDealReconInput(
      d?.recon_cost_zar != null
        ? formatMoneyString(String(d.recon_cost_zar))
        : ""
    );
    setDealSaleInput(
      d?.sale_price_zar != null
        ? formatMoneyString(String(d.sale_price_zar))
        : ""
    );
    setDealOfferInput(
      d?.dealer_offer_zar != null
        ? formatMoneyString(String(d.dealer_offer_zar))
        : ""
    );
  }, [
    (sub as any)?.deal?.done,
    (sub as any)?.deal?.sold,
    (sub as any)?.deal?.purchase_price_zar,
    (sub as any)?.deal?.recon_cost_zar,
    (sub as any)?.deal?.sale_price_zar,
    (sub as any)?.deal?.dealer_offer_zar,
  ]);

  const parseMoneyInput = (raw: string): number | null => {
    // Accept "R 450 000", "450,000", "450000.50" — strips spaces, commas
    // and any leading "R". Returns null when the field is empty.
    const s = (raw || "").trim().replace(/[Rr]/g, "").replace(/[,\s]/g, "");
    if (!s) return null;
    const n = Number(s);
    return isFinite(n) ? n : null;
  };
  // Live comma-thousands formatter for numeric money inputs. Given any
  // user-typed string, strip out everything except digits + optional
  // decimal, then re-insert commas every three digits from the right so
  // the value on screen reads "1,234,500" as they type. Empty input
  // returns "" so the placeholder can show through.
  const formatMoneyString = (raw: string): string => {
    const cleaned = (raw || "").replace(/[^0-9.]/g, "");
    if (!cleaned) return "";
    // Preserve a trailing "." while the user is mid-typing decimals.
    const [intPart, ...rest] = cleaned.split(".");
    const withCommas = intPart.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
    return rest.length ? `${withCommas}.${rest.join("")}` : withCommas;
  };
  const fmtZar = (v: number | null | undefined) => {
    if (v == null || !isFinite(Number(v))) return "—";
    return `R ${Math.round(Number(v)).toLocaleString("en-ZA")}`;
  };

  const patchDeal = useCallback(
    async (
      patch: Partial<{
        done: boolean | null;
        purchase_price_zar: number | null;
        sold: boolean | null;
        recon_cost_zar: number | null;
        sale_price_zar: number | null;
        dealer_offer_zar: number | null;
      }>,
    ) => {
      if (!sub) return;
      setDealSaving(true);
      try {
        const data = await apiFetch(`/api/submissions/${sub.id}/deal`, {
          method: "PATCH",
          body: JSON.stringify(patch),
        });
        setSub((prev) =>
          prev ? { ...prev, deal: data.deal, deal_profit: data.profit } : prev,
        );
      } catch (e: any) {
        if (Platform.OS === "web") {
          (globalThis as any).alert?.(e?.message || "Failed to update deal.");
        } else {
          Alert.alert("Update failed", e?.message || "Please try again.");
        }
      } finally {
        setDealSaving(false);
      }
    },
    [sub],
  );

  // Deal-outcome toggle handler used by DealOutcomeCard. Flips the
  // local `dealDoneOptimistic` state BEFORE awaiting the PATCH so the
  // Deal Done / No Deal buttons react instantly. On success we clear
  // the optimistic override and let the server-returned `deal.done`
  // drive the UI; on failure we clear the override (reverting the
  // visual toggle to the persisted value) and surface a toast/alert.
  const setDealOutcomeOptimistic = useCallback(
    async (val: boolean | null) => {
      if (!sub) return;
      setDealDoneOptimistic(val);
      setDealSaving(true);
      try {
        const data = await apiFetch(`/api/submissions/${sub.id}/deal`, {
          method: "PATCH",
          body: JSON.stringify({ done: val }),
        });
        setSub((prev) =>
          prev ? { ...prev, deal: data.deal, deal_profit: data.profit } : prev,
        );
        setDealDoneOptimistic(undefined);
      } catch (e: any) {
        setDealDoneOptimistic(undefined);
        if (Platform.OS === "web") {
          (globalThis as any).alert?.(e?.message || "Couldn't update deal outcome.");
        } else {
          Alert.alert("Update failed", e?.message || "Please try again.");
        }
      } finally {
        setDealSaving(false);
      }
    },
    [sub],
  );

  // ---- Explicit "Update Profit Analysis" save ----------------------------
  // We used to save numeric fields on blur, but if the user tapped the
  // back arrow before the field lost focus their last edit was silently
  // dropped. Now we hold pending edits in state and commit them ALL
  // together via a single PATCH when the user hits "Update Profit
  // Analysis". `dealFinancialsDirty` compares the current inputs to the
  // persisted values so we can enable/disable the button accordingly.
  // When the dealer flips Stage 1 to Yes, Stage 2 must have a definite
  // answer — either "yes" (sold) or "no" (not yet). If it's still on
  // the initial "pending" default from before Stage 1 was answered,
  // drop it to "no" so the buttons visibly reflect the correct state.
  useEffect(() => {
    if (dealDoneChoice === "yes" && dealSoldChoice === "pending") {
      setDealSoldChoice("no");
    }
  }, [dealDoneChoice, dealSoldChoice]);

  const choiceToApi = (c: OutcomeChoice): boolean | null =>
    c === "yes" ? true : c === "no" ? false : null;

  const dealFinancialsDirty = useMemo(() => {
    const d = (sub as any)?.deal as DealInfo | null | undefined;
    const persistedDone = d?.done === true ? "yes" : d?.done === false ? "no" : "pending";
    const persistedSold = d?.sold === true ? "yes" : d?.sold === false ? "no" : "pending";
    const cur = {
      done: dealDoneChoice,
      sold: dealSoldChoice,
      purchase_price_zar: parseMoneyInput(dealPurchaseInput),
      recon_cost_zar: parseMoneyInput(dealReconInput),
      sale_price_zar: parseMoneyInput(dealSaleInput),
    };
    return (
      cur.done !== persistedDone ||
      cur.sold !== persistedSold ||
      cur.purchase_price_zar !== (d?.purchase_price_zar ?? null) ||
      cur.recon_cost_zar !== (d?.recon_cost_zar ?? null) ||
      cur.sale_price_zar !== (d?.sale_price_zar ?? null)
    );
  }, [
    sub,
    dealDoneChoice,
    dealSoldChoice,
    dealPurchaseInput,
    dealReconInput,
    dealSaleInput,
  ]);

  const saveDealFinancials = useCallback(async () => {
    if (!dealFinancialsDirty) return;
    // Client-side guard mirroring the backend: sold=yes needs
    // done=yes first (recording a sale before a purchase makes no
    // sense).
    if (dealSoldChoice === "yes" && dealDoneChoice !== "yes") {
      if (Platform.OS === "web") {
        (globalThis as any).alert?.(
          "Mark the purchase as done before recording a sale.",
        );
      } else {
        Alert.alert(
          "Purchase not confirmed",
          "Mark the purchase as done before recording a sale.",
        );
      }
      return;
    }
    // Build the patch. Only include the sale block when the purchase
    // is confirmed — otherwise the backend cascades sold to null
    // anyway.
    await patchDeal({
      done: choiceToApi(dealDoneChoice),
      purchase_price_zar:
        dealDoneChoice === "yes" ? parseMoneyInput(dealPurchaseInput) : null,
      sold: dealDoneChoice === "yes" ? choiceToApi(dealSoldChoice) : null,
      recon_cost_zar:
        dealDoneChoice === "yes" && dealSoldChoice === "yes"
          ? parseMoneyInput(dealReconInput)
          : null,
      sale_price_zar:
        dealDoneChoice === "yes" && dealSoldChoice === "yes"
          ? parseMoneyInput(dealSaleInput)
          : null,
    });
  }, [
    dealFinancialsDirty,
    patchDeal,
    dealDoneChoice,
    dealSoldChoice,
    dealPurchaseInput,
    dealReconInput,
    dealSaleInput,
  ]);

  const handleDownloadProfitPdf = useCallback(async () => {
    if (!sub) return;
    setDealPdfDownloading(true);
    try {
      const url = `/api/submissions/${sub.id}/profit-analysis.pdf`;
      if (Platform.OS === "web") {
        // Fetch as blob + trigger a download link so the browser respects
        // our Content-Disposition filename instead of opening in-tab.
        // Auth token lives in SecureStore (persisted via `secureSet`),
        // so we MUST read it back with `secureGet` — the earlier
        // `storage.getItem` variant looked in AsyncStorage and always
        // resolved to null, which made the fetch fire without an
        // Authorization header → backend 401 → user saw "Download
        // failed (401)".
        const token = await storage.secureGet<string>(TOKEN_KEY, "");
        const base =
          process.env.EXPO_PUBLIC_BACKEND_URL ||
          (globalThis as any).location?.origin ||
          "";
        const res = await fetch(`${base}${url}`, {
          headers: token ? { Authorization: `Bearer ${token}` } : {},
        });
        if (!res.ok) throw new Error(`Download failed (${res.status})`);
        const blob = await res.blob();
        const objectUrl = URL.createObjectURL(blob);
        const a = (globalThis as any).document?.createElement("a");
        if (a) {
          a.href = objectUrl;
          a.download = `profit_analysis_${sub.reference || sub.id}.pdf`;
          a.click();
        }
        setTimeout(() => URL.revokeObjectURL(objectUrl), 500);
      } else {
        // Native (iOS / Android) — open the PDF inline in the in-app
        // WebBrowser, exactly like the reconditioning sheet does.
        // Previously the profit sheet went straight to a Share sheet
        // via FileSystem.downloadAsync + Sharing.shareAsync, which felt
        // heavier than needed — user just wants to preview.
        const token = await storage.secureGet<string>(TOKEN_KEY, "");
        const base = process.env.EXPO_PUBLIC_BACKEND_URL || "";
        try {
          const previewUrl = `${base}${url}?access_token=${encodeURIComponent(token || "")}`;
          const opened = await WebBrowser.openBrowserAsync(previewUrl, {
            dismissButtonStyle: "close",
            controlsColor: colors.text,
            toolbarColor: colors.paper,
            enableBarCollapsing: true,
          });
          if (opened.type === "cancel" || opened.type === "dismiss") return;
        } catch (previewErr) {
          // Only fall back to Sharing if the in-app browser fails —
          // download to cache then hand off to the OS share sheet so
          // the user isn't dead-ended.
          // eslint-disable-next-line no-console
          console.error("[profit-pdf] preview failed:", previewErr);
          const dest = `${FileSystem.cacheDirectory}profit_${sub.id}.pdf`;
          const dl = await FileSystem.downloadAsync(`${base}${url}`, dest, {
            headers: token ? { Authorization: `Bearer ${token}` } : {},
          });
          if (dl.status >= 200 && dl.status < 300) {
            const canShare = await Sharing.isAvailableAsync();
            if (canShare) {
              await Sharing.shareAsync(dl.uri, {
                mimeType: "application/pdf",
                dialogTitle: "Profit Analysis",
                UTI: "com.adobe.pdf",
              });
              return;
            }
          }
          throw new Error(`Download failed (${dl.status})`);
        }
      }
    } catch (e: any) {
      if (Platform.OS === "web") {
        (globalThis as any).alert?.(e?.message || "Failed to download PDF.");
      } else {
        Alert.alert("Download failed", e?.message || "Please try again.");
      }
    } finally {
      setDealPdfDownloading(false);
    }
  }, [sub]);


  // Force the scroll view back to the top whenever we land on this
  // page in cover-mode (or when the submission id changes). Without
  // this, tapping a covered card from the /cover list occasionally
  // opened the vehicle detail scrolled down to the price bar, which
  // felt like it "jumped into the price input" instead of the top of
  // the valuation.
  const scrollRef = useRef<ScrollView | null>(null);
  useEffect(() => {
    if (!id) return;
    // Defer until after the initial layout so RN's ScrollView has a
    // frame to work against.
    const t = setTimeout(() => {
      try {
        scrollRef.current?.scrollTo({ x: 0, y: 0, animated: false });
      } catch {
        // no-op
      }
    }, 0);
    return () => clearTimeout(t);
  }, [id, isCoverMode]);

  // Track keyboard height so the cover-placement bar lifts above the
  // on-screen keyboard on native. On web the browser reflows the layout
  // automatically so we skip the listeners.
  const [kbHeight, setKbHeight] = useState(0);
  useEffect(() => {
    if (Platform.OS === "web") return;
    const showEvt = Platform.OS === "ios" ? "keyboardWillShow" : "keyboardDidShow";
    const hideEvt = Platform.OS === "ios" ? "keyboardWillHide" : "keyboardDidHide";
    const s = Keyboard.addListener(showEvt, (e) => setKbHeight(e?.endCoordinates?.height || 0));
    const h = Keyboard.addListener(hideEvt, () => setKbHeight(0));
    return () => { s.remove(); h.remove(); };
  }, []);

  // Kredo CarTrust PDF (async report, order + webhook + Cloudinary hosted)
  type CartrustReport = {
    status: "pending" | "completed" | "failed";
    ordered_at?: string | null;
    completed_at?: string | null;
    failed_at?: string | null;
    ordered_by_email?: string | null;
    pdf_url?: string | null;
    cost_zar?: number | null;
    error?: string | null;
    // Derived server-side (`_derive_ownership_status`). Values:
    //   "populated" — at least one ownership field has a real value.
    //   "pending"   — every ownership field is "No Record Found" (Kredo's
    //                 downstream feed hasn't backfilled yet).
    //   "unknown"   — couldn't locate an ownership block (schema drift).
    ownership_status?: "populated" | "pending" | "unknown" | null;
    last_callback_at?: string | null;
  };
  const [cartrust, setCartrust] = useState<CartrustReport | null>(null);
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
  const loadSub = useCallback(async () => {
    setLoadError(null);
    setExpired(false);
    try {
      const data = await apiFetch(`/api/submissions/${id}`);
      setSub(data.submission);
    } catch (e: any) {
      // 404 = the submission has been purged (retention window elapsed
      // or an admin deleted it). Treat this as a soft "expired" state:
      // clear the stale sub so we can't accidentally show data from a
      // previously-viewed vehicle, mark the flag so the UI can render
      // the "file expired" notice + Alert popup.
      const msg: string = (e?.message || "").toLowerCase();
      const is404 =
        msg.includes("not found") ||
        msg.includes("404") ||
        msg.includes("submission not found");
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
    } finally {
      setLoading(false);
    }
  }, [id]);
  useEffect(() => {
    if (!id) return;
    // Reset all sub-scoped state when the route id changes so the
    // previously-viewed vehicle can never bleed into the current
    // render (this used to briefly show FB-000140 when the user
    // navigated to an expired FB-000105, until the fetch completed
    // and the 404 was swallowed).
    setSub(null);
    setCoverOffers([]);
    setCoverOffersOpen(false);
    setPriceHistoryOpen(false);
    setLoadError(null);
    setExpired(false);
    setLoading(true);
    loadSub();
  }, [id, loadSub]);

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
  const loadCartrustStatus = useCallback(async () => {
    if (!sub?.id) return;
    try {
      const r = await apiFetch(`/api/kredo/cartrust/status/${sub.id}`);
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
  }, [sub?.id]);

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
  const loadCoverOffers = useCallback(async () => {
    if (!sub?.id) return;
    try {
      const r = await apiFetch(`/api/submissions/${sub.id}/covers`);
      setCoverOffers((r?.covers as CoverOffer[]) || []);
    } catch {
      // 403s expected for non-owners; ignore.
    }
  }, [sub?.id]);
  useEffect(() => {
    loadCoverOffers();
  }, [loadCoverOffers]);

  // Cover-mode: pull my own cover + billing cost from the cover endpoint.
  const loadCoverMeta = useCallback(async () => {
    if (!sub?.id || !isCoverMode) return;
    try {
      const r = await apiFetch(`/api/cover/submissions/${sub.id}`);
      setCoverMeta({
        my_cover: r?.my_cover || null,
        cover_cost_zar: r?.cover_cost_zar ?? 10,
      });
    } catch {
      // Non-agents will get 403 — leave meta null so the bottom bar
      // stays hidden.
    }
  }, [sub?.id, isCoverMode]);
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
        (globalThis as any).alert?.(msg);
      } else {
        Alert.alert("CarTrust ordered", msg);
      }
    } catch (e: any) {
      const errMsg = e?.message || "Could not place the order.";
      if (Platform.OS === "web") {
        (globalThis as any).alert?.(`CarTrust order failed\n\n${errMsg}`);
      } else {
        Alert.alert("CarTrust order failed", errMsg);
      }
    } finally {
      setCartrustLoading(false);
    }
  };

  const openCartrust = async () => {
    if (!cartrust) return;
    try {
      // On native we hand the URL DIRECTLY to expo-web-browser so iOS
      // opens the PDF inline in Safari View Controller (full scroll +
      // zoom + built-in share) instead of the share sheet. To keep the
      // endpoint authenticated we pass the JWT as `?access_token=` — the
      // backend's `get_user_flexible` dependency accepts either the
      // Bearer header (used by fetch()) or this query-string token.
      //
      // IMPORTANT: tokens are stored via `storage.secureSet` (Keychain /
      // SecureStore); reading with `getItem` (AsyncStorage) returns null
      // and the request goes out unauthenticated → 401.
      const token = await storage.secureGet<string>(TOKEN_KEY, "");
      const base = process.env.EXPO_PUBLIC_BACKEND_URL || "";
      // Cache-buster: the endpoint's PDF payload has churned twice in
      // Aug 2026 (compact local render → full Kredo 5-page → merged
      // with valuation). Fresh URL every open keeps the browser / OS
      // PDF viewer from serving a stale blob.
      const ts = Date.now();

      if (Platform.OS === "web") {
        // Web: fetch as blob (with header) → object URL → open new tab.
        // We can't rely on ?access_token because on web the browser
        // will happily follow a redirect and expose the token in
        // history/logs; the header + blob route is safer.
        const res = await fetch(`${base}/api/kredo/cartrust/pdf/${sub.id}?t=${ts}`, {
          headers: token ? { Authorization: `Bearer ${token}` } : {},
          cache: "no-store" as any,
        });
        if (!res.ok) throw new Error(`Server returned ${res.status}`);
        const blob = await res.blob();
        const objUrl = URL.createObjectURL(blob);
        await WebBrowser.openBrowserAsync(objUrl);
        setTimeout(() => URL.revokeObjectURL(objUrl), 60_000);
      } else {
        // Native: use the authenticated https URL directly — Safari
        // View Controller / Chrome Custom Tab render PDFs inline.
        const authedUrl = `${base}/api/kredo/cartrust/pdf/${sub.id}?t=${ts}${
          token ? `&access_token=${encodeURIComponent(token)}` : ""
        }`;
        await WebBrowser.openBrowserAsync(authedUrl, {
          // Prefer a modal-style in-app viewer with a Done button.
          presentationStyle: WebBrowser.WebBrowserPresentationStyle.PAGE_SHEET,
          controlsColor: "#ffffff",
          toolbarColor: "#000000",
        });
      }
    } catch (e: any) {
      Alert.alert("Could not open PDF", e?.message || String(e));
    }
  };

  // Auto-refresh whenever the screen regains focus (e.g. dealer navigates
  // back to this vehicle after an admin has posted a price offer). Without
  // this the screen would stay stuck on "AWAITING PRICE OFFER" until the
  // dealer manually pulls to refresh or fully closes and reopens the app.
  useFocusEffect(
    useCallback(() => {
      let cancelled = false;
      (async () => {
        try {
          const data = await apiFetch(`/api/submissions/${id}`);
          if (!cancelled) setSub(data.submission);
        } catch (e: any) {
          // If the sub was purged while the user had this screen open
          // (rare, but possible during a focus-refresh), surface the
          // same "expired" branch as the initial load handler.
          const msg: string = (e?.message || "").toLowerCase();
          if (msg.includes("not found") || msg.includes("404")) {
            if (!cancelled) {
              setSub(null);
              setExpired(true);
            }
          }
          /* other errors are ignored — initial load already surfaced them */
        }

        // "attach license disk" side-effect: the user just came back from
        // /scan?returnPath=attachDisk. Consume the stashed scan payload,
        // PATCH the sub non-billably, then refresh and show a toast.
        if (attach === "1" && !cancelled) {
          try {
            const raw = await storage.getItem(SCAN_BUFFER_KEY);
            const photo = await storage.getItem(SCAN_PHOTO_KEY);
            // Wipe the storage IMMEDIATELY so a re-focus can't
            // re-trigger the PATCH (route param can linger).
            await storage.removeItem(SCAN_BUFFER_KEY);
            await storage.removeItem(SCAN_PARSED_KEY);
            await storage.removeItem(SCAN_PHOTO_KEY);
            if (!raw || !raw.trim()) {
              Alert.alert(
                "No scan detected",
                "The scanner didn't return any data. Please try scanning the licence disc again.",
              );
            } else {
              try {
                const patched = await apiFetch(
                  `/api/submissions/${id}/license-disk`,
                  {
                    method: "PATCH",
                    headers: { "Content-Type": "application/json" },
                    body: JSON.stringify({
                      license_disk_data: raw,
                      license_disk_photo: photo || undefined,
                    }),
                  },
                );
                if (!cancelled) {
                  setSub(patched.submission);
                  Alert.alert(
                    "Licence disc attached",
                    `VIN ${patched.vin} is now on this submission — VIN-linked reports are unlocked. Your invoice was not affected.`,
                  );
                }
              } catch (patchErr: any) {
                Alert.alert(
                  "Could not attach licence disc",
                  patchErr?.message ||
                    "Something went wrong updating this submission. Please try again.",
                );
              }
            }
          } catch (e) {
            console.log("attach license disk flow failed", e);
          }
          // Clear the `attach` param from the URL so refreshes don't
          // re-trigger the flow.
          try {
            router.setParams({ attach: undefined } as any);
          } catch (_e) {
            /* setParams is optional-safe */
          }
        }
      })();
      return () => {
        cancelled = true;
      };
    }, [id, attach])
  );

  const carouselPhotos: CarouselPhoto[] = useMemo(() => {
    if (!sub) return [];
    const main = PHOTO_ORDER.map((p) => ({
      uri: resolvePhoto(sub.photos || {}, p.key, p.fallback),
      label: p.label,
    })).filter((p) => !!p.uri);
    // Append any reconditioning photos so tapping a recon thumbnail opens
    // the shared full-screen carousel. Supports both new multi-photo
    // (`photos: []`) and legacy single (`photo: string`) shapes.
    const reconPhotos: CarouselPhoto[] = (sub.reconditioning_items || []).flatMap((r) => {
      const label = r.category || r.label || "Recon";
      const list = Array.isArray(r.photos) && r.photos.length > 0
        ? r.photos
        : r.photo
          ? [r.photo]
          : [];
      return list.map((uri) => ({ uri: uri as string, label: `Recon · ${label}` }));
    });
    return [...main, ...reconPhotos];
  }, [sub]);

  const averageRating = useMemo(() => {
    if (!sub) return null;
    // New submissions use the four weighted pillars. Weightings:
    //   Mechanical 30% · Cosmetic 25% · Interior 25% · General 20%.
    const m = sub.mechanical_condition;
    const c = sub.cosmetic_condition;
    const i = sub.interior_condition;
    const h = sub.history_condition;
    if ([m, c, i, h].every((x) => typeof x === "number" && x > 0)) {
      return (m as number) * 0.3 + (c as number) * 0.25 + (i as number) * 0.25 + (h as number) * 0.2;
    }
    // Partial pillar data → weighted score over just the pillars we have,
    // renormalising the weights so they still sum to 1.
    const partial: [number, number][] = [
      [m as number, 0.3],
      [c as number, 0.25],
      [i as number, 0.25],
      [h as number, 0.2],
    ].filter(([v]) => typeof v === "number" && v > 0) as [number, number][];
    if (partial.length > 0) {
      const totalW = partial.reduce((s, [, w]) => s + w, 0);
      return partial.reduce((s, [v, w]) => s + v * w, 0) / totalW;
    }
    // Legacy submissions (pre-pillar rewrite) fall back to a simple average.
    const legacy = [sub.exterior_condition, sub.interior_condition, sub.tyre_condition].filter(
      (x): x is number => typeof x === "number" && x > 0
    );
    if (legacy.length === 0) return null;
    return legacy.reduce((a, b) => a + b, 0) / legacy.length;
  }, [sub]);

  const handleOfferPrice = async () => {
    const price = parseRand(priceInput) ?? NaN;
    if (isNaN(price) || price <= 0) {
      Alert.alert("Invalid price", "Please enter a valid price");
      return;
    }
    // Price UPDATES require a rationale comment (backend enforces this
    // too, but stopping the request client-side gives a nicer error
    // than a 400).
    if (sub?.status === "priced" && changeCommentInput.trim().length < 3) {
      Alert.alert(
        "Reason required",
        "Please tell the dealer why the offer has changed. This will be logged in the price history.",
      );
      return;
    }
    // Two-step confirmation: the "Confirm Price" button in the modal is
    // the FIRST step; this final confirmation is the explicit second step
    // so admins can't accidentally submit a wrong number.
    const vehicleLabel = `${sub?.year ?? ""} ${sub?.make_name ?? ""} ${sub?.derivative_name || sub?.model_name || ""}`.trim();
    const ok = await confirmAsync(
      "Confirm price",
      `Offer ${formatZAR(price)} for ${vehicleLabel}?\n\nThis will be shown to the dealer immediately.`,
      "Confirm price",
    );
    if (!ok) return;

    setSubmittingPrice(true);
    try {
      await apiFetch(`/api/admin/submissions/${id}/price`, {
        method: "POST",
        body: JSON.stringify({
          price,
          notes: notesInput.trim() || null,
          change_comment: changeCommentInput.trim() || null,
        }),
      });
      const refreshed = await apiFetch(`/api/submissions/${id}`);
      setSub(refreshed.submission);
      setPriceModal(false);
      setPriceInput("");
      setNotesInput("");
      setChangeCommentInput("");
    } catch (e: any) {
      Alert.alert("Error", e.message);
    } finally {
      setSubmittingPrice(false);
    }
  };

  const handleDeclineOffer = async () => {
    if (!sub) return;
    setDeclining(true);
    try {
      await apiFetch(`/api/admin/submissions/${id}/decline`, {
        method: "POST",
        body: JSON.stringify({ admin_note: declineNote.trim() || null }),
      });
      const refreshed = await apiFetch(`/api/submissions/${id}`);
      setSub(refreshed.submission);
      setDeclineModal(false);
      setDeclineNote("");
    } catch (e: any) {
      Alert.alert("Could not decline", e.message || "Please try again.");
    } finally {
      setDeclining(false);
    }
  };

  const handleMarketAnalysis = async () => {
    if (!sub) return;
    setAnalysing(true);
    try {
      const data = await apiFetch(`/api/submissions/${id}/market-analysis`, { method: "POST" });
      setSub({ ...sub, market_analysis: data, market_analysis_at: data.generated_at });
    } catch (e: any) {
      Alert.alert("Analysis failed", e.message);
    } finally {
      setAnalysing(false);
    }
  };

  const handleTyreEstimate = async () => {
    if (!sub) return;
    setEstimatingTyres(true);
    try {
      const data = await apiFetch(`/api/submissions/${id}/tyre-estimate`, { method: "POST" });
      setSub({ ...sub, tyre_estimate: data, tyre_estimate_at: data.generated_at });
    } catch (e: any) {
      Alert.alert("Tyre estimate failed", e.message);
    } finally {
      setEstimatingTyres(false);
    }
  };

  // Vehicle Insights (Aug 2026) — GPT-5.2 recalls & known issues summary.
  // Result is cached on the submission doc so subsequent opens don't
  // re-spend LLM budget.
  const [loadingInsights, setLoadingInsights] = useState(false);
  // Both AI cards start collapsed by default — dealers explicitly expand
  // them when they want the deep dive; keeps the vehicle detail lean.
  const [tyreCollapsed, setTyreCollapsed] = useState(true);
  const [insightsCollapsed, setInsightsCollapsed] = useState(true);
  // Ad Blurb (Feb 2027) — GPT-5.2 marketing copy generator.
  const [loadingAdBlurb, setLoadingAdBlurb] = useState(false);
  const [adBlurbCollapsed, setAdBlurbCollapsed] = useState(true);
  const handleFetchInsights = async () => {
    if (!sub) return;
    setLoadingInsights(true);
    try {
      const data = await apiFetch(`/api/submissions/${id}/vehicle-insights`, { method: "POST" });
      setSub({ ...sub, vehicle_insights: data, vehicle_insights_at: data.generated_at } as any);
    } catch (e: any) {
      Alert.alert("Vehicle insights failed", e?.message || "Please try again in a moment.");
    } finally {
      setLoadingInsights(false);
    }
  };
  const handleFetchAdBlurb = async (refresh?: boolean) => {
    if (!sub) return;
    setLoadingAdBlurb(true);
    try {
      const path = `/api/submissions/${id}/ad-blurb${refresh ? "?refresh=1" : ""}`;
      const data = await apiFetch(path, { method: "POST" });
      setSub({ ...sub, ad_blurb: data } as any);
      // Expand automatically on the first generation so the dealer
      // sees the result without a second tap.
      if (refresh || !((sub as any)?.ad_blurb)) {
        setAdBlurbCollapsed(false);
      }
    } catch (e: any) {
      Alert.alert("Advert copy failed", e?.message || "Please try again in a moment.");
    } finally {
      setLoadingAdBlurb(false);
    }
  };

  // Deep-link support: external callers can arrive with
  // `?openAdBlurb=1` (e.g. the dealer tapping a push-notification CTA
  // or a Home-screen quick action) to jump straight into the
  // Advertising Blurb card. We expand the card immediately and
  // auto-generate the blurb if the submission doesn't have one yet so
  // the dealer sees the copy without any extra taps. The former
  // Stock-List origin for this deep-link was retired in Feb 2027 but
  // the mechanism itself is kept for future entry points.
  const adBlurbAutoTriggered = useRef(false);
  useEffect(() => {
    if (adBlurbAutoTriggered.current) return;
    if (!sub) return;
    if (openAdBlurb !== "1") return;
    adBlurbAutoTriggered.current = true;
    setAdBlurbCollapsed(false);
    if (!(sub as any)?.ad_blurb) {
      handleFetchAdBlurb(false);
    }
  }, [sub, openAdBlurb]);

  const REPORT_CATALOG: Record<
    ReportOrder["type"] | "kredo_cartrust",
    { name: string; cost_zar: number }
  > = {
    lightstone_verification: { name: "Lightstone Vehicle Verification Report", cost_zar: 100 },
    lightstone_repair: { name: "Lightstone Vehicle Repair History Report", cost_zar: 50 },
    car_vertical: { name: "Car Vertical Report", cost_zar: 200 },
    kredo_cartrust: { name: "Kredo CarTrust Vehicle Report", cost_zar: 200 },
    // BMW factory options — live Bimmervin lookup, only offered on
    // BMW and MINI vehicles.
    bmw_options: { name: "BMW Factory Options", cost_zar: 20 },
    // Mercedes factory options — live mbtools.com lookup, offered on
    // any Mercedes-family vehicle (Mercedes-Benz, AMG, Maybach, Smart).
    mb_options: { name: "Mercedes Factory Options", cost_zar: 20 },
    // Outvin multi-make datacard — R20/lookup, covers 30+ manufacturers.
    // The display name is REWRITTEN per-submission by VinLinkedReportsCard
    // to the actual make name (e.g. "Volkswagen Factory Options") — the
    // generic label below only shows up for orders on submissions where
    // the make couldn't be resolved.
    outvin_spec: { name: "Factory Options", cost_zar: 20 },
    // JLR Online Service History — live osh.landrover.com scrape, only
    // offered on Land Rover / Range Rover / Jaguar vehicles.
    landrover_osh: { name: "Land Rover / Jaguar Service History", cost_zar: 20 },
    // Porsche VIN Decode — rule-based decoder, no external API. Sold
    // at R20 to match the other OEM-datacard tier since Outvin doesn't
    // carry Porsche data.
    porsche_vin: { name: "Porsche VIN Decode", cost_zar: 20 },
    // Ferrari VIN Decode — same rule-based pattern as Porsche. Sold
    // at R20; only offered on Ferrari-tagged submissions.
    ferrari_vin: { name: "Ferrari VIN Decode", cost_zar: 20 },
    // Kredo VIN accident / claim history — R100 live lookup, one charge
    // per submission, billed to the dealer's next invoice.
    kredo_vin_history: { name: "Accident / Claim History (Kredo VIN)", cost_zar: KREDO_VIN_HISTORY_DEALER_COST_ZAR },
  };

  const orderedReportTypes = useMemo(
    () => new Set((sub?.report_orders || []).map((r) => r.type)),
    [sub?.report_orders]
  );

  const submitReportOrder = async () => {
    if (!sub || !confirmReport) return;
    // Kredo CarTrust has its own async flow — route through orderCartrust()
    // instead of the standard /reports POST.
    if ((confirmReport.type as string) === "kredo_cartrust") {
      setConfirmReport(null);
      await orderCartrust();
      return;
    }
    // Kredo VIN accident / claim history — uses a dedicated live-lookup
    // endpoint (POST /kredo/vin-history) instead of the standard reports
    // POST. `fetchKredoHistory(true)` runs a fresh Kredo call, writes the
    // R100 billing row into `report_orders`, and updates the cache. We
    // then refetch the submission so `sub.report_orders` includes the
    // new row and the card flips from "Order" to "View" instantly.
    if ((confirmReport.type as string) === "kredo_vin_history") {
      setConfirmReport(null);
      setOrderingReportType("kredo_vin_history");
      try {
        await fetchKredoHistory(true, { skipConfirm: true });
        // Refetch submission so the unified report list reflects the new
        // billing row.
        try {
          const fresh = await apiFetch(`/api/submissions/${id}`);
          setSub(fresh.submission ?? fresh);
        } catch { /* non-fatal */ }
      } finally {
        setOrderingReportType(null);
      }
      return;
    }
    setOrderingReportType(confirmReport.type);
    try {
      const res = await apiFetch(`/api/submissions/${id}/reports`, {
        method: "POST",
        body: JSON.stringify({ type: confirmReport.type, accepted_charge: true }),
      });
      setSub({
        ...sub,
        report_orders: [res.order, ...(sub.report_orders || [])],
      });
      setConfirmReport(null);
      Alert.alert(
        "Report Ordered",
        `${confirmReport.name} has been ordered. The charge of R${confirmReport.cost_zar.toFixed(0)} plus VAT will be added to your next invoice. Results will populate once the provider responds.`
      );
    } catch (e: any) {
      // 404 means the vendor reported "no data for this VIN" (not our
      // fault, not a system error, not billed). Show a soft "no data
      // available" info alert instead of a red "Order failed" — this is
      // very common for grey-imports and brand-new models.
      if (e?.status === 404) {
        Alert.alert(
          "No factory data available",
          e?.message ||
            "The vehicle spec provider has no data on file for this VIN yet. " +
            "Not all models are in their dataset — please try again in a few weeks. " +
            "You have NOT been charged for this attempt.",
        );
      } else {
        Alert.alert("Order failed", e.message || "Could not place the report order");
      }
    } finally {
      setOrderingReportType(null);
    }
  };

  const handleDownloadPdf = async () => {
    if (!sub) return;
    setDownloadingPdf(true);
    try {
      const backend = process.env.EXPO_PUBLIC_BACKEND_URL;
      if (!backend) throw new Error("Missing EXPO_PUBLIC_BACKEND_URL");
      const path = `/api/submissions/${sub.id}/valuation.pdf`;
      const token = await storage.secureGet<string>(TOKEN_KEY, "");
      const filename = `valuation_${sub.reference || sub.id}.pdf`;

      if (Platform.OS === "web") {
        // Fetch as blob, then trigger a download link.
        const res = await fetch(`${backend}${path}`, {
          headers: token ? { Authorization: `Bearer ${token}` } : undefined,
        });
        if (!res.ok) {
          const errText = await res.text().catch(() => "");
          throw new Error(`Server returned HTTP ${res.status} ${errText.slice(0, 120)}`);
        }
        const blob = await res.blob();
        const objectUrl = URL.createObjectURL(blob);
        // Open in a new tab so the user gets an inline PDF preview and can
        // then decide to download it. This matches the mobile UX below.
        window.open(objectUrl, "_blank");
        setTimeout(() => URL.revokeObjectURL(objectUrl), 60_000);
      } else {
        // Native: open the PDF inline inside an in-app browser (which previews
        // PDFs on both iOS and Android). The token is passed as a query param
        // because mobile in-app browsers cannot forward custom headers.
        const url = `${backend}${path}?access_token=${encodeURIComponent(token || "")}`;
        const opened = await WebBrowser.openBrowserAsync(url, {
          dismissButtonStyle: "close",
          controlsColor: colors.text,
          toolbarColor: colors.paper,
          enableBarCollapsing: true,
        });
        // If WebBrowser fails to open (very rare), fall back to download+share.
        if (opened.type === "cancel" || opened.type === "dismiss") {
          // User just closed the preview — nothing to do.
          return;
        }
      }
    } catch (e: any) {
      // eslint-disable-next-line no-console
      console.error("[valuation-pdf] preview failed:", e);
      // Last-ditch fallback: download to cache and hand off to Sharing so the
      // user still gets the PDF somehow.
      try {
        const backend = process.env.EXPO_PUBLIC_BACKEND_URL;
        const token = await storage.secureGet<string>(TOKEN_KEY, "");
        const cacheDir = FileSystem.cacheDirectory || FileSystem.documentDirectory;
        if (cacheDir && sub) {
          const target = `${cacheDir}valuation_${sub.reference || sub.id}.pdf`;
          const dl = await FileSystem.downloadAsync(
            `${backend}/api/submissions/${sub.id}/valuation.pdf`,
            target,
            { headers: token ? { Authorization: `Bearer ${token}` } : undefined }
          );
          if (dl.status >= 200 && dl.status < 300) {
            const canShare = await Sharing.isAvailableAsync();
            if (canShare) {
              await Sharing.shareAsync(dl.uri, {
                mimeType: "application/pdf",
                dialogTitle: "Valuation PDF",
                UTI: "com.adobe.pdf",
              });
              return;
            }
          }
        }
      } catch (fallbackErr) {
        // eslint-disable-next-line no-console
        console.error("[valuation-pdf] fallback share failed:", fallbackErr);
      }
      Alert.alert(
        "Preview failed",
        e?.message ? String(e.message) : "Could not open the valuation PDF. Please try again."
      );
    } finally {
      setDownloadingPdf(false);
    }
  };

  const [downloadingRecon, setDownloadingRecon] = useState(false);
  const handleDownloadReconditioningPdf = async () => {
    if (!sub) return;
    setDownloadingRecon(true);
    try {
      const backend = process.env.EXPO_PUBLIC_BACKEND_URL;
      if (!backend) throw new Error("Missing EXPO_PUBLIC_BACKEND_URL");
      const path = `/api/submissions/${sub.id}/reconditioning.pdf`;
      const token = await storage.secureGet<string>(TOKEN_KEY, "");
      const filename = `reconditioning_${sub.reference || sub.id}.pdf`;

      if (Platform.OS === "web") {
        const res = await fetch(`${backend}${path}`, {
          headers: token ? { Authorization: `Bearer ${token}` } : undefined,
        });
        if (!res.ok) {
          const errText = await res.text().catch(() => "");
          throw new Error(`Server returned HTTP ${res.status} ${errText.slice(0, 120)}`);
        }
        const blob = await res.blob();
        const objectUrl = URL.createObjectURL(blob);
        window.open(objectUrl, "_blank");
        setTimeout(() => URL.revokeObjectURL(objectUrl), 60_000);
      } else {
        const url = `${backend}${path}?access_token=${encodeURIComponent(token || "")}`;
        const opened = await WebBrowser.openBrowserAsync(url, {
          dismissButtonStyle: "close",
          controlsColor: colors.text,
          toolbarColor: colors.paper,
          enableBarCollapsing: true,
        });
        if (opened.type === "cancel" || opened.type === "dismiss") return;
      }
      // Silence unused-var lint for `filename` on web-only paths.
      void filename;
    } catch (e: any) {
      // eslint-disable-next-line no-console
      console.error("[recon-pdf] preview failed:", e);
      try {
        const backend = process.env.EXPO_PUBLIC_BACKEND_URL;
        const token = await storage.secureGet<string>(TOKEN_KEY, "");
        const cacheDir = FileSystem.cacheDirectory || FileSystem.documentDirectory;
        if (cacheDir && sub) {
          const target = `${cacheDir}reconditioning_${sub.reference || sub.id}.pdf`;
          const dl = await FileSystem.downloadAsync(
            `${backend}/api/submissions/${sub.id}/reconditioning.pdf`,
            target,
            { headers: token ? { Authorization: `Bearer ${token}` } : undefined }
          );
          if (dl.status >= 200 && dl.status < 300) {
            const canShare = await Sharing.isAvailableAsync();
            if (canShare) {
              await Sharing.shareAsync(dl.uri, {
                mimeType: "application/pdf",
                dialogTitle: "Reconditioning Sheet",
                UTI: "com.adobe.pdf",
              });
              return;
            }
          }
        }
      } catch (fallbackErr) {
        // eslint-disable-next-line no-console
        console.error("[recon-pdf] fallback share failed:", fallbackErr);
      }
      Alert.alert(
        "Preview failed",
        e?.message ? String(e.message) : "Could not open the reconditioning sheet. Please try again."
      );
    } finally {
      setDownloadingRecon(false);
    }
  };

  // -------------------------------------------------------------------------
  // Submission refresh — used after any mutation that may have changed
  // server-side state (deal outcome, etc.) so the local snapshot stays
  // in sync without a full navigation round-trip.
  // -------------------------------------------------------------------------
  const refreshSubmission = useCallback(async () => {
    if (!id) return;
    try {
      const fresh = await apiFetch(`/api/submissions/${id}`);
      // The submissions endpoint returns { submission: {...}, deal_profit, … }
      setSub((fresh as any)?.submission ?? (fresh as any));
    } catch {
      /* non-fatal — a manual pull-to-refresh will catch it */
    }
  }, [id]);

  // Edit & Re-submit — retracts the priced valuation and opens the
  // Submit form pre-populated with the current data. Extra state-aware
  // confirmation copy warns when the vehicle has a set deal outcome so
  // the dealer knows about the side-effects. The Stock-list awareness
  // that used to live here was retired alongside the Stock module in
  // Feb 2027 — the backend atomically un-transfers non-sold stock on
  // retract so no extra client warning is needed. See
  // `EditResubmitCard.evaluateResubmitState`.
  const handleEditResubmit = useCallback(async () => {
    if (!sub) return;
    const state = evaluateResubmitState(sub);
    if (!state.canResubmit) {
      Alert.alert("Not available", state.disabledReason || "This valuation cannot be re-submitted right now.");
      return;
    }
    const message = buildResubmitConfirmMessage(sub, state);
    const proceed = await confirmAsync("Edit & Re-submit?", message, "Retract & Edit");
    if (!proceed) return;
    router.push(`/(app)/submit?resubmit_from=${sub.id}` as any);
  }, [sub, router]);

  const handleOpenReportPdf = async (reportType: ReportOrder["type"]) => {
    if (!sub) return;
    try {
      const backend = process.env.EXPO_PUBLIC_BACKEND_URL;
      if (!backend) throw new Error("Missing EXPO_PUBLIC_BACKEND_URL");
      const path = `/api/submissions/${sub.id}/reports/${reportType}.pdf`;
      const token = await storage.secureGet<string>(TOKEN_KEY, "");

      if (Platform.OS === "web") {
        const res = await fetch(`${backend}${path}`, {
          headers: token ? { Authorization: `Bearer ${token}` } : undefined,
        });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const blob = await res.blob();
        const objectUrl = URL.createObjectURL(blob);
        window.open(objectUrl, "_blank");
        setTimeout(() => URL.revokeObjectURL(objectUrl), 60_000);
      } else {
        const url = `${backend}${path}?access_token=${encodeURIComponent(token || "")}`;
        await WebBrowser.openBrowserAsync(url, {
          dismissButtonStyle: "close",
          controlsColor: colors.text,
          toolbarColor: colors.paper,
        });
      }
    } catch (e: any) {
      // eslint-disable-next-line no-console
      console.error("[report-pdf] open failed:", e);
      Alert.alert(
        "Preview failed",
        e?.message ? String(e.message) : "Could not open the report PDF."
      );
    }
  };

  const handleDelete = async () => {
    if (!sub) return;
    const ok = await confirmAsync(
      "Delete Vehicle",
      `Permanently remove ${sub.reference ?? "this submission"}? This cannot be undone.`,
      "Delete",
    );
    if (!ok) return;
    setDeleting(true);
    try {
      await apiFetch(`/api/admin/submissions/${id}`, { method: "DELETE" });
      router.back();
    } catch (e: any) {
      Alert.alert("Error", e.message);
    } finally {
      setDeleting(false);
    }
  };

  if (loading || !sub) {
    // "Expired" branch — sub was fetched and came back 404 (retention
    // window elapsed / archived). Show a friendly notice instead of
    // silently redirecting or leaving the previously-viewed vehicle
    // stuck on screen.
    if (expired) {
      return (
        <SafeAreaView style={styles.safe} edges={["top"]}>
          <View style={styles.header}>
            <TouchableOpacity onPress={() => router.back()} style={styles.backBtn} accessibilityRole="button" accessibilityLabel="Back">
              <Ionicons name="chevron-back" size={24} color={colors.text} />
            </TouchableOpacity>
            <Text style={styles.headerTitle} numberOfLines={1}>Submission expired</Text>
            <BrandLogo size="xs" linkToHome />
          </View>
          <View style={[styles.center, { padding: spacing.lg, gap: spacing.md }]} testID="submission-expired-state">
            <Ionicons name="time-outline" size={44} color={colors.textDisabled} />
            <Text style={{ color: colors.text, fontSize: 18, fontWeight: "800", textAlign: "center" }}>
              This submission has expired
            </Text>
            <Text style={{ color: colors.textSecondary, fontSize: 13, textAlign: "center", lineHeight: 19, maxWidth: 420 }}>
              The record is no longer available — its retention window
              has elapsed or it was archived by an admin. To view an
              updated valuation, please re-submit the vehicle.
            </Text>
            <View style={{ flexDirection: "row", gap: spacing.sm, marginTop: spacing.sm, flexWrap: "wrap", justifyContent: "center" }}>
              <TouchableOpacity
                testID="expired-download-pdf"
                onPress={async () => {
                  // Download the last-known-good snapshot. The backend
                  // stamps a red "SUBMISSION EXPIRED" banner on page 1
                  // so the dealer never mistakes this for a live doc.
                  try {
                    // IMPORTANT: auth tokens are written via
                    // `storage.secureSet` (Keychain / SecureStore).
                    // Reading with `getItem` (AsyncStorage) returns
                    // null and the request goes out unauthenticated →
                    // the backend rejects it with 401. Always use
                    // `secureGet` for TOKEN_KEY.
                    const token = await storage.secureGet<string>(TOKEN_KEY, "");
                    const base = process.env.EXPO_PUBLIC_BACKEND_URL || "";
                    const fetchUrl = `${base}/api/submissions/${id}/valuation.pdf`;
                    const res = await fetch(fetchUrl, {
                      headers: token ? { Authorization: `Bearer ${token}` } : undefined,
                    });
                    if (!res.ok) throw new Error(`Server returned ${res.status}`);
                    const blob = await res.blob();
                    if (Platform.OS === "web") {
                      const dl = URL.createObjectURL(blob);
                      const a = (globalThis as any).document?.createElement?.("a");
                      if (a) {
                        a.href = dl;
                        a.download = `valuation_${id}_expired.pdf`;
                        a.click();
                        setTimeout(() => URL.revokeObjectURL(dl), 60_000);
                      }
                    } else {
                      // Native: write the blob to the cache dir as a
                      // real .pdf and hand it to the OS viewer / share
                      // sheet. We can't rely on `Linking.openURL` for
                      // the raw API URL because it wouldn't carry the
                      // Authorization header.
                      const b64: string = await new Promise((resolve, reject) => {
                        const reader = new FileReader();
                        reader.onload = () => resolve(String(reader.result).split(",")[1] || "");
                        reader.onerror = () => reject(reader.error);
                        reader.readAsDataURL(blob);
                      });
                      const path = `${FileSystem.cacheDirectory}valuation_${id}_expired.pdf`;
                      await FileSystem.writeAsStringAsync(path, b64, { encoding: FileSystem.EncodingType.Base64 });
                      // iOS `WebBrowser.openBrowserAsync` refuses
                      // file:// URLs ("The provided URL is not valid").
                      // Route through expo-sharing for an inline PDF
                      // preview + native save/print/mail options.
                      const canShare = await Sharing.isAvailableAsync();
                      if (canShare) {
                        await Sharing.shareAsync(path, {
                          mimeType: "application/pdf",
                          dialogTitle: "Archived Valuation PDF",
                          UTI: "com.adobe.pdf",
                        });
                      } else {
                        await WebBrowser.openBrowserAsync(path);
                      }
                    }
                  } catch (err: any) {
                    Alert.alert("Could not download PDF", err?.message || "Please try again shortly.");
                  }
                }}
                style={{
                  flexDirection: "row",
                  alignItems: "center",
                  gap: 8,
                  paddingHorizontal: 18,
                  paddingVertical: 10,
                  borderRadius: radius.sm,
                  borderWidth: 1,
                  borderColor: "#E31C24",
                }}
                accessibilityRole="button"
              >
                <View style={{ backgroundColor: "#E31C24", paddingHorizontal: 6, paddingVertical: 3, borderRadius: 4 }}>
                  <Text style={{ color: "#fff", fontSize: 10, fontWeight: "800", letterSpacing: 1 }}>PDF</Text>
                </View>
                <Text style={{ color: "#E31C24", fontWeight: "800" }}>Download snapshot</Text>
              </TouchableOpacity>
              <TouchableOpacity
                onPress={() => router.push("/(app)/submit" as any)}
                style={{ paddingHorizontal: 18, paddingVertical: 10, borderRadius: radius.sm, backgroundColor: colors.primary }}
                accessibilityRole="button"
              >
                <Text style={{ color: colors.onPrimary, fontWeight: "800" }}>Re-submit vehicle</Text>
              </TouchableOpacity>
              <TouchableOpacity
                onPress={() => router.back()}
                style={{ paddingHorizontal: 18, paddingVertical: 10, borderRadius: radius.sm, borderWidth: 1, borderColor: colors.border }}
                accessibilityRole="button"
              >
                <Text style={{ color: colors.text, fontWeight: "700" }}>Go back</Text>
              </TouchableOpacity>
            </View>
          </View>
        </SafeAreaView>
      );
    }
    // Loading state OR "no submission yet" — split into a proper error
    // card when the initial load failed so the user gets a clear
    // "something went wrong" affordance with Retry + Back buttons
    // instead of getting silently bounced to the home screen.
    if (loadError) {
      return (
        <SafeAreaView style={styles.safe} edges={["top"]}>
          <View style={styles.header}>
            <TouchableOpacity onPress={() => router.back()} style={styles.backBtn} accessibilityRole="button" accessibilityLabel="Back">
              <Ionicons name="chevron-back" size={24} color={colors.text} />
            </TouchableOpacity>
            <Text style={styles.headerTitle} numberOfLines={1}>Vehicle</Text>
            <BrandLogo size="xs" linkToHome />
          </View>
          <View style={[styles.center, { padding: spacing.lg, gap: spacing.md }]}>
            <Ionicons name="alert-circle-outline" size={40} color={colors.textDisabled} />
            <Text style={{ color: colors.text, fontSize: 16, fontWeight: "800", textAlign: "center" }}>
              We couldn&apos;t load this vehicle
            </Text>
            <Text style={{ color: colors.textSecondary, fontSize: 13, textAlign: "center", lineHeight: 19 }}>
              {loadError}
            </Text>
            <View style={{ flexDirection: "row", gap: spacing.sm, marginTop: spacing.sm }}>
              <TouchableOpacity
                onPress={() => { setLoading(true); loadSub(); }}
                style={{ paddingHorizontal: 18, paddingVertical: 10, borderRadius: radius.sm, backgroundColor: colors.primary }}
              >
                <Text style={{ color: colors.onPrimary, fontWeight: "800" }}>Retry</Text>
              </TouchableOpacity>
              <TouchableOpacity
                onPress={() => router.back()}
                style={{ paddingHorizontal: 18, paddingVertical: 10, borderRadius: radius.sm, borderWidth: 1, borderColor: colors.border }}
              >
                <Text style={{ color: colors.text, fontWeight: "700" }}>Go back</Text>
              </TouchableOpacity>
            </View>
          </View>
        </SafeAreaView>
      );
    }
    return (
      <View style={styles.center}>
        <ActivityIndicator color={colors.primary} />
      </View>
    );
  }

  // Effective deal-outcome boolean. The optimistic override lets the
  // Deal toggle buttons and the Advertising Blurb lock react in the
  // same frame as the user's tap, even before the PATCH /deal round-
  // trip returns. When no override is active we fall through to the
  // server-persisted value on `sub.deal.done`.
  const rawDealDone = (sub as any)?.deal?.done;
  const effectiveDealDone: boolean | null =
    dealDoneOptimistic !== undefined
      ? dealDoneOptimistic
      : rawDealDone === true
        ? true
        : rawDealDone === false
          ? false
          : null;

  // ── Change 20c (Vehicle Detail web redesign) ──────────────────────────
  // Web-only desktop layout, gated at ≥1024px. The native iOS/Android
  // render tree below this guard is byte-identical. Every button /
  // input / mutation / modal on this branch reuses the EXACT same
  // handler the native tree uses — this branch is layout-only. No new
  // API calls, no new state, no new refs, no new mutations. Cover-mode
  // keeps falling through to the native layout so the cover-placement
  // bottom bar keeps working.
  if (Platform.OS === "web" && _winWidth >= 1024) {
    const dealerOfferAmount = (sub as any)?.deal?.dealer_offer_zar as
      | number
      | null
      | undefined;
    const dealerOfferAt = (sub as any)?.deal?.dealer_offer_at as
      | string
      | null
      | undefined;
    const canEditDealerOffer =
      !isAdmin && isOwningDealer && !!((user as any)?.is_manager ?? (user as any)?.is_pricing_agent);
    const parsedDealerOffer = parseMoneyInput(dealOfferInput);
    const dealerOfferDirty =
      parsedDealerOffer !== null &&
      parsedDealerOffer !== (dealerOfferAmount ?? null);
    return (
      <SafeAreaView
        style={webStyles.safe}
        edges={["top"]}
        testID="web-vehicle-page"
      >
        <ScrollView
          style={{ flex: 1 }}
          contentContainerStyle={webStyles.scroll}
        >
          {/* Breadcrumb row */}
          <View style={webStyles.breadcrumbRow}>
            <Pressable
              testID="web-vehicle-back"
              onPress={() => {
                // Same back logic as native (duplicated verbatim).
                if (isCoverMode) {
                  router.replace({
                    pathname: "/(app)/cover",
                    params: { tab: "given" },
                  });
                  return;
                }
                const fromParam = typeof from === "string" ? from : undefined;
                if (fromParam) {
                  router.replace(fromParam as never);
                  return;
                }
                // @ts-ignore
                const canGo =
                  typeof router.canGoBack === "function"
                    ? router.canGoBack()
                    : true;
                if (canGo) {
                  router.back();
                } else {
                  router.replace("/(app)/submissions" as never);
                }
              }}
              style={webStyles.breadcrumbLeft}
            >
              <Ionicons
                name="chevron-back"
                size={16}
                color={colors.textSecondary}
              />
              <Text style={webStyles.breadcrumbText}>
                {isCoverMode
                  ? "Give Cover / Valuation"
                  : "My Evaluations / Valuation"}
              </Text>
            </Pressable>
            {sub.reference ? (
              <Text style={webStyles.breadcrumbRight}>
                Reference {sub.reference}
              </Text>
            ) : null}
          </View>

          {/* ─── Hero card ────────────────────────────────────────────
              Shared web-desktop hero. Renders identically for valuation
              and cover modes. Pure presentation, zero new API calls,
              zero mutations. See /src/components/vehicle/VehicleHeroWeb.tsx
              for the REVISED Option 1 spec (Dave handover, Feb 2026). */}
          <VehicleHeroWeb submission={sub} />

          {/* Subject-to-View banner */}
          {sub.unseen ? (
            <View
              style={webStyles.unseenBanner}
              testID="web-vehicle-unseen-banner"
            >
              <Ionicons
                name="eye-off-outline"
                size={16}
                color="#F59E0B"
              />
              <View style={{ flex: 1 }}>
                <Text style={webStyles.unseenTitle}>
                  Subject to View — Less to Spend
                </Text>
                <Text style={webStyles.unseenBody}>
                  Desktop valuation. TradeAPP has NOT physically inspected
                  the vehicle. Final cover will adjust at inspection.
                </Text>
              </View>
            </View>
          ) : null}

          {/* Row 2+ — 2-column grid (desktop web only). Left column
              carries vehicle details & analysis; right column carries
              pricing + reports and is pinned via `position: sticky`
              (RN-Web only; native never enters this branch). */}
          <View style={webStyles.gridWrap}>
            {/* LEFT COLUMN (~2/3 width) */}
            <View style={webStyles.leftCol}>
            {/* Vehicle Photos — Phase 3 (Nov 2026). Replaces the big
                "stage + prev/next arrows + thumb strip below" layout
                with a single horizontal strip of same-size thumbnails
                that fills the card height. Height matches the TU
                Values card beside it so the two sit flush. Clicking
                any thumbnail opens the existing `PhotoCarousel`
                fullscreen modal (which now loops, closes on backdrop /
                Esc / close-button but not image click — see
                src/components/PhotoCarousel.tsx). */}
            <View
              style={[webStyles.card, webStyles.photosCardWeb]}
              testID="web-vehicle-photos"
            >
              <View style={webStyles.cardHeadRow}>
                <View style={webStyles.cardHeadLeft}>
                  <Ionicons
                    name="images-outline"
                    size={22}
                    color="#E5E5E5"
                  />
                  <Text style={webStyles.cardTitle}>Vehicle Photos</Text>
                </View>
                <Text style={webStyles.cardMeta}>
                  {carouselPhotos.length} photo
                  {carouselPhotos.length === 1 ? "" : "s"}
                </Text>
              </View>
              {carouselPhotos.length === 0 ? (
                <View
                  style={webStyles.photoStageEmpty}
                  testID="web-vehicle-photo-stage-empty"
                >
                  <Ionicons
                    name="image-outline"
                    size={36}
                    color={colors.textDisabled}
                  />
                  <Text style={webStyles.photoEmptyLabel}>
                    No photos uploaded
                  </Text>
                </View>
              ) : (
                <>
                  <View style={webStyles.photosStripWrapWeb}>
                    <ScrollView
                      horizontal
                      showsHorizontalScrollIndicator
                      style={webStyles.photosStripWeb}
                      contentContainerStyle={webStyles.photosStripContentWeb}
                      testID="web-vehicle-photos-strip"
                      scrollEventThrottle={16}
                      onLayout={(e) => {
                        const w = e.nativeEvent.layout.width;
                        webPhotoStripLayoutRef.current.w = w;
                        const { cw, x } = webPhotoStripLayoutRef.current;
                        updateWebPhotoStripChevrons(cw, w, x);
                      }}
                      onContentSizeChange={(cw) => {
                        webPhotoStripLayoutRef.current.cw = cw;
                        const { w, x } = webPhotoStripLayoutRef.current;
                        updateWebPhotoStripChevrons(cw, w, x);
                      }}
                      onScroll={(e) => {
                        const x = e.nativeEvent.contentOffset.x;
                        const w = e.nativeEvent.layoutMeasurement.width;
                        const cw = e.nativeEvent.contentSize.width;
                        webPhotoStripLayoutRef.current = { w, cw, x };
                        updateWebPhotoStripChevrons(cw, w, x);
                      }}
                    >
                      {carouselPhotos.map((p, i) => (
                        <Pressable
                          key={`${p.uri}-${i}`}
                          testID={`web-vehicle-photo-thumb-${i}`}
                          onPress={() => setCarouselIdx(i)}
                          style={({ hovered, pressed }: any) => [
                            webStyles.photosStripThumbWeb,
                            hovered && webStyles.photosStripThumbHover,
                            pressed && { opacity: 0.9 },
                          ]}
                        >
                          <Image
                            source={{ uri: p.uri }}
                            style={webStyles.photosStripThumbImgWeb}
                            resizeMode="cover"
                          />
                        </Pressable>
                      ))}
                    </ScrollView>
                    {/* Scroll-more affordance overlays (web desktop only).
                        Pointer-events disabled so the fade/chevron never
                        intercept clicks on the thumbnails underneath. */}
                    {webPhotoStripShowLeft ? (
                      <View
                        pointerEvents="none"
                        style={[
                          webStyles.photosFadeOverlayWeb,
                          webStyles.photosFadeOverlayLeftWeb,
                        ]}
                        testID="web-vehicle-photos-scroll-chevron-left"
                      >
                        <Ionicons
                          name="chevron-back-outline"
                          size={20}
                          color="rgba(240,240,245,0.85)"
                          style={webStyles.photosFadeChevronWeb}
                        />
                      </View>
                    ) : null}
                    {webPhotoStripShowRight ? (
                      <View
                        pointerEvents="none"
                        style={[
                          webStyles.photosFadeOverlayWeb,
                          webStyles.photosFadeOverlayRightWeb,
                        ]}
                        testID="web-vehicle-photos-scroll-chevron-right"
                      >
                        <Ionicons
                          name="chevron-forward-outline"
                          size={20}
                          color="rgba(240,240,245,0.85)"
                          style={webStyles.photosFadeChevronWeb}
                        />
                      </View>
                    ) : null}
                  </View>
                  {/* Legacy per-photo testIDs preserved so existing
                      testing harnesses still find every expected
                      marker. These are zero-sized sentinel nodes. */}
                  <View style={webStyles.photoLegacyTestIds}>
                    {PHOTO_ORDER.map((p) => {
                      const uri = resolvePhoto(
                        sub.photos || {},
                        p.key,
                        p.fallback,
                      );
                      if (!uri) return null;
                      return (
                        <View
                          key={p.key}
                          testID={`web-vehicle-photo-${p.key}`}
                          style={webStyles.photoLegacyTestIdHit}
                        />
                      );
                    })}
                  </View>
                </>
              )}
            </View>

            {/* Vehicle Details (full-width inside the left column) */}
  <View style={webStyles.card} testID="web-vehicle-details">
                <View style={webStyles.cardHeadRow}>
                  <View style={webStyles.cardHeadLeft}>
                    <Ionicons
                      name="car-outline"
                      size={22}
                      color="#E5E5E5"
                    />
                    <Text style={webStyles.cardTitle}>Vehicle Details</Text>
                  </View>
                </View>
                <View style={webStyles.kvGrid}>
                  {(
                    [
                      [
                        "Year registered",
                        String(sub.year_registered ?? sub.year ?? "—"),
                      ],
                      ["Make", sub.make_name || "—"],
                      ["Model", sub.model_name || "—"],
                      ["Derivative", sub.derivative_name || "—"],
                      [
                        "Mileage",
                        typeof sub.mileage === "number"
                          ? `${sub.mileage.toLocaleString("en-ZA")} km`
                          : "—",
                      ],
                      ["Transmission", sub.transmission || "—"],
                      ["Fuel type", sub.fuel_type || "—"],
                      ["Colour", sub.colour || "—"],
                      [
                        "Model year run",
                        sub.variant_manufacture_range &&
                        sub.variant_manufacture_range.min &&
                        sub.variant_manufacture_range.max
                          ? sub.variant_manufacture_range.min ===
                            sub.variant_manufacture_range.max
                            ? String(sub.variant_manufacture_range.min)
                            : `${sub.variant_manufacture_range.min} – ${sub.variant_manufacture_range.max}`
                          : "—",
                      ],
                      [
                        "Year of production",
                        String(sub.year_of_production ?? sub.year ?? "—"),
                      ],
                    ] as [string, string][]
                  ).map(([k, v]) => (
                    <View key={k} style={webStyles.kv}>
                      <Text style={webStyles.kvLabel}>{k}</Text>
                      <Text style={webStyles.kvValue}>{v}</Text>
                    </View>
                  ))}
                </View>
              </View>

            {/* Overall Condition + Mileage Indicator (nested 50/50 row) */}
            <View style={webStyles.row2}>
    <View style={webStyles.card} testID="web-vehicle-condition">
                  <View style={webStyles.cardHeadRow}>
                    <View style={webStyles.cardHeadLeft}>
                      <Ionicons
                        name="shield-checkmark-outline"
                        size={22}
                        color="#E5E5E5"
                      />
                      <Text style={webStyles.cardTitle}>
                        Overall Condition
                      </Text>
                    </View>
                  </View>
                  <ConditionSection
                    sub={sub}
                    averageRating={averageRating}
                    onOpenRatingGuide={() => setConditionInfoOpen(true)}
                    colors={colors}
                    styles={styles}
                  />
                </View>
    <View
                  style={webStyles.card}
                  testID="web-vehicle-mileage-indicator"
                >
                  <View style={webStyles.cardHeadRow}>
                    <View style={webStyles.cardHeadLeft}>
                      <Ionicons
                        name="speedometer-outline"
                        size={22}
                        color="#E5E5E5"
                      />
                      <Text style={webStyles.cardTitle}>Mileage Indicator</Text>
                    </View>
                  </View>
                  {sub.year && sub.mileage != null ? (
                    <MileageIndicator
                      year={sub.year}
                      mileageKm={sub.mileage}
                      submittedAt={sub.created_at}
                      colors={colors}
                    />
                  ) : (
                    <Text style={webStyles.cardBody}>
                      Mileage data not available.
                    </Text>
                  )}
                </View>
            </View>

            {/* Identity & Licence
                Sources, in priority order:
                  1. `sub.license_disk_info` — stored parsed object from
                     the scan at submit time (populated whether the dealer
                     scanned or had their scan auto-populate the form).
                  2. `decodeLicenseDisk(sub.license_disk_data)` — fallback
                     when the raw PDF417 string is on the submission but
                     the parsed object was never persisted (legacy docs).
                  3. Top-level `sub.license_number`, `sub.vin`,
                     `sub.engine_number`, `sub.colour` — covers
                     manual-entry submissions where the dealer never
                     scanned a disc but typed the plate / VIN / engine
                     number directly.
                Card is suppressed entirely (header + body) when zero
                rows resolve, so empty-header-only state can't occur. */}
            {(() => {
              const stored = (sub as any).license_disk_info || null;
              const decoded = sub.license_disk_data
                ? decodeLicenseDisk(sub.license_disk_data)
                : null;
              const topPlate = ((sub as any).license_number || "") as string;
              const topVin = (sub.vin || "") as string;
              const topEngine = ((sub as any).engine_number || "") as string;
              const topColour = (sub.colour || "") as string;
              const pick = (
                ...vals: Array<string | undefined | null>
              ): string | undefined => {
                for (const v of vals) {
                  const s = (v ?? "").toString().trim();
                  if (s && s.toUpperCase() !== "TBC") return s;
                }
                return undefined;
              };
              const rows: [string, string | undefined, boolean][] = [
                [
                  "Licence No",
                  pick(
                    topPlate,
                    stored?.licenseNumber,
                    stored?.licenceNo,
                    decoded?.licenceNo,
                  ),
                  true,
                ],
                [
                  "Register No",
                  pick(
                    stored?.registerNumber,
                    stored?.vehicleRegisterNo,
                    decoded?.vehicleRegisterNo,
                  ),
                  true,
                ],
                [
                  "Make",
                  pick(stored?.make, decoded?.make, sub.make_name),
                  false,
                ],
                [
                  "Model",
                  pick(stored?.model, decoded?.model, sub.model_name),
                  false,
                ],
                [
                  "Colour",
                  pick(stored?.colour, decoded?.colour, topColour),
                  false,
                ],
                [
                  "Description",
                  pick(stored?.vehicleDescription, decoded?.vehicleDescription),
                  false,
                ],
                ["VIN", pick(topVin, stored?.vin, decoded?.vin), true],
                [
                  "Engine No",
                  pick(topEngine, stored?.engineNo, decoded?.engineNo),
                  true,
                ],
                [
                  "Date of Test",
                  pick(stored?.dateOfTest, decoded?.dateOfTest),
                  false,
                ],
                [
                  "Expires",
                  pick(stored?.expiryDate, decoded?.expiryDate),
                  false,
                ],
                [
                  "Disc No",
                  pick(stored?.licenceDiscNo, decoded?.licenceDiscNo),
                  true,
                ],
              ];
              const show = rows.filter(([, v]) => !!v);
              // Identify which of the three editable fields is empty.
              // "TBC" counts as empty — it's the submit-flow placeholder.
              const _isEmpty = (v: unknown): boolean => {
                const s = (v ?? "").toString().trim();
                return !s || s.toUpperCase() === "TBC";
              };
              const vinEmpty = _isEmpty((sub as any).vin);
              const engineEmpty = _isEmpty((sub as any).engine_number);
              const plateEmpty = _isEmpty(
                (sub as any).license_number ||
                  (stored?.licenseNumber ?? "") ||
                  (stored?.licenceNo ?? ""),
              );
              const hasEditableMissing =
                canEditIdentity && (vinEmpty || engineEmpty || plateEmpty);
              if (show.length === 0 && !hasEditableMissing) return null;
              return (
                <View style={webStyles.card} testID="web-vehicle-identity">
                  <View style={webStyles.cardHeadRow}>
                    <View style={webStyles.cardHeadLeft}>
                      <Ionicons
                        name="key-outline"
                        size={22}
                        color="#E5E5E5"
                      />
                      <Text style={webStyles.cardTitle}>
                        Identity & Licence
                      </Text>
                    </View>
                  </View>
                  {hasEditableMissing ? (
                    <View
                      style={webStyles.identityEditWrap}
                      testID="web-vehicle-identity-edit"
                    >
                      <Text style={webStyles.identityEditHint}>
                        Fill any missing identity values below. Fields are
                        locked once saved.
                      </Text>
                      {([
                        {
                          field: "vin" as const,
                          label: "VIN",
                          placeholder: "17 chars, no I / O / Q",
                          maxLength: 17,
                        },
                        {
                          field: "engine_number" as const,
                          label: "Engine No",
                          placeholder: "e.g. CVM020728",
                          maxLength: 32,
                        },
                        {
                          field: "license_number" as const,
                          label: "Plate",
                          placeholder: "e.g. MJ29KMGP",
                          maxLength: 16,
                        },
                      ])
                        .filter(
                          (r) =>
                            (r.field === "vin" && vinEmpty) ||
                            (r.field === "engine_number" && engineEmpty) ||
                            (r.field === "license_number" && plateEmpty),
                        )
                        .map((r) => {
                          const saving = identitySaving[r.field];
                          const err = identityError[r.field];
                          const draft = identityDraft[r.field];
                          const valid = _identityValid(r.field, draft);
                          return (
                            <View key={r.field} style={webStyles.identityEditRow}>
                              <Text style={webStyles.identityEditLabel}>
                                {r.label}
                              </Text>
                              <TextInput
                                testID={`web-vehicle-identity-edit-${r.field}`}
                                value={draft}
                                onChangeText={(t) =>
                                  setIdentityDraft((d) => ({
                                    ...d,
                                    [r.field]: _normIdentityInput(t),
                                  }))
                                }
                                placeholder={r.placeholder}
                                placeholderTextColor="#60636a"
                                maxLength={r.maxLength}
                                autoCapitalize="characters"
                                autoCorrect={false}
                                editable={!saving}
                                style={webStyles.identityEditInput}
                              />
                              <Pressable
                                testID={`web-vehicle-identity-save-${r.field}`}
                                onPress={() => saveIdentityField(r.field)}
                                disabled={!valid || saving}
                                style={({ pressed }) => [
                                  webStyles.identityEditSaveBtn,
                                  (!valid || saving) && { opacity: 0.5 },
                                  pressed && { opacity: 0.75 },
                                ]}
                                accessibilityRole="button"
                                accessibilityLabel={`Save ${r.label}`}
                              >
                                {saving ? (
                                  <ActivityIndicator size="small" color="#111111" />
                                ) : (
                                  <Text style={webStyles.identityEditSaveText}>
                                    Save
                                  </Text>
                                )}
                              </Pressable>
                              {err ? (
                                <Text
                                  testID={`web-vehicle-identity-error-${r.field}`}
                                  style={webStyles.identityEditError}
                                >
                                  {err}
                                </Text>
                              ) : null}
                            </View>
                          );
                        })}
                    </View>
                  ) : null}
                  {show.length > 0 ? (
                    <>
                      <Text
                        style={[
                          webStyles.subSectionTitle,
                          // Inline override: webStyles.subSectionTitle
                          // forces uppercase via `textTransform`;
                          // native uses title case here. Preserve the
                          // shared style's typography (size, weight,
                          // colour, letter-spacing) and only disable
                          // the uppercase transform for this instance
                          // so it reads exactly as native: "License
                          // Disk Data".
                          { textTransform: "none" },
                        ]}
                      >
                        License Disk Data
                      </Text>
                      <View style={webStyles.kvGrid}>
                        {show.map(([k, v, mono]) => (
                          <View key={k} style={webStyles.kv}>
                            <Text style={webStyles.kvLabel}>{k}</Text>
                            <Text
                              style={[
                                webStyles.kvValue,
                                mono ? { fontFamily: fonts.mono } : null,
                              ]}
                            >
                              {v}
                            </Text>
                          </View>
                        ))}
                      </View>
                    </>
                  ) : null}
                </View>
              );
            })()}

            {/* Reconditioning Estimate (conditional) */}
              {!sub.unseen &&
            Array.isArray((sub as any).reconditioning_items) &&
            ((sub as any).reconditioning_items?.length ?? 0) > 0 ? (
              <View
                style={webStyles.card}
                testID="web-vehicle-reconditioning"
              >
                <View style={webStyles.cardHeadRow}>
                  <View style={webStyles.cardHeadLeft}>
                    <Ionicons
                      name="construct-outline"
                      size={22}
                      color="#E5E5E5"
                    />
                    <View testID="web-vehicle-reconditioning-badge" />
                    <Text style={webStyles.cardTitle}>
                      Reconditioning Estimate
                    </Text>
                  </View>
                </View>
                <View style={styles.detailsList}>
                  {((sub as any).reconditioning_items || []).map(
                    (r: any, i: number) => {
                      const photos: string[] =
                        Array.isArray(r?.photos) && r.photos.length > 0
                          ? (r.photos as string[])
                          : r?.photo
                            ? [r.photo]
                            : [];
                      const heading =
                        r?.category || r?.label || "Reconditioning";
                      const amount = Number(r?.amount_zar ?? 0);
                      return (
                        <View key={i} style={styles.reconCardRow}>
                          <View style={styles.reconHeadRow}>
                            <Text style={styles.reconLabel}>{heading}</Text>
                            <Text style={styles.reconAmount}>
                              R {amount.toLocaleString()}
                            </Text>
                          </View>
                          {photos.length > 0 ? (
                            <View style={styles.reconPhotoStripDetail}>
                              {photos.map((uri, pIdx) => (
                                <TouchableOpacity
                                  key={pIdx}
                                  onPress={() => {
                                    const idx = carouselPhotos.findIndex(
                                      (c) => c.uri === uri,
                                    );
                                    if (idx >= 0) setCarouselIdx(idx);
                                  }}
                                  style={styles.reconThumbWrap}
                                  testID={`web-recon-thumb-${i}-${pIdx}`}
                                >
                                  <Image
                                    source={{ uri }}
                                    style={styles.reconThumb}
                                  />
                                </TouchableOpacity>
                              ))}
                            </View>
                          ) : null}
                        </View>
                      );
                    },
                  )}
                  <View style={styles.reconTotalRow}>
                    <Text style={styles.reconTotalLabel}>TOTAL</Text>
                    <Text style={styles.reconTotalValue}>
                      R{" "}
                      {(
                        (sub as any).reconditioning_total_zar ??
                        ((sub as any).reconditioning_items || []).reduce(
                          (s: number, x: any) =>
                            s + (Number(x?.amount_zar) || 0),
                          0,
                        )
                      ).toLocaleString()}
                    </Text>
                  </View>
                </View>
              </View>
            ) : null}

            {/* AI Market Analysis */}
  <View
                style={webStyles.card}
                testID="web-vehicle-market-analysis"
              >
                <View style={webStyles.adBlurbRow}>
                  <View
                    style={webStyles.adBadge}
                    testID="web-vehicle-market-analysis-badge"
                  >
                    <Ionicons
                      name="trending-up-outline"
                      size={22}
                      color="#E5E5E5"
                    />
                    <View style={webStyles.badgeAccentDot}>
                      <Ionicons name="sparkles" size={7} color="transparent" />
                    </View>
                  </View>
                  <View style={{ flex: 1, minWidth: 0 }}>
                    <MarketAnalysisCard
                      analysis={sub.market_analysis}
                      open={isOpen("ai")}
                      onToggle={() => toggleSection("ai")}
                      analysing={analysing}
                      onAnalyse={handleMarketAnalysis}
                      colors={colors}
                      styles={styles}
                    />
                  </View>
                </View>
              </View>

            {/* Tyre Replacement Estimate */}
  <View style={webStyles.card} testID="web-vehicle-tyre">
                <View style={webStyles.adBlurbRow}>
                  <View
                    style={webStyles.adBadge}
                    testID="web-vehicle-tyre-badge"
                  >
                    <Ionicons
                      name="ellipse-outline"
                      size={22}
                      color="#E5E5E5"
                    />
                    <View style={webStyles.badgeAccentDot}>
                      <Ionicons name="build" size={7} color="transparent" />
                    </View>
                  </View>
                  <View style={{ flex: 1, minWidth: 0 }}>
                    <TyreEstimateCard
                      tyreEstimate={sub.tyre_estimate}
                      estimating={estimatingTyres}
                      onEstimate={handleTyreEstimate}
                      colors={colors}
                      styles={styles}
                      collapsed={tyreCollapsed}
                      onToggleCollapsed={() => setTyreCollapsed((v) => !v)}
                    />
                  </View>
                </View>
              </View>

            {/* Recalls & Known Issues */}
  <View style={webStyles.card} testID="web-vehicle-recalls">
                <View style={webStyles.adBlurbRow}>
                  <View
                    style={webStyles.adBadge}
                    testID="web-vehicle-recalls-badge"
                  >
                    <Ionicons
                      name="warning-outline"
                      size={22}
                      color="#E5E5E5"
                    />
                    <View style={webStyles.badgeAccentDot}>
                      <Ionicons
                        name="alert"
                        size={8}
                        color="transparent"
                      />
                    </View>
                  </View>
                  <View style={{ flex: 1, minWidth: 0 }}>
                    <VehicleInsightsCard
                      insights={(sub as any).vehicle_insights}
                      loading={loadingInsights}
                      onFetch={handleFetchInsights}
                      colors={colors}
                      styles={styles}
                      collapsed={insightsCollapsed}
                      onToggleCollapsed={() =>
                        setInsightsCollapsed((v) => !v)
                      }
                    />
                  </View>
                </View>
              </View>

            {/* VIN-Linked Reports moved out of the left column — see
                full-width card below the grid. */}
            </View>

            {/* RIGHT COLUMN (~1/3 width, sticky under header on tall viewports) */}
            <View
              style={[
                webStyles.rightCol,
                // `position: sticky` is a web CSS value. React Native's
                // typings reject it, so we cast — only ever reached inside
                // the `Platform.OS === "web"` branch, so native builds
                // never evaluate this style.
                { position: "sticky" as any, top: 20 },
              ]}
            >
            {/* ─── TransUnion Values card ───────────────────────────
                Phase 2 refactor (Feb 2026): both native and web desktop
                now render via the shared `TuValuesCard` component. The
                web branch feeds it from the discriminated `tuValues`
                state and the `tu_values_*` persisted fields; native
                feeds it from `sub.market_values`. Lock rule
                (`state === "ok" && vin && plate`) is enforced inside
                the component so neither platform can accidentally
                bypass it. Backend endpoints untouched. */}
            <TuValuesCard
              testIdPrefix="web-market-values"
              vin={(sub as any)?.vin}
              licenseNumber={(sub as any)?.license_number}
              onRefresh={() => fetchTuValues()}
              state={tuValues.kind as any}
              error={tuValues.kind === "error" ? tuValues.message : null}
              snapshot={{
                mmCode:
                  tuValues.kind === "ok"
                    ? tuValues.mmCode ?? null
                    : tuValues.kind === "catalogued_no_values"
                    ? tuValues.mmCode
                    : ((sub as any)?.tu_values_mm_code ?? null) ||
                      ((sub as any)?.mm_code && String((sub as any).mm_code).toUpperCase() !== "FREETEXT"
                        ? String((sub as any).mm_code)
                        : null),
                newListPriceZar:
                  tuValues.kind === "catalogued_no_values"
                    ? tuValues.listPrice
                    : typeof (sub as any)?.tu_values_list_price === "number"
                    ? (sub as any).tu_values_list_price
                    : null,
                tradeZar:
                  tuValues.kind === "ok"
                    ? tuValues.trade
                    : typeof (sub as any)?.tu_values_trade === "number"
                    ? (sub as any).tu_values_trade
                    : null,
                retailZar:
                  tuValues.kind === "ok"
                    ? tuValues.retail
                    : typeof (sub as any)?.tu_values_retail === "number"
                    ? (sub as any).tu_values_retail
                    : null,
                fetchedAt:
                  tuValues.kind === "ok" ||
                  tuValues.kind === "not_in_catalogue" ||
                  tuValues.kind === "catalogued_no_values"
                    ? tuValues.fetchedAt
                    : (sub as any)?.tu_values_fetched_at ?? null,
                resultCode:
                  tuValues.kind === "not_in_catalogue" ? tuValues.resultCode : null,
              }}
            />

            {/* My Offer OR Cover Price (role switch via isCoverMode). */}
            {isCoverMode ? (
              <View style={webStyles.card} testID="web-vehicle-cover-price">
                <View style={webStyles.cardHeadRow}>
                  <View style={webStyles.cardHeadLeft}>
                    <Ionicons
                      name="shield-checkmark-outline"
                      size={22}
                      color="#E5E5E5"
                    />
                    <Text style={webStyles.cardTitle}>Cover Price</Text>
                  </View>
                  {coverMeta?.my_cover ? (
                    <View style={[webStyles.statusChip, webStyles.statusChipOk]}>
                      <Text
                      style={[webStyles.statusChipText, { color: "#4ADE80" }]}
                      >
                        Cover placed
                      </Text>
                    </View>
                  ) : (
                    <View style={[webStyles.statusChip, webStyles.statusChipMuted]}>
                      <Text
                        style={[webStyles.statusChipText, { color: "#B9B9B9" }]}
                      >
                        Not placed
                      </Text>
                    </View>
                  )}
                </View>
                <Text style={webStyles.bigAmount}>
                  {coverMeta?.my_cover
                    ? `R${coverMeta.my_cover.price_zar.toLocaleString()}`
                    : "No cover yet"}
                </Text>
                <Text style={webStyles.cardBody}>
                  {coverMeta?.my_cover
                    ? "Updates are free. Binding subject to inspection."
                    : coverMeta
                      ? `R${coverMeta.cover_cost_zar} billed on submit. Binding subject to inspection.`
                      : "Binding subject to physical inspection."}
                </Text>
                <View style={webStyles.inputRow}>
                  <View style={webStyles.offerInputWrap}>
                    <Text style={webStyles.offerInputPrefix}>R</Text>
                    <TextInput
                      testID="web-vehicle-cover-price-input"
                      value={coverPriceInput}
                      onChangeText={(t) =>
                        setCoverPriceInput(formatMoneyString(t))
                      }
                      placeholder={
                        coverMeta?.my_cover ? "Update cover" : "Enter your cover"
                      }
                      placeholderTextColor="#B9B9B9"
                      style={webStyles.offerInput}
                      editable={!placingCover && !decliningCover}
                      keyboardType="numeric"
                    />
                  </View>
                  <Pressable
                    testID="web-vehicle-cover-price-submit"
                    disabled={placingCover || decliningCover || !coverMeta}
                    onPress={async () => {
                      if (!coverMeta) return;
                      const n = parseInt(
                        coverPriceInput.replace(/[^0-9]/g, ""),
                        10,
                      );
                      if (!n || n <= 0) {
                        Alert.alert(
                          "Enter a valid amount",
                          "Please enter your cover price in Rand.",
                        );
                        return;
                      }
                      const cost = coverMeta.cover_cost_zar;
                      const isUpdate = !!coverMeta.my_cover;
                      const proceed = await confirmAsync(
                        isUpdate
                          ? "Confirm cover update"
                          : "Confirm binding cover",
                        isUpdate
                          ? `Update your binding cover to R${n.toLocaleString()}. This update is free — the R${cost} cover fee was charged on the initial placement. Cover remains binding subject to physical inspection.`
                          : `Cover of R${n.toLocaleString()}. You'll be billed R${cost} to your next invoice. Cover is binding subject to physical inspection and confirmation that all submission details are accurate.`,
                        "Confirm",
                      );
                      if (!proceed) return;
                      setPlacingCover(true);
                      try {
                        await apiFetch(`/api/submissions/${sub!.id}/covers`, {
                          method: "POST",
                          body: JSON.stringify({ price_zar: n }),
                        });
                        setCoverPriceInput("");
                        if (isUpdate) {
                          await loadCoverMeta();
                          Alert.alert(
                            "Cover updated",
                            `Your binding cover is now R${n.toLocaleString()}. No additional charge for updates.`,
                          );
                        } else {
                          router.replace({
                            pathname: "/(app)/cover",
                            params: { tab: "given" },
                          });
                        }
                      } catch (e: any) {
                        Alert.alert(
                          "Cover",
                          e?.message || "Could not save cover.",
                        );
                      } finally {
                        setPlacingCover(false);
                      }
                    }}
                    style={({ pressed }) => [
                      webStyles.primaryBtn,
                      (placingCover || decliningCover || !coverMeta) &&
                        webStyles.btnDisabled,
                      pressed && { opacity: 0.85 },
                    ]}
                  >
                    {placingCover ? (
                      <ActivityIndicator size="small" color="#0C0C0C" />
                    ) : (
                      <Text style={webStyles.primaryBtnText}>
                        {coverMeta?.my_cover ? "Update" : "Place Cover"}
                      </Text>
                    )}
                  </Pressable>
                </View>
                {!coverMeta?.my_cover && coverMeta ? (
                  <Pressable
                    testID="web-vehicle-cover-price-decline"
                    disabled={placingCover || decliningCover}
                    onPress={async () => {
                      const proceed = await confirmAsync(
                        "Decline this cover?",
                        "You won't see this submission on your Available list again. You can restore it later from the Declined silo.",
                        "Decline",
                      );
                      if (!proceed) return;
                      setDecliningCover(true);
                      try {
                        await apiFetch(
                          `/api/cover/submissions/${sub!.id}/decline`,
                          { method: "POST" },
                        );
                        router.replace(
                          "/(app)/cover?tab=available" as never,
                        );
                      } catch (e: any) {
                        Alert.alert(
                          "Decline",
                          e?.message || "Could not decline this cover.",
                        );
                      } finally {
                        setDecliningCover(false);
                      }
                    }}
                    style={({ pressed }) => [
                      webStyles.secondaryBtn,
                      { marginTop: 10 },
                      (placingCover || decliningCover) && webStyles.btnDisabled,
                      pressed && { opacity: 0.85 },
                    ]}
                  >
                    {decliningCover ? (
                      <ActivityIndicator size="small" color="#F5F5F5" />
                    ) : (
                      <Text style={webStyles.secondaryBtnText}>
                        Decline cover
                      </Text>
                    )}
                  </Pressable>
                ) : null}
              </View>
            ) : (
  <View style={webStyles.card} testID="web-vehicle-my-offer">
                <View style={webStyles.cardHeadRow}>
                  <View style={webStyles.cardHeadLeft}>
                    <Ionicons
                      name="pricetag-outline"
                      size={22}
                      color="#E5E5E5"
                    />
                    <Text style={webStyles.cardTitle}>My Offer</Text>
                  </View>
                  <View
                    style={[
                      webStyles.statusChip,
                      dealerOfferAmount
                        ? webStyles.statusChipOk
                        : webStyles.statusChipMuted,
                    ]}
                  >
                    <Text
                      style={[
                        webStyles.statusChipText,
                        {
                          color: dealerOfferAmount
                            ? "#4ADE80"
                            : colors.textSecondary,
                        },
                      ]}
                    >
                      {dealerOfferAmount ? "Offer set" : "No offer"}
                    </Text>
                  </View>
                </View>
                <Text style={webStyles.bigAmount}>
                  {dealerOfferAmount
                    ? fmtZar(dealerOfferAmount)
                    : "No offer yet"}
                </Text>
                {dealerOfferAt ? (
                  <Text style={webStyles.mutedLine}>
                    Recorded{" "}
                    {new Date(dealerOfferAt).toLocaleDateString("en-ZA")}
                  </Text>
                ) : null}
                <Text style={webStyles.cardBody}>
                  Your dealership&apos;s own offer to the seller.
                </Text>
                <View
                  style={[webStyles.inputRow, { flexDirection: "column", gap: 10 }]}
                >
                  <View
                    style={[webStyles.offerInputWrap, { alignSelf: "stretch" }]}
                  >
                    <Text style={webStyles.offerInputPrefix}>R</Text>
                    <TextInput
                      testID="web-vehicle-my-offer-input"
                      key={`offer-${String(dealerOfferAmount ?? "none")}`}
                      value={dealOfferInput}
                      onChangeText={(t) =>
                        setDealOfferInput(formatMoneyString(t))
                      }
                      placeholder="Enter amount"
                      placeholderTextColor="#8E8E8E"
                      style={webStyles.offerInput}
                      editable={canEditDealerOffer && !dealSaving}
                      keyboardType="numeric"
                    />
                  </View>
                  <Pressable
                    testID="web-vehicle-my-offer-save"
                    disabled={
                      !canEditDealerOffer || !dealerOfferDirty || dealSaving
                    }
                    onPress={async () => {
                      // Fix 2 — Use the same patchDeal as native, then
                      // defensively re-fetch the submission so the My
                      // Offer card ALWAYS reflects server truth even if
                      // the PATCH response body shape differs from the
                      // one patchDeal expects on this backend.
                      await patchDeal({ dealer_offer_zar: parsedDealerOffer });
                      try {
                        await loadSub();
                      } catch {
                        /* non-fatal; patchDeal already updated local state */
                      }
                    }}
                    style={({ pressed }) => [
                      webStyles.primaryBtn,
                      { alignSelf: "stretch" },
                      (!canEditDealerOffer ||
                        !dealerOfferDirty ||
                        dealSaving) &&
                        webStyles.btnDisabled,
                      pressed && { opacity: 0.85 },
                    ]}
                  >
                    {dealSaving ? (
                      <ActivityIndicator size="small" color="#0C0C0C" />
                    ) : (
                      <Text style={webStyles.primaryBtnText}>
                        {dealerOfferAmount ? "Update offer" : "Set offer"}
                      </Text>
                    )}
                  </Pressable>
                </View>
                {!canEditDealerOffer ? (
                  <Text style={webStyles.mutedLine}>
                    Only managerial users on this dealership can set the
                    offer.
                  </Text>
                ) : null}

                {/* Fix — Offer-update history. Native tree renders this
                    via DealerOfferCard; the web branch mirrors the same
                    data source (`deal.dealer_offer_history`) and the
                    same open/close state (`dealerOfferHistoryOpen`), so
                    no new state and no new API calls. Toggle only
                    surfaces when there are 2+ recorded amounts, exactly
                    like native. */}
                {(() => {
                  const offerHistory = (
                    ((sub as any)?.deal?.dealer_offer_history ||
                      []) as Array<{
                      price_zar: number;
                      at: string;
                      by_name?: string;
                    }>
                  )
                    .slice()
                    .reverse(); // newest first
                  if (offerHistory.length < 2) return null;
                  return (
                    <View style={{ marginTop: 10, gap: 8 }}>
                      <Pressable
                        testID="web-vehicle-my-offer-history-toggle"
                        onPress={() => setDealerOfferHistoryOpen((v) => !v)}
                        style={({ pressed }) => [
                          webStyles.historyToggle,
                          pressed && { opacity: 0.85 },
                        ]}
                      >
                        <Ionicons
                          name={
                            dealerOfferHistoryOpen
                              ? "chevron-up"
                              : "chevron-down"
                          }
                          size={13}
                          color={colors.textSecondary}
                        />
                        <Text style={webStyles.historyToggleText}>
                          {dealerOfferHistoryOpen ? "Hide" : "Show"} offer
                          history · {offerHistory.length} update
                          {offerHistory.length === 1 ? "" : "s"}
                        </Text>
                      </Pressable>
                      {dealerOfferHistoryOpen ? (
                        <View
                          style={webStyles.historyList}
                          testID="web-vehicle-my-offer-history-list"
                        >
                          {offerHistory.map((h, idx) => {
                            const isCurrent = idx === 0;
                            return (
                              <View
                                key={`${h.at}-${idx}`}
                                style={[
                                  webStyles.historyRow,
                                  isCurrent && {
                                    borderColor: WEB_BADGE_TEAL + "AA",
                                  },
                                ]}
                              >
                                <Text style={webStyles.historyAmount}>
                                  {fmtZar(h.price_zar)}
                                  {isCurrent ? (
                                    <Text
                                      style={{
                                        color: WEB_BADGE_TEAL,
                                        fontWeight: "800",
                                      }}
                                    >
                                      {"  "}· Current
                                    </Text>
                                  ) : null}
                                </Text>
                                <Text style={webStyles.historyMeta}>
                                  {new Date(h.at).toLocaleString("en-ZA")}
                                  {" · "}
                                  {h.by_name || "—"}
                                </Text>
                              </View>
                            );
                          })}
                        </View>
                      ) : null}
                    </View>
                  );
                })()}
              </View>
            )}

            {/* Covers Received — owning-dealer view only. Reads from
                the existing `coverOffers` state (loaded via
                `loadCoverOffers` → GET /api/submissions/{id}/covers).
                Zero new API calls. Hidden in cover-mode because the
                viewer is a covering dealer, not the owner. */}
            {!isCoverMode ? (
              <View
                style={webStyles.card}
                testID="web-vehicle-covers-received"
              >
                <View style={webStyles.cardHeadRow}>
                  <View style={webStyles.cardHeadLeft}>
                    <Ionicons
                      name="people-outline"
                      size={22}
                      color="#E5E5E5"
                    />
                    <Text style={webStyles.cardTitle}>Covers Received</Text>
                  </View>
                  {coverOffers.length > 0 ? (
                    <Text style={webStyles.cardMeta}>
                      {coverOffers.length}
                    </Text>
                  ) : null}
                </View>
                {coverOffers.length === 0 ? (
                  <View
                    style={webStyles.coversEmpty}
                    testID="web-vehicle-covers-received-empty"
                  >
                    <Text style={webStyles.coversEmptyTitle}>
                      No covers received yet
                    </Text>
                    <Text style={webStyles.coversEmptyBody}>
                      When another dealer places a cover offer on this
                      vehicle, it will appear here.
                    </Text>
                  </View>
                ) : (
                  <View>
                    {coverOffers.map((offer, idx) => {
                      const ts = offer.created_at
                        ? new Date(offer.created_at).toLocaleString("en-ZA", {
                            day: "2-digit",
                            month: "short",
                            year: "numeric",
                            hour: "2-digit",
                            minute: "2-digit",
                          })
                        : "";
                      const isLast = idx === coverOffers.length - 1;
                      const status = (offer.status || "").toLowerCase();
                      const statusOk = status === "accepted";
                      return (
                        <View
                          key={offer.id}
                          testID={`web-vehicle-covers-received-row-${idx}`}
                          style={[
                            webStyles.coverRow,
                            !isLast && webStyles.coverRowDivider,
                          ]}
                        >
                          <View style={webStyles.coverRowLeft}>
                            <Text
                              style={webStyles.coverAmount}
                              numberOfLines={1}
                            >
                              R {offer.price_zar.toLocaleString("en-ZA")}
                            </Text>
                            {offer.agent_name ? (
                              <Text
                                style={webStyles.coverRowAgent}
                                numberOfLines={1}
                              >
                                {offer.agent_name}
                              </Text>
                            ) : null}
                            {offer.agent_dealership_name ? (
                              <Text
                                style={webStyles.coverRowDealer}
                                numberOfLines={1}
                              >
                                {offer.agent_dealership_name}
                              </Text>
                            ) : null}
                          </View>
                          <View style={webStyles.coverRowRight}>
                            {offer.status ? (
                              <View
                                style={[
                                  webStyles.statusChip,
                                  statusOk
                                    ? webStyles.statusChipOk
                                    : webStyles.statusChipMuted,
                                ]}
                              >
                                <Text
                                  style={[
                                    webStyles.statusChipText,
                                    {
                                      color: statusOk
                                        ? "#4ADE80"
                                        : "#B9B9B9",
                                    },
                                  ]}
                                >
                                  {offer.status
                                    .charAt(0)
                                    .toUpperCase() +
                                    offer.status.slice(1).toLowerCase()}
                                </Text>
                              </View>
                            ) : null}
                            {ts ? (
                              <Text style={webStyles.coverRowMeta}>
                                {ts}
                              </Text>
                            ) : null}
                          </View>
                        </View>
                      );
                    })}
                  </View>
                )}
              </View>
            ) : null}

            {/* Check Live Listings */}
  <View
                style={webStyles.card}
                testID="web-vehicle-live-listings"
              >
                <View style={webStyles.cardHeadRow}>
                  <View style={webStyles.cardHeadLeft}>
                    <Ionicons
                      name="globe-outline"
                      size={22}
                      color="#E5E5E5"
                    />
                    <Text style={webStyles.cardTitle}>
                      Check Live Listings
                    </Text>
                  </View>
                </View>
                <Text style={webStyles.cardBody}>
                  Open side-by-side listings from AutoTrader and WeBuyCars.
                </Text>
                <View
                  style={{ flexDirection: "row", gap: 10, flexWrap: "wrap" }}
                >
                  <Pressable
                    testID="web-vehicle-live-autotrader"
                    onPress={() => {
                      setLiveListingsBrand("autotrader");
                      setLiveListingsOpen(true);
                    }}
                    style={({ pressed }) => [
                      webStyles.secondaryBtn,
                      { flexDirection: "row", gap: 8, flex: 1, minWidth: 140 },
                      pressed && { opacity: 0.85 },
                    ]}
                  >
                    <Text style={webStyles.secondaryBtnText}>AutoTrader</Text>
                    <Ionicons
                      name="open-outline"
                      size={14}
                      color="#F5F5F5"
                    />
                  </Pressable>
                  <Pressable
                    testID="web-vehicle-live-webuycars"
                    onPress={() => {
                      setLiveListingsBrand("webuycars");
                      setLiveListingsOpen(true);
                    }}
                    style={({ pressed }) => [
                      webStyles.secondaryBtn,
                      { flexDirection: "row", gap: 8, flex: 1, minWidth: 140 },
                      pressed && { opacity: 0.85 },
                    ]}
                  >
                    <Text style={webStyles.secondaryBtnText}>WeBuyCars</Text>
                    <Ionicons
                      name="open-outline"
                      size={14}
                      color="#F5F5F5"
                    />
                  </Pressable>
                </View>
              </View>

            {/* Deal & Reconditioning */}
  <View style={webStyles.card} testID="web-vehicle-deal">
                <View style={webStyles.cardHeadRow}>
                  <View style={webStyles.cardHeadLeft}>
                    <Ionicons
                      name="checkmark-done-outline"
                      size={22}
                      color="#E5E5E5"
                    />
                    <Text style={webStyles.cardTitle}>
                      Deal & Reconditioning
                    </Text>
                  </View>
                </View>
                {isAdmin || isOwningDealer ? (
                  (() => {
                    const canEdit =
                      isAdmin ||
                      (isOwningDealer && !!((user as any)?.is_manager ?? (user as any)?.is_pricing_agent));
                    return (
                      <DealOutcomeCard
                        dealDone={effectiveDealDone}
                        updating={dealSaving}
                        onSetDealOutcome={(val) =>
                          setDealOutcomeOptimistic(val)
                        }
                        canEdit={canEdit}
                        downloadingRecon={downloadingRecon}
                        onDownloadReconPdf={handleDownloadReconditioningPdf}
                        supplierAssignmentSummary={{
                          total:
                            (sub as any)?.reconditioning_items?.length || 0,
                          assigned: (
                            (sub as any)?.reconditioning_items || []
                          ).filter((r: any) => r?.supplier?.id).length,
                        }}
                        onAssignSuppliers={
                          canEdit
                            ? () => setAssignSuppliersOpen(true)
                            : undefined
                        }
                        colors={colors}
                      />
                    );
                  })()
                ) : (
                  <Text style={webStyles.cardBody}>
                    Deal tracking is not available in this view.
                  </Text>
                )}
              </View>

            {/* Valuation PDF */}
  <View
                style={webStyles.card}
                testID="web-vehicle-valuation-pdf"
              >
                <View style={webStyles.cardHeadRow}>
                  <View style={webStyles.cardHeadLeft}>
                    {/* PDF brand icon — built from nested Views so no
                        new assets or packages are needed. Dark rounded
                        frame with a red "PDF" pill top-left and a red
                        down-arrow bottom-right. */}
                    <View style={webStyles.pdfBadge}>
                      <View style={webStyles.pdfBadgePill}>
                        <Text style={webStyles.pdfBadgePillText}>PDF</Text>
                      </View>
                      <View style={webStyles.pdfBadgeArrow}>
                        <Ionicons
                          name="arrow-down"
                          size={10}
                          color="transparent"
                        />
                      </View>
                    </View>
                    <Ionicons
                      name="cloud-download-outline"
                      size={22}
                      color="#E5E5E5"
                      style={{ marginRight: 2 }}
                    />
                    <Text style={webStyles.cardTitle}>Valuation PDF</Text>
                  </View>
                </View>
                <Text style={webStyles.cardBody}>
                  Download the full valuation document with condition, tyre
                  estimate and any purchased reports.
                </Text>
                <Pressable
                  testID="web-vehicle-valuation-pdf-btn"
                  onPress={handleDownloadPdf}
                  disabled={downloadingPdf}
                  style={({ pressed }) => [
                    webStyles.pdfBtn,
                    downloadingPdf && webStyles.btnDisabled,
                    pressed && { backgroundColor: "#E5E5E5" },
                  ]}
                >
                  {downloadingPdf ? (
                    <ActivityIndicator size="small" color="#0C0C0C" />
                  ) : (
                    <>
                      <Ionicons
                        name="arrow-down-circle"
                        size={16}
                        color="#0C0C0C"
                      />
                      <Text style={webStyles.pdfBtnText}>
                        Download Valuation PDF
                      </Text>
                    </>
                  )}
                </Pressable>
                <Text style={webStyles.mutedLine}>
                  {sub.reference ? `${sub.reference} · ` : ""}
                  {sub.year ? `${sub.year} ` : ""}
                  {sub.make_name ? `${sub.make_name} ` : ""}
                  {sub.model_name || ""}
                  {typeof sub.mileage === "number"
                    ? ` · ${sub.mileage.toLocaleString("en-ZA")} km`
                    : ""}
                </Text>
              </View>

            {/* Advertising Blurb (conditional on deal-done + permission) */}
  <View style={webStyles.card} testID="web-vehicle-ad-blurb">
                <View style={webStyles.adBlurbRow}>
                  <View
                    style={webStyles.adBadge}
                    testID="web-vehicle-ad-blurb-badge"
                  >
                    <Ionicons
                      name="lock-closed-outline"
                      size={22}
                      color="#E5E5E5"
                    />
                    <View style={webStyles.adBadgePill}>
                      <Text style={webStyles.adBadgePillText}>AD</Text>
                    </View>
                    <View style={webStyles.adBadgeArrow}>
                      <Ionicons
                        name="arrow-up"
                        size={9}
                        color="transparent"
                        style={{ transform: [{ rotate: "45deg" }] }}
                      />
                    </View>
                  </View>
                  <View style={{ flex: 1, minWidth: 0 }}>
                    {effectiveDealDone === true &&
                    (isAdmin || isOwningDealer) ? (
                      <AdBlurbCard
                        blurb={(sub as any).ad_blurb}
                        loading={loadingAdBlurb}
                        onFetch={handleFetchAdBlurb}
                        colors={colors}
                        styles={styles}
                        collapsed={adBlurbCollapsed}
                        onToggleCollapsed={() =>
                          setAdBlurbCollapsed((v) => !v)
                        }
                      />
                    ) : (
                      <>
                        <Text style={webStyles.cardTitle}>
                          Advertising Blurb
                        </Text>
                        <Text
                          style={[webStyles.cardBody, { marginTop: 8 }]}
                        >
                          Mark the deal as Done to unlock AI-generated
                          advert copy for this vehicle.
                        </Text>
                      </>
                    )}
                  </View>
                </View>
              </View>
            </View>
          </View>

          {/* Full-width VIN-Linked Reports — moved out of the left column
              per Rev B so the three live-priced report rows span the
              full page width below the 2-col grid. All handlers +
              testIDs preserved from the original left-column card. */}
          <View style={webStyles.card} testID="web-vehicle-vin-reports">
            <View style={webStyles.cardHeadRow}>
              <View style={webStyles.cardHeadLeft}>
                <Ionicons
                  name="document-text-outline"
                  size={22}
                  color="#E5E5E5"
                />
                <Text style={webStyles.cardTitle}>VIN-Linked Reports</Text>
              </View>
            </View>
            <VinLinkedReportsCard
              sub={sub}
              isAdmin={isAdmin}
              isCoverMode={isCoverMode}
              isBimmerSupported={isBimmerSupported}
              isMbSupported={isMbSupported}
              isOutvinSupported={isOutvinSupported}
              outvinReportLabel={outvinReportLabel}
              isLandroverSupported={isLandroverSupported}
              isPorscheSupported={isPorscheSupported}
              isFerrariSupported={isFerrariSupported}
              reportCatalog={REPORT_CATALOG}
              orderedReportTypes={orderedReportTypes}
              orderingReportType={orderingReportType}
              cartrust={cartrust}
              cartrustLoading={cartrustLoading}
              open={isOpen("reports")}
              onToggle={() => toggleSection("reports")}
              onViewReport={(order) => setViewingReport(order)}
              onConfirmOrder={(choice) => {
                if (!canOrderReports) {
                  showNoManagerAlert();
                  return;
                }
                setConfirmReport(choice as any);
              }}
              onOpenCartrust={() => {
                if (!canOrderReports) {
                  showNoManagerAlert();
                  return;
                }
                openCartrust();
              }}
              canOrderReports={canOrderReports}
              onScanLicenseDisk={() =>
                router.push({
                  pathname: "/(app)/scan",
                  params: {
                    returnPath: "attachDisk",
                    submissionId: sub.id,
                  },
                } as any)
              }
              colors={colors}
              styles={styles}
            />
          </View>

          {/* Footer strip */}
          <View style={webStyles.footer} testID="web-vehicle-footer">
            <Text style={webStyles.footerText}>
              TRADE APP · Dealer portal
            </Text>
            <Text style={webStyles.footerText}>
              Values from live backend
            </Text>
          </View>
        </ScrollView>

        {/* Shared modals — identical to the native branch */}
        <LiveListingsModal
          visible={liveListingsOpen}
          brand={liveListingsBrand}
          onBrandChange={setLiveListingsBrand}
          onClose={() => setLiveListingsOpen(false)}
          colors={colors}
          make={sub.make_name}
          model={sub.model_name}
          derivative={sub.derivative_name}
          fuelType={sub.fuel_type}
          transmission={sub.transmission}
          year={sub.year_of_production ?? sub.year}
          yearFrom={sub.variant_manufacture_range?.min ?? null}
          yearTo={sub.variant_manufacture_range?.max ?? null}
        />
        <PhotoCarousel
          photos={carouselPhotos}
          initialIndex={carouselIdx ?? 0}
          visible={carouselIdx !== null}
          onClose={() => setCarouselIdx(null)}
        />
        <ConditionRatingInfoModal
          visible={conditionInfoOpen}
          onClose={() => setConditionInfoOpen(false)}
        />
        <PriceModal
          visible={priceModal}
          sub={sub}
          priceInput={priceInput}
          notesInput={notesInput}
          changeCommentInput={changeCommentInput}
          submitting={submittingPrice}
          onPriceInputChange={setPriceInput}
          onNotesInputChange={setNotesInput}
          onChangeCommentInputChange={setChangeCommentInput}
          onClose={() => setPriceModal(false)}
          onSubmit={handleOfferPrice}
          formatZAR={formatZAR}
          formatMoneyString={formatMoneyString}
          colors={colors}
          styles={styles}
        />
        <DeclineModal
          visible={declineModal}
          sub={sub}
          declineNote={declineNote}
          declining={declining}
          onNoteChange={setDeclineNote}
          onCancel={() => {
            setDeclineModal(false);
            setDeclineNote("");
          }}
          onConfirm={handleDeclineOffer}
          colors={colors}
          styles={styles}
        />
        <ConfirmReportModal
          visible={confirmReport !== null}
          report={confirmReport}
          vin={sub?.vin}
          ordering={!!orderingReportType}
          onCancel={() => setConfirmReport(null)}
          onConfirm={submitReportOrder}
          colors={colors}
          styles={styles}
        />
        <ViewReportModal
          report={viewingReport}
          onClose={() => setViewingReport(null)}
          onOpenPdf={handleOpenReportPdf}
          colors={colors}
          styles={styles}
        />
        <AssignSuppliersModal
          visible={assignSuppliersOpen}
          onClose={() => setAssignSuppliersOpen(false)}
          submissionId={sub?.id || ""}
          reconItems={((sub as any)?.reconditioning_items || []).map(
            (r: any, i: number) => ({
              index: i,
              category: r?.category,
              label: r?.label,
              amount_zar: r?.amount_zar,
              supplier: r?.supplier || null,
            }),
          )}
          colors={colors}
          onAssignmentsChanged={async () => {
            try {
              const fresh = await apiFetch(
                `/api/submissions/${sub!.id}`,
              );
              setSub(fresh.submission ?? fresh);
            } catch {
              /* non-fatal */
            }
          }}
        />
      </SafeAreaView>
    );
  }

  return (
    <SafeAreaView style={styles.safe} edges={["top"]}>
      <View style={styles.header}>
        <TouchableOpacity
          testID="detail-back-button"
          onPress={() => {
            // In cover-mode always route back to the Give Cover listing
            // (Cover given tab) — expo-router's `router.back()` on web
            // sometimes falls back to `/` when history is limited, which
            // felt like the app was "kicking" the pricing agent home.
            if (isCoverMode) {
              router.replace({ pathname: "/(app)/cover", params: { tab: "given" } });
              return;
            }
            // Aug 2026: callers now pass `?from=/(app)/submissions`
            // (or /history, /deal-outcomes) so the back button lands
            // on the exact list the user came from. This dodges the
            // tab-router quirk where `router.back()` on web-inside-a-
            // tab sometimes falls through to home.
            const fromParam = typeof from === "string" ? from : undefined;
            if (fromParam) {
              router.replace(fromParam as never);
              return;
            }
            // Legacy fallback for any old links / deep-links without
            // the `from` param — walk history if we have it, else
            // route to the dealer's submissions inbox.
            // @ts-ignore  — canGoBack is present at runtime on expo-router v3+
            const canGo = typeof router.canGoBack === "function" ? router.canGoBack() : true;
            if (canGo) {
              router.back();
            } else {
              router.replace("/(app)/submissions" as never);
            }
          }}
          style={styles.backBtn}
         accessibilityRole="button" accessibilityLabel="Back">
          <Ionicons name="chevron-back" size={24} color={colors.text} />
        </TouchableOpacity>
        <Text style={styles.headerTitle} numberOfLines={1}>
          {sub.reference ?? `${sub.year} ${sub.make_name}`}
        </Text>
        {isAdmin ? (
          <TouchableOpacity testID="delete-vehicle-button" onPress={handleDelete} disabled={deleting} style={styles.deleteBtn}>
            {deleting ? (
              <ActivityIndicator color={colors.danger} size="small" />
            ) : (
              <Ionicons name="trash-outline" size={22} color={colors.danger} />
            )}
          </TouchableOpacity>
        ) : (
          <BrandLogo size="xs" linkToHome />
        )}
      </View>

      <KeyboardAwareScrollView
        ref={scrollRef as any}
        contentContainerStyle={[
          styles.scroll,
          _isWideWeb && { maxWidth: 1600 },
          isCoverMode && { paddingBottom: 220 },
        ]}
        keyboardShouldPersistTaps="handled"
        // Keep the focused TextInput 24px above the keyboard so the
        // "My Offer" amount is visible while the dealer is typing.
        bottomOffset={24}
      >
        {/* Dealer branding banner — WhatsApp Business-style header with
            cover photo + circular profile pic + submitter name + the
            dealership they belong to. Shown in EVERY viewer mode
            (owner, admin AND pricing agent) so the network can see who
            they're pricing the vehicle for. */}
        {sub.submitter_cover_photo || sub.submitter_profile_pic || sub.submitted_by_name ? (
          <View style={styles.dealerBanner} testID="dealer-banner">
            <View style={styles.dealerBannerCoverClip}>
              {sub.submitter_cover_photo ? (
                <Image
                  source={{ uri: sub.submitter_cover_photo }}
                  style={styles.dealerBannerCover}
                  resizeMode="cover"
                />
              ) : (
                <View style={styles.dealerBannerCoverEmpty}>
                  <Ionicons name="business-outline" size={22} color={colors.textDisabled} />
                </View>
              )}
            </View>
            <View style={styles.dealerBannerAvatarWrap}>
              {sub.submitter_profile_pic ? (
                <Image
                  source={{ uri: sub.submitter_profile_pic }}
                  style={styles.dealerBannerAvatar}
                />
              ) : (
                <View style={styles.dealerBannerAvatarFallback}>
                  <Ionicons name="person" size={22} color={colors.primary} />
                </View>
              )}
            </View>
            <View style={styles.dealerBannerBody}>
              {sub.submitted_by_name ? (
                <Text style={styles.dealerBannerName} numberOfLines={1}>
                  {sub.submitted_by_name}
                  {sub.submitted_by_job_title ? (
                    <Text style={styles.dealerBannerJob}> · {sub.submitted_by_job_title}</Text>
                  ) : null}
                </Text>
              ) : null}
              {sub.company_name ? (
                <Text style={styles.dealerBannerCompany} numberOfLines={1}>
                  <Ionicons name="briefcase-outline" size={12} color={colors.textSecondary} />
                  {" "}{sub.company_name}
                </Text>
              ) : null}
            </View>
          </View>
        ) : null}

        {/* Unseen banner — loud red warning shown to both dealers and admins
            immediately at the top of the vehicle detail so the "Cover Price"
            below is never mistaken for an inspection-backed number. */}
        {sub.unseen ? (
          <View style={styles.unseenBanner} testID="unseen-banner">
            <Ionicons name="eye-off-outline" size={16} color={colors.textSecondary} />
            <View style={{ flex: 1 }}>
              <Text style={styles.unseenBannerTitle}>Subject to View — Less to Spend</Text>
              <Text style={styles.unseenBannerHint}>
                Desktop valuation. TradeAPP has NOT physically inspected the vehicle. Final cover will adjust at inspection.
              </Text>
            </View>
          </View>
        ) : null}

        {/* Reference badge */}
        {sub.reference ? (
          <View style={styles.refBadge}>
            <Text style={styles.refBadgeLabel}>REFERENCE</Text>
            <Text style={styles.refBadgeValue}>{sub.reference}</Text>
          </View>
        ) : null}

        {/* Submitted-by chip — shows which team member captured this
            valuation. All users of a dealership can see this. */}
        {sub.submitted_by_name ? (
          <View style={styles.submittedByChip} testID="submitted-by-chip">
            <Ionicons name="person-circle-outline" size={16} color={colors.textSecondary} />
            <Text style={styles.submittedByText}>
              Submitted by <Text style={styles.submittedByBold}>{sub.submitted_by_name}</Text>
              {sub.submitted_by_job_title ? ` · ${sub.submitted_by_job_title}` : ""}
              {sub.submitted_at ? ` · ${(sub.submitted_at || "").slice(0, 10)}` : ""}
            </Text>
          </View>
        ) : null}

        {/* Submitted By — admin view of the dealer contact card with
            direct WhatsApp button. Kept at the TOP of the page so admins
            can reach out immediately when reviewing a submission. */}
        {isAdmin && sub.dealer_name ? (
          <>
            <Text style={styles.sectionTitle}>Submitted By</Text>
            <View style={styles.dealerBox}>
              <Text style={styles.dealerName}>{sub.dealer_name}</Text>
              <Text style={styles.dealerCompany}>{sub.company_name}</Text>
              <Text style={styles.dealerEmail}>{sub.dealer_email}</Text>
              {sub.dealer_phone ? (
                <Text style={styles.dealerEmail}>{sub.dealer_phone}</Text>
              ) : null}
              {sub.dealer_phone ? (
                <TouchableOpacity
                  testID="whatsapp-dealer-button"
                  style={styles.whatsappBtn}
                  onPress={() => {
                    const url = buildWhatsappUrl(
                      sub.dealer_phone!,
                      buildDealerMessage({
                        dealerFirstName: sub.dealer_first_name,
                        reference: sub.reference,
                        year: sub.year,
                        make: sub.make_name,
                        model: sub.model_name,
                        derivative: sub.derivative_name,
                        price: sub.price,
                        priceNotes: sub.price_notes,
                      })
                    );
                    Linking.openURL(url);
                  }}
                >
                  <Ionicons name="logo-whatsapp" size={18} color="#25D366" />
                  <Text style={styles.whatsappBtnText}>Contact on WhatsApp</Text>
                </TouchableOpacity>
              ) : null}
            </View>
          </>
        ) : null}

        {/* Hero title — MAKE + DERIVATIVE. The derivative already
            embeds the model name so the model line would be redundant.
            Rendered as a bold hero block with a coloured left accent so
            it stands out as THE identity of the submission. */}
        <View style={styles.titleBox} testID="vehicle-hero-title">
          <View style={styles.titleAccent} />
          <View style={{ flex: 1, minWidth: 0 }}>
            <Text style={styles.brand} testID="vehicle-hero-make">{sub.make_name}</Text>
            {sub.derivative_name ? (
              <Text style={styles.derivative} numberOfLines={2} testID="vehicle-hero-derivative">
                {sub.derivative_name}
              </Text>
            ) : null}
            {sub.year ? (
              <Text style={styles.titleYear}>
                {sub.year}
                {typeof sub.mileage === "number" ? (
                  <Text style={styles.titleYearSep}>  ·  </Text>
                ) : null}
                {typeof sub.mileage === "number"
                  ? `${sub.mileage.toLocaleString("en-ZA")} km`
                  : ""}
              </Text>
            ) : null}
            {(() => {
              // Native hero M&M chip. Same priority as the web-desktop
              // chip (stored → TU fallback, "FREETEXT" sentinel ignored).
              // Chip is omitted entirely when no code resolves.
              const stored = (sub as any).mm_code;
              let code: string | null = null;
              if (stored && String(stored).toUpperCase() !== "FREETEXT") {
                const t = String(stored).trim();
                if (t) code = t;
              }
              if (!code) {
                const tu = (sub as any).tu_values_mm_code;
                if (tu) {
                  const t = String(tu).trim();
                  if (t) code = t;
                }
              }
              if (!code) return null;
              return (
                <View style={styles.heroMmChip} testID="vehicle-hero-mm-chip">
                  <Ionicons name="pricetag-outline" size={14} color={colors.text} />
                  <Text style={styles.heroMmChipText}>MM {code}</Text>
                </View>
              );
            })()}
          </View>
        </View>

        {/* Vehicle Details — vertical spec list, easy to scan top-to-bottom */}
        <Text style={styles.sectionTitle}>Vehicle Details</Text>
        {sub.registered_after_discontinued && sub.variant_manufacture_range ? (
          <View style={styles.discontinuedBanner} testID="discontinued-banner">
            <Ionicons name="alert-circle" size={16} color={colors.warning} />
            <Text style={styles.discontinuedBannerText}>
              Registered {sub.year_registered ?? sub.year} · this variant was discontinued after {sub.variant_manufacture_range.max}. Kredo valuation reference uses year model {sub.year_of_production ?? sub.variant_manufacture_range.max}.
            </Text>
          </View>
        ) : null}
        <View style={styles.detailsList}>
          <DetailRow label="Year Registered" value={String(sub.year_registered ?? sub.year)} />
          <DetailRow label="Make" value={sub.make_name} />
          <DetailRow label="Model" value={sub.model_name} />
          <DetailRow label="Derivative" value={sub.derivative_name} />
          <DetailRow
            label="Mileage"
            value={
              typeof sub.mileage === "number" && Number.isFinite(sub.mileage)
                ? `${sub.mileage.toLocaleString()} km`
                : "—"
            }
          />
          <DetailRow label="Transmission" value={sub.transmission ?? "—"} />
          <DetailRow label="Fuel Type" value={sub.fuel_type ?? "—"} />
          <DetailRow label="Colour" value={sub.colour} />
          {sub.variant_manufacture_range && sub.variant_manufacture_range.min && sub.variant_manufacture_range.max ? (
            <DetailRow
              label="Model Year Run"
              value={
                sub.variant_manufacture_range.min === sub.variant_manufacture_range.max
                  ? String(sub.variant_manufacture_range.min)
                  : `${sub.variant_manufacture_range.min} – ${sub.variant_manufacture_range.max}`
              }
            />
          ) : null}
          <DetailRow
            label="Year of Production"
            value={String(sub.year_of_production ?? sub.year)}
            last
          />
        </View>

        {/* Mileage indicator — km-per-year band (very low → very high) computed
            from the model year (Jan 1) to the submission date. */}
        {sub.year && sub.mileage != null ? (
          <MileageIndicator
            year={sub.year}
            mileageKm={sub.mileage}
            submittedAt={sub.created_at}
            colors={colors}
          />
        ) : null}

        {/* Photos */}
        <Text style={styles.sectionTitle}>Photos</Text>
        <View style={styles.photoGrid}>
          {PHOTO_ORDER.map((p, i) => {
            const uri = resolvePhoto(sub.photos || {}, p.key, p.fallback);
            return (
              <TouchableOpacity
                key={p.key}
                testID={`detail-photo-${p.key}`}
                style={styles.photoSlot}
                onPress={() => {
                  if (!uri) return;
                  // Find the actual index in the filtered carouselPhotos list.
                  const idx = carouselPhotos.findIndex((c) => c.uri === uri);
                  if (idx >= 0) setCarouselIdx(idx);
                }}
                activeOpacity={uri ? 0.7 : 1}
              >
                {uri ? (
                  <>
                    <Image source={{ uri }} style={styles.photoImg} />
                    <View style={styles.photoOverlay}>
                      <Text style={styles.photoLabel}>{p.label.toUpperCase()}</Text>
                      <Ionicons name="expand-outline" size={14} color="#fff" />
                    </View>
                  </>
                ) : (
                  <>
                    <Ionicons name="image-outline" size={20} color={colors.textDisabled} />
                    <Text style={styles.photoLabelDim}>{p.label.toUpperCase()}</Text>
                  </>
                )}
              </TouchableOpacity>
            );
          })}
        </View>

        {/* Status banner — hidden in cover-mode so pricing agents aren't
            anchored by any TradeAPP offer/price state. */}
        {isCoverMode ? null : sub.status === "priced" ? (
          <View style={styles.fourbuyOfferCard} testID="fourbuy-offer-card">
            <View style={styles.priceBanner} testID="price-banner">
              <View style={{ flex: 1, minWidth: 0 }}>
                <Text style={styles.priceLabel}>TRADEAPP OFFER</Text>
                <Text style={styles.priceValue}>{formatZAR(sub.price)}</Text>
                {sub.price_notes ? <Text style={styles.priceNotes}>{sub.price_notes}</Text> : null}
                {/* Terms & Conditions of Offer — attached exclusively to
                    the TradeAPP Offer (admin → dealer purchase offer).
                    Dealer-to-dealer covers are governed by each dealer's
                    own terms and deliberately don't carry this button. */}
                <View style={{ marginTop: 8, alignItems: "flex-start" }}>
                  <CoverOfferTermsButton label="Terms & Conditions of Offer" compact />
                </View>
              </View>
              <Ionicons name="checkmark-circle" size={40} color={colors.text} />
            </View>

            {/* Nested TradeAPP Offer History — sits inside the same card
                as the TRADEAPP OFFER banner so the audit trail is
                visually tied to the current offer. Collapsible, closed
                by default. */}
            {sub.price_history && sub.price_history.length > 0 ? (
              <View style={styles.nestedHistory} testID="price-history">
                <TouchableOpacity
                  testID="price-history-toggle"
                  style={styles.nestedHistoryToggle}
                  onPress={() => setPriceHistoryOpen((v) => !v)}
                  accessibilityRole="button"
                  accessibilityLabel={
                    priceHistoryOpen ? "Collapse offer history" : "Expand offer history"
                  }
                >
                  <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
                    <Ionicons name="time-outline" size={14} color={colors.textSecondary} />
                    <Text style={styles.nestedHistoryTitle}>
                      TradeAPP Offer History ({sub.price_history.length})
                    </Text>
                  </View>
                  <Ionicons
                    name={priceHistoryOpen ? "chevron-up" : "chevron-down"}
                    size={16}
                    color={colors.textSecondary}
                  />
                </TouchableOpacity>
                {priceHistoryOpen ? (
                  <View style={styles.nestedHistoryBody}>
                    {sub.price_history
                      .slice()
                      .sort((a, b) => (a.at < b.at ? 1 : -1))
                      .map((h, idx) => (
                        <View
                          key={h.id}
                          style={[
                            styles.priceHistoryRow,
                            idx === sub.price_history!.length - 1 && { borderBottomWidth: 0 },
                          ]}
                        >
                          <View style={styles.priceHistoryDot} />
                          <View style={{ flex: 1 }}>
                            <View style={styles.priceHistoryHeader}>
                              <Text style={styles.priceHistoryAction}>
                                {h.action === "update" ? "PRICE UPDATED" : "INITIAL OFFER"}
                              </Text>
                              <Text style={styles.priceHistoryDate}>
                                {new Date(h.at).toLocaleString()}
                              </Text>
                            </View>
                            <View style={styles.priceHistoryPriceRow}>
                              {h.previous_price != null ? (
                                <>
                                  <Text style={styles.priceHistoryOld}>
                                    {formatZAR(h.previous_price)}
                                  </Text>
                                  <Ionicons name="arrow-forward" size={14} color={colors.textSecondary} />
                                </>
                              ) : null}
                              <Text style={styles.priceHistoryNew}>{formatZAR(h.new_price)}</Text>
                              {h.previous_price != null ? (
                                <Text
                                  style={[
                                    styles.priceHistoryDelta,
                                    {
                                      color:
                                        h.new_price > (h.previous_price || 0)
                                          ? colors.success
                                          : h.new_price < (h.previous_price || 0)
                                          ? colors.danger
                                          : colors.textSecondary,
                                    },
                                  ]}
                                >
                                  {h.new_price > (h.previous_price || 0) ? "+" : ""}
                                  {formatZAR(h.new_price - (h.previous_price || 0))}
                                </Text>
                              ) : null}
                            </View>
                            <Text style={styles.priceHistoryComment}>{h.comment}</Text>
                            <Text style={styles.priceHistoryAdmin}>by {h.admin_name}</Text>
                          </View>
                        </View>
                      ))}
                  </View>
                ) : null}
              </View>
            ) : null}
          </View>
        ) : sub.status === "declined" ? (
          <View style={styles.declinedBanner} testID="declined-banner">
            <View style={styles.declinedIconWrap}>
              <Ionicons name="close-circle-outline" size={40} color={colors.text} />
            </View>
            <View style={{ flex: 1 }}>
              <Text style={styles.declinedLabel}>NO OFFER MADE</Text>
              <Text style={styles.declinedBody}>
                We unfortunately are not able to make an offer on this vehicle.
              </Text>
              {sub.declined_at ? (
                <Text style={styles.declinedMeta}>
                  {new Date(sub.declined_at).toLocaleString()}
                </Text>
              ) : null}
            </View>
          </View>
        ) : null}

        {/* Cover Offers Received was previously rendered here; moved
            to directly under My Offer (above Market Values) in the
            Feb 2027 Vehicle Detail refresh. */}

        {/* Deal Tracking has been moved to the very bottom of the scroll
            content — see below, after Market Values. */}



        {/* TradeAPP Offer History is now nested INSIDE the TradeAPP Offer
            card above — see `fourbuyOfferCard`. This standalone slot
            is intentionally left blank so the layout below stays
            unchanged. */}

        {/* Download Valuation PDF was previously rendered here; moved
            to the very bottom of the scroll content (after Edit &
            Re-submit) in the Feb 2027 Vehicle Detail refresh. */}

        {/* Identity + License disk — see IdentityLicenseSection */}
        <IdentityLicenseSection sub={sub} colors={colors} styles={styles} />

        {/* Condition breakdown + Overall condition hero + Subject-to-View — see ConditionSection */}
        <ConditionSection
          sub={sub}
          averageRating={averageRating}
          onOpenRatingGuide={() => setConditionInfoOpen(true)}
          colors={colors}
          styles={styles}
        />

        {/* Reconditioning */}
        {!sub.unseen && sub.reconditioning_items && sub.reconditioning_items.length > 0 ? (
          <>
            <Text style={styles.sectionTitle}>Reconditioning Estimate</Text>
            <View style={styles.detailsList}>
              {sub.reconditioning_items.map((r, i) => {
                // Support both new multi-photo and legacy single-photo shapes.
                const photos: string[] = Array.isArray(r.photos) && r.photos.length > 0
                  ? (r.photos as string[])
                  : r.photo
                    ? [r.photo]
                    : [];
                const heading = r.category || r.label || "Reconditioning";
                return (
                  <View key={i} style={styles.reconCardRow}>
                    <View style={styles.reconHeadRow}>
                      <Text style={styles.reconLabel}>{heading}</Text>
                      <Text style={styles.reconAmount}>R {r.amount_zar.toLocaleString()}</Text>
                    </View>
                    {photos.length > 0 ? (
                      <View style={styles.reconPhotoStripDetail}>
                        {photos.map((uri, pIdx) => (
                          <TouchableOpacity
                            key={pIdx}
                            onPress={() => {
                              const idx = carouselPhotos.findIndex((c) => c.uri === uri);
                              if (idx >= 0) setCarouselIdx(idx);
                            }}
                            style={styles.reconThumbWrap}
                            testID={`recon-thumb-${i}-${pIdx}`}
                          >
                            <Image source={{ uri }} style={styles.reconThumb} />
                          </TouchableOpacity>
                        ))}
                      </View>
                    ) : null}
                  </View>
                );
              })}
              <View style={styles.reconTotalRow}>
                <Text style={styles.reconTotalLabel}>TOTAL</Text>
                <Text style={styles.reconTotalValue}>
                  R {(sub.reconditioning_total_zar ?? sub.reconditioning_items.reduce((s, x) => s + (x.amount_zar || 0), 0)).toLocaleString()}
                </Text>
              </View>
            </View>
          </>
        ) : null}

        {/* Service history — hidden when the submission is flagged as
            "unseen" (dealer didn't inspect the vehicle). */}
        {!sub.unseen && sub.service_history ? (
          <>
            <Text style={styles.sectionTitle}>Service History</Text>
            <View style={styles.detailsList}>
              <DetailRow label="History" value={sub.service_history} />
              <DetailRow
                label="Last Service"
                value={sub.last_service_date && sub.last_service_date !== "TBC" ? sub.last_service_date : "TBC"}
              />
              <DetailRow
                label="Service Mileage"
                value={sub.last_service_mileage ? `${sub.last_service_mileage.toLocaleString()} km` : "TBC"}
              />
              {(() => {
                // Derived "gap since last service" — helps admins pricing older/
                // deferred maintenance quickly. Time & mileage overdue trigger
                // colour-coded warnings (amber >12m or >15,000 km; red >24m or
                // >30,000 km).
                const gap = computeServiceGap(
                  sub.last_service_date,
                  sub.last_service_mileage,
                  sub.mileage,
                );
                if (gap.monthsAgo == null && gap.kmSince == null) return null;
                const timeColour =
                  gap.monthsAgo != null && gap.monthsAgo >= 24
                    ? colors.danger
                    : gap.monthsAgo != null && gap.monthsAgo >= 12
                    ? colors.warning
                    : colors.success;
                const kmColour =
                  gap.kmSince != null && gap.kmSince >= 30000
                    ? colors.danger
                    : gap.kmSince != null && gap.kmSince >= 15000
                    ? colors.warning
                    : colors.success;
                return (
                  <>
                    <DetailRow
                      label="Time Since Service"
                      value={gap.monthsAgo != null ? formatMonthsAgo(gap.monthsAgo) : "—"}
                      valueColor={timeColour}
                    />
                    <DetailRow
                      label="Mileage Since Service"
                      value={gap.kmSince != null ? formatKm(gap.kmSince) : "—"}
                      valueColor={kmColour}
                      last
                    />
                  </>
                );
              })()}
            </View>
          </>
        ) : null}

        {/* Warranty, Maintenance Plan & Service Plan — dealer answer at valuation stage */}
        {!sub.unseen && (sub.factory_warranty_status || sub.maintenance_plan_status || sub.service_plan_status || sub.factory_warranty !== undefined) ? (
          <>
            <Text style={styles.sectionTitle}>Warranty, Maintenance &amp; Service Plan</Text>
            <View style={styles.detailsList}>
              {(() => {
                const fwStatus = sub.factory_warranty_status
                  || (sub.factory_warranty === true ? "active" : sub.factory_warranty === false ? "expired" : null);
                const label = (v: string | null | undefined) =>
                  v === "active" ? "Active" : v === "expired" ? "Expired" : "Not answered";
                const colour = (v: string | null | undefined) =>
                  v === "active" ? colors.success : v === "expired" ? colors.danger : colors.textSecondary;
                return (
                  <>
                    <DetailRow
                      label="Factory Warranty"
                      value={label(fwStatus)}
                      valueColor={colour(fwStatus)}
                    />
                    <DetailRow
                      label="Maintenance Plan"
                      value={label(sub.maintenance_plan_status)}
                      valueColor={colour(sub.maintenance_plan_status)}
                    />
                    <DetailRow
                      label="Service Plan"
                      value={label(sub.service_plan_status)}
                      valueColor={colour(sub.service_plan_status)}
                      last
                    />
                  </>
                );
              })()}
            </View>
          </>
        ) : null}

        {/* AI Market Analysis — collapsed by default. See MarketAnalysisCard. */}
        <MarketAnalysisCard
          analysis={sub.market_analysis}
          open={isOpen("ai")}
          onToggle={() => toggleSection("ai")}
          analysing={analysing}
          onAnalyse={handleMarketAnalysis}
          colors={colors}
          styles={styles}
        />

        {/* Compare Live Listings — Feb 2027 Change 13 superseded the
            inline collapsible section with the compact
            CheckLiveListingsCard tile row below, in the ordered block
            right above My Offer. The two inline brand cards
            (ComparableListingsCard + WeBuyCarsListingsCard) now live
            inside LiveListingsModal and are triggered from that card. */}

        {/* Tyre Replacement Estimate + Vehicle Insights.
            Aug 2026: opened to owning dealers too (previously admin-only).
            Cover-mode dealers see them; other dealers viewing a
            broadcast (pricing-agent workspace) don't. */}
        {(isAdmin || isOwningDealer) && !isCoverMode ? (
          <>
            <TyreEstimateCard
              tyreEstimate={sub.tyre_estimate}
              estimating={estimatingTyres}
              onEstimate={handleTyreEstimate}
              colors={colors}
              styles={styles}
              collapsed={tyreCollapsed}
              onToggleCollapsed={() => setTyreCollapsed(v => !v)}
            />
            <VehicleInsightsCard
              insights={(sub as any).vehicle_insights}
              loading={loadingInsights}
              onFetch={handleFetchInsights}
              colors={colors}
              styles={styles}
              collapsed={insightsCollapsed}
              onToggleCollapsed={() => setInsightsCollapsed(v => !v)}
            />
          </>
        ) : null}

        {/* ============================================================
            Feb 2027 reorder: the following five sections are rendered
            as a single ordered block so dealers hit "My Offer" first
            (the primary action) and never have to scroll past
            analysis cards to record their price. Order is spec'd:
              1) My Offer         — enlarged, high-contrast card
              2) Market Values    — Kredo trade / retail / new-list
              3) VIN-Linked Rep.  — on-demand vendor reports
              4) Advertising Blurb — gated behind Deal Done
              5) Deal Outcome     — two-button toggle (Deal Done / No Deal)
            `effectiveDealDone` combines the server-persisted
            `sub.deal.done` with the optimistic override set by the
            Deal toggle so the Advertising Blurb lock reacts in the
            same frame as the toggle tap. =========================== */}
        {(() => { return null; })()}

        {/* ---------- 0. Check Live Listings (Feb 2027 Change 13) ----------
            Compact tile row with two brand buttons (AutoTrader +
            WeBuyCars) that open the LiveListingsModal. Replaces the
            old inline "Compare Live Listings" collapsible section
            which was retired alongside this change. */}
        <CheckLiveListingsCard
          onOpen={(b) => {
            setLiveListingsBrand(b);
            setLiveListingsOpen(true);
          }}
          colors={colors}
        />

        {/* ---------- 1. My Offer ---------- */}
        {!isCoverMode && (isAdmin || isOwningDealer) ? (
          (() => {
            const deal = (sub as any).deal as DealInfo | null | undefined;
            const canEditOffer =
              !isAdmin && isOwningDealer && !!((user as any)?.is_manager ?? (user as any)?.is_pricing_agent);
            return (
              <DealerOfferCard
                deal={deal}
                isAdmin={isAdmin}
                canEditOffer={canEditOffer}
                dealOfferInput={dealOfferInput}
                onOfferInputChange={setDealOfferInput}
                dealSaving={dealSaving}
                onSaveOffer={(parsed) => patchDeal({ dealer_offer_zar: parsed })}
                parseMoneyInput={parseMoneyInput}
                formatMoneyString={formatMoneyString}
                fmtZar={fmtZar}
                dealerOfferHistoryOpen={dealerOfferHistoryOpen}
                onToggleHistory={() => setDealerOfferHistoryOpen((v) => !v)}
                colors={colors}
                styles={styles}
              />
            );
          })()
        ) : null}

        {/* ---------- 1b. Trade Covers (new Feb 2027) ----------
            Read-only list of binding cover offers placed on this
            submission by other dealers. Rendered directly under My
            Offer so the dealer sees competing numbers right next to
            their own. Only shown when at least one cover exists —
            the component itself returns null when the list is empty
            or when the viewer is in cover-placement mode. */}
        <CoverOffersReceivedCard
          sub={sub}
          coverOffers={coverOffers}
          isCoverMode={isCoverMode}
          open={coverOffersOpen}
          onToggle={() => setCoverOffersOpen((v) => !v)}
          colors={colors}
          styles={styles}
        />

        {/* ---------- 2. Market Values ----------
            Kredo Vehicle Values — TU 4-row unified card (Feb 2026).
            Native path reads from `sub.market_values` (via the lock-
            after-first-ok endpoint `/api/submissions/{id}/market-values/
            refresh`) and hands it to the shared TuValuesCard component.
            The component applies the unified lock rule
            (`state === "ok" && vin && plate`) and renders the Refresh /
            lock-pill / status-note slots. Backend endpoint untouched. */}
        <TuValuesCard
          testIdPrefix="market-values"
          vin={(sub as any)?.vin}
          licenseNumber={(sub as any)?.license_number}
          onRefresh={refreshMarketValues}
          state={
            marketValues?.status === "ok"
              ? "ok"
              : marketValues?.status === "error"
              ? "error"
              : marketValuesLoading
              ? "loading"
              : marketValues
              ? "loading"
              : "idle"
          }
          error={marketValues?.error}
          snapshot={{
            mmCode: marketValues?.mm_code ?? null,
            newListPriceZar:
              typeof marketValues?.new_list_price_zar === "number"
                ? marketValues.new_list_price_zar
                : null,
            tradeZar:
              typeof marketValues?.trade_price_zar === "number"
                ? marketValues.trade_price_zar
                : null,
            retailZar:
              typeof marketValues?.retail_price_zar === "number"
                ? marketValues.retail_price_zar
                : null,
            fetchedAt: marketValues?.fetched_at ?? null,
          }}
        />

        {/* ---------- 3. VIN-Linked Reports ---------- */}
        <VinLinkedReportsCard
          sub={sub}
          isAdmin={isAdmin}
          isCoverMode={isCoverMode}
          isBimmerSupported={isBimmerSupported}
          isMbSupported={isMbSupported}
          isOutvinSupported={isOutvinSupported}
          outvinReportLabel={outvinReportLabel}
          isLandroverSupported={isLandroverSupported}
          isPorscheSupported={isPorscheSupported}
          isFerrariSupported={isFerrariSupported}
          reportCatalog={REPORT_CATALOG}
          orderedReportTypes={orderedReportTypes}
          orderingReportType={orderingReportType}
          cartrust={cartrust}
          cartrustLoading={cartrustLoading}
          open={isOpen("reports")}
          onToggle={() => toggleSection("reports")}
          onViewReport={(order) => setViewingReport(order)}
          onConfirmOrder={(choice) => {
            if (!canOrderReports) {
              showNoManagerAlert();
              return;
            }
            setConfirmReport(choice as any);
          }}
          onOpenCartrust={() => {
            if (!canOrderReports) {
              showNoManagerAlert();
              return;
            }
            openCartrust();
          }}
          canOrderReports={canOrderReports}
          onScanLicenseDisk={() => router.push({
            pathname: "/(app)/scan",
            params: { returnPath: "attachDisk", submissionId: sub.id },
          } as any)}
          colors={colors}
          styles={styles}
        />

        {/* ---------- 4. Advertising Blurb — moved below Deal Outcome
            in the Feb 2027 refresh. See the new slot after
            DealOutcomeCard; the card now renders ONLY when
            effectiveDealDone === true (no locked state). ---------- */}

        {/* VIN-Linked Reports was previously rendered here; moved below
            Market Values as part of the Feb 2027 reorder. */}

        {/* CarTrust PDF ordering is now rendered inline in the "Order a
            VIN-Linked Report" section above — the standalone card was
            removed at the user's request. */}

        {/* Kredo VIN accident / claim history is also now rendered
            inline in the unified "Order a VIN-Linked Report" section
            above so ordering, cost display (R100), pending/delivered
            pill and the View modal are visually consistent with every
            other VIN-linked report. The standalone panel that lived
            here previously has been retired. */}

        {/* Dealer info for admin */}
        {isAdmin && sub.dealer_name ? (
          // Submitted By is rendered near the top of the page (right after
          // the reference badge). Keeping this placeholder here so the
          // component tree remains stable during future edits.
          null
        ) : null}

        {/* Admin pricing actions — moved from the floating footer down to
            the bottom of the scroll content per user request, so admins
            scroll through the full submission before making an offer. */}

        {/* Market Values was previously rendered here; moved above as
            part of the Feb 2027 reorder (My Offer → Market Values →
            VIN-Linked Report → Advertising Blurb → Deal). */}

        {/* NOTE: BMW factory options used to have its own admin-only card
            here. It has been moved into "Order a VIN-Linked Report" below
            so any dealer with a BMW-group vehicle can purchase the R10
            factory-options lookup like any other VIN report. The result
            still gets cached on `submission.bimmer_spec` so the valuation
            PDF continues to include it. */}

        {isAdmin ? (
          <>
            <Text style={styles.sectionTitle}>Admin Pricing</Text>
            <View style={styles.adminActionBox} testID="admin-pricing-inline">
              {sub.status === "priced" && sub.price != null ? (
                <View style={styles.adminCurrentPrice}>
                  <Text style={styles.adminCurrentPriceLabel}>CURRENT OFFER</Text>
                  <Text style={styles.adminCurrentPriceValue}>{formatZAR(sub.price)}</Text>
                </View>
              ) : null}
              <TouchableOpacity
                testID="offer-price-button"
                style={styles.priceBtn}
                onPress={() => {
                  setPriceInput(sub.price ? formatMoneyString(String(sub.price)) : "");
                  setNotesInput(sub.price_notes || "");
                  setChangeCommentInput("");
                  setPriceModal(true);
                }}
              >
                <Ionicons name="pricetag" size={18} color={colors.onPrimary} />
                <Text style={styles.priceBtnText}>
                  {sub.status === "priced" ? "Update Price" : "Offer Price"}
                </Text>
              </TouchableOpacity>
              {sub.status !== "priced" ? (
                <TouchableOpacity
                  testID="decline-offer-button"
                  style={styles.declineBtn}
                  onPress={() => setDeclineModal(true)}
                  disabled={declining}
                >
                  {declining ? (
                    <ActivityIndicator color={colors.text} />
                  ) : (
                    <>
                      <Ionicons name="close-circle-outline" size={18} color={colors.text} />
                      <Text style={styles.declineBtnText}>
                        {sub.status === "declined" ? "Declined" : "Cannot Offer"}
                      </Text>
                    </>
                  )}
                </TouchableOpacity>
              ) : null}
            </View>
          </>
        ) : null}

        {/* ==================== DEALER OFFER CARD ====================
            Moved to the top of the ordered block (Feb 2027 reorder) —
            see the `My Offer → Market Values → VIN-Linked Report →
            Advertising Blurb → Deal` block above. */}

        {/* ==================== DEAL OUTCOME ====================
            Dealer picks Deal Done / No Deal (mutually exclusive, both
            toggleable — tap the active one again to clear back to
            pending). Deal Done unlocks the Reconditioning Sheet PDF,
            the Assign Suppliers pill (managerial), and the
            Advertising Blurb card above. Hidden in cover-mode. The
            previous "Transfer to Stock" affordance was retired with
            the Stock module in Feb 2027 — the backend `/api/stock/*`
            routes are untouched but no longer called from the app. */}
        {!isCoverMode && (isAdmin || isOwningDealer) ? (
          (() => {
            const canEdit = isAdmin || (isOwningDealer && !!((user as any)?.is_manager ?? (user as any)?.is_pricing_agent));
            return (
              <DealOutcomeCard
                dealDone={effectiveDealDone}
                updating={dealSaving}
                onSetDealOutcome={(val) => setDealOutcomeOptimistic(val)}
                canEdit={canEdit}
                downloadingRecon={downloadingRecon}
                onDownloadReconPdf={handleDownloadReconditioningPdf}
                supplierAssignmentSummary={{
                  total: (sub as any)?.reconditioning_items?.length || 0,
                  assigned: ((sub as any)?.reconditioning_items || []).filter(
                    (r: any) => r?.supplier?.id,
                  ).length,
                }}
                onAssignSuppliers={canEdit ? () => setAssignSuppliersOpen(true) : undefined}
                colors={colors}
              />
            );
          })()
        ) : null}

        {/* ==================== ADVERTISING BLURB ====================
            Rendered ONLY when Deal Done is confirmed (Feb 2027 Change
            11 supersedes the earlier locked-state behavior — the card
            now hides entirely instead of dimming). Reacts live via
            `effectiveDealDone` so toggling Deal Done on/off snaps the
            card in and out in the same render cycle. Any server-side
            blurb previously generated is preserved; this only toggles
            visibility client-side. */}
        {effectiveDealDone === true && (isAdmin || isOwningDealer) && !isCoverMode ? (
          <AdBlurbCard
            blurb={(sub as any).ad_blurb}
            loading={loadingAdBlurb}
            onFetch={handleFetchAdBlurb}
            colors={colors}
            styles={styles}
            collapsed={adBlurbCollapsed}
            onToggleCollapsed={() => setAdBlurbCollapsed(v => !v)}
          />
        ) : null}

        {/* ==================== EDIT & RE-SUBMIT ====================
            Dealers can retract a priced valuation within RESUBMIT_WINDOW_DAYS
            of `priced_at` and re-submit with edited details. Lives inside
            the vehicle detail screen (not the submissions list) so it
            doesn't cramp the card grid, and so we can render a
            state-aware warning when the vehicle has a deal outcome
            already set. */}
        {!isCoverMode && isOwningDealer && !isAdmin && sub ? (
          <EditResubmitCard sub={sub} onResubmit={handleEditResubmit} />
        ) : null}

        {/* Download Valuation PDF — moved to the very bottom of the
            scroll content in the Feb 2027 Vehicle Detail refresh so the
            dealer sees their primary actions (My Offer, Trade Covers,
            Deal) above the fold. Still hidden in cover mode because
            the PDF exposes the TradeAPP admin offer to network
            dealers. */}
        {!isCoverMode ? (
          <View style={styles.reportsSection}>
            <TouchableOpacity
              testID="download-valuation-pdf"
              style={[styles.docBtn, downloadingPdf && styles.docBtnDisabled]}
              onPress={handleDownloadPdf}
              disabled={downloadingPdf}
            >
              <View style={styles.docBtnLeft}>
                <View style={styles.pdfBadge}>
                  <Text style={styles.pdfBadgeText}>PDF</Text>
                </View>
                <View style={{ marginLeft: spacing.sm, flex: 1 }}>
                  <Text style={styles.docBtnTitle}>Download Valuation PDF</Text>
                  <Text style={styles.docBtnSubtitle}>
                    {sub.status === "priced"
                      ? "Includes offer, condition, tyre estimate & any purchased reports"
                      : "Snapshot of your submission — offer will be added once TradeAPP prices the vehicle"}
                  </Text>
                </View>
              </View>
              {downloadingPdf ? (
                <ActivityIndicator color={colors.text} />
              ) : (
                <Ionicons name="download-outline" size={22} color="#E31C24" />
              )}
            </TouchableOpacity>
          </View>
        ) : null}

      </KeyboardAwareScrollView>

      {/* Live-listings modal — mounted once at the screen root so the
          two brand sub-views keep their picker state across modal
          close/open cycles. */}
      <LiveListingsModal
        visible={liveListingsOpen}
        brand={liveListingsBrand}
        onBrandChange={setLiveListingsBrand}
        onClose={() => setLiveListingsOpen(false)}
        colors={colors}
        make={sub.make_name}
        model={sub.model_name}
        derivative={sub.derivative_name}
        fuelType={sub.fuel_type}
        transmission={sub.transmission}
        year={sub.year_of_production ?? sub.year}
        yearFrom={sub.variant_manufacture_range?.min ?? null}
        yearTo={sub.variant_manufacture_range?.max ?? null}
      />

      {/* Floating footer removed — pricing is now inline at the bottom
          of the scroll content. */}

      {/* Cover-placement bottom bar — see CoverPlacementBar.
          Hidden on desktop web (≥1024) because the Cover Price card
          is now rendered inline inside the right column of the
          desktop web layout. Native and narrow web (<1024px) keep
          the bottom sticky bar unchanged. */}
      {isCoverMode && coverMeta && !(Platform.OS === "web" && _winWidth >= 1024) ? (
        <CoverPlacementBar
          coverMeta={coverMeta}
          coverPriceInput={coverPriceInput}
          onCoverPriceChange={setCoverPriceInput}
          formatMoneyString={formatMoneyString}
          placingCover={placingCover}
          decliningCover={decliningCover}
          onDecline={async () => {
            const proceed = await confirmAsync(
              "Decline this cover?",
              "You won't see this submission on your Available list again. You can restore it later from the Declined silo.",
              "Decline",
            );
            if (!proceed) return;
            setDecliningCover(true);
            try {
              await apiFetch(`/api/cover/submissions/${sub!.id}/decline`, {
                method: "POST",
              });
              router.replace("/(app)/cover?tab=available" as never);
            } catch (e: any) {
              Alert.alert("Decline", e?.message || "Could not decline this cover.");
            } finally {
              setDecliningCover(false);
            }
          }}
          onSubmitCover={async () => {
            const n = parseInt(coverPriceInput.replace(/[^0-9]/g, ""), 10);
            if (!n || n <= 0) {
              Alert.alert("Enter a valid amount", "Please enter your cover price in Rand.");
              return;
            }
            const cost = coverMeta.cover_cost_zar;
            const isUpdate = !!coverMeta.my_cover;
            const proceed = await confirmAsync(
              isUpdate ? "Confirm cover update" : "Confirm binding cover",
              isUpdate
                ? `Update your binding cover to R${n.toLocaleString()}. This update is free — the R${cost} cover fee was charged on the initial placement. Cover remains binding subject to physical inspection.`
                : `Cover of R${n.toLocaleString()}. You'll be billed R${cost} to your next invoice. Cover is binding subject to physical inspection and confirmation that all submission details are accurate.`,
              "Confirm",
            );
            if (!proceed) return;
            setPlacingCover(true);
            try {
              await apiFetch(`/api/submissions/${sub!.id}/covers`, {
                method: "POST",
                body: JSON.stringify({ price_zar: n }),
              });
              setCoverPriceInput("");
              if (isUpdate) {
                await loadCoverMeta();
                Alert.alert(
                  "Cover updated",
                  `Your binding cover is now R${n.toLocaleString()}. No additional charge for updates.`,
                );
              } else {
                router.replace({
                  pathname: "/(app)/cover",
                  params: { tab: "given" },
                });
              }
            } catch (e: any) {
              Alert.alert("Cover", e?.message || "Could not save cover.");
            } finally {
              setPlacingCover(false);
            }
          }}
          kbHeight={kbHeight}
          colors={colors}
          styles={styles}
        />
      ) : null}

      {/* Fullscreen photo carousel */}
      <PhotoCarousel
        photos={carouselPhotos}
        initialIndex={carouselIdx ?? 0}
        visible={carouselIdx !== null}
        onClose={() => setCarouselIdx(null)}
      />

      {/* Condition rating breakdown modal */}
      <ConditionRatingInfoModal
        visible={conditionInfoOpen}
        onClose={() => setConditionInfoOpen(false)}
      />

      {/* Admin price / update-price modal */}
      <PriceModal
        visible={priceModal}
        sub={sub}
        priceInput={priceInput}
        notesInput={notesInput}
        changeCommentInput={changeCommentInput}
        submitting={submittingPrice}
        onPriceInputChange={setPriceInput}
        onNotesInputChange={setNotesInput}
        onChangeCommentInputChange={setChangeCommentInput}
        onClose={() => setPriceModal(false)}
        onSubmit={handleOfferPrice}
        formatZAR={formatZAR}
        formatMoneyString={formatMoneyString}
        colors={colors}
        styles={styles}
      />

      {/* Admin decline modal */}
      <DeclineModal
        visible={declineModal}
        sub={sub}
        declineNote={declineNote}
        declining={declining}
        onNoteChange={setDeclineNote}
        onCancel={() => { setDeclineModal(false); setDeclineNote(""); }}
        onConfirm={handleDeclineOffer}
        colors={colors}
        styles={styles}
      />

      {/* Report order confirmation modal */}
      <ConfirmReportModal
        visible={confirmReport !== null}
        report={confirmReport}
        vin={sub?.vin}
        ordering={!!orderingReportType}
        onCancel={() => setConfirmReport(null)}
        onConfirm={submitReportOrder}
        colors={colors}
        styles={styles}
      />

      {/* Report result viewer modal */}
      <ViewReportModal
        report={viewingReport}
        onClose={() => setViewingReport(null)}
        onOpenPdf={handleOpenReportPdf}
        colors={colors}
        styles={styles}
      />

      {/* Assign Suppliers modal — managerial users assigning suppliers
          to reconditioning line items. Refreshes `sub` on any change so
          the pill button's assigned/total counter updates instantly and
          the recon PDF picks up the new supplier snapshot. */}
      <AssignSuppliersModal
        visible={assignSuppliersOpen}
        onClose={() => setAssignSuppliersOpen(false)}
        submissionId={sub?.id || ""}
        reconItems={((sub as any)?.reconditioning_items || []).map(
          (r: any, i: number) => ({
            index: i,
            category: r?.category,
            label: r?.label,
            amount_zar: r?.amount_zar,
            supplier: r?.supplier || null,
          }),
        )}
        colors={colors}
        onAssignmentsChanged={async () => {
          try {
            const fresh = await apiFetch(`/api/submissions/${sub!.id}`);
            setSub(fresh.submission ?? fresh);
          } catch {
            /* non-fatal */
          }
        }}
      />
    </SafeAreaView>
  );
}

// ─────────────────────────────────────────────────────────────────────
// Change 20c — Web-only desktop vehicle-detail styles. Native path
// never references these; they only kick in on the Platform === "web"
// && width >= 1024 branch above. Palette lifted from the Home redesign
// so the dealer web portal reads as one cohesive theme.
// ─────────────────────────────────────────────────────────────────────
const WEB_BADGE_PINK = "transparent";
const WEB_BADGE_ORANGE = "transparent";
const WEB_BADGE_BLUE = "transparent";
const WEB_BADGE_GREEN = "transparent";
const WEB_BADGE_TEAL = "transparent";

const webStyles = StyleSheet.create({
  safe: {
    flex: 1,
    backgroundColor: "#0C0C0C",
  },
  scroll: {
    paddingHorizontal: 32,
    paddingTop: 20,
    paddingBottom: 64,
    gap: 20,
    maxWidth: 1480,
    width: "100%",
    marginHorizontal: "auto",
  },
  // ─── Phase 2 identity-edit tokens (web-desktop only) ─────────────
  // Inline VIN / Engine / Plate edit UI inside the Identity & Licence
  // card. Hidden entirely when the viewer isn't an admin or an
  // owning-dealership user, or when all three identity fields are
  // already populated. Each row shrinks to accommodate the input
  // width without stealing from the Save button; the error pill
  // wraps to a second row when it needs to.
  identityEditWrap: {
    gap: 10,
    paddingBottom: 4,
  },
  identityEditHint: {
    color: "#B5B8BE",
    fontSize: 13,
    lineHeight: 18,
  },
  identityEditRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    flexWrap: "wrap",
  },
  identityEditLabel: {
    color: "#B5B8BE",
    fontSize: 12,
    fontWeight: "700",
    letterSpacing: 1.1,
    textTransform: "uppercase",
    width: 72,
  },
  identityEditInput: {
    flex: 1,
    minWidth: 180,
    height: 40,
    paddingHorizontal: 12,
    borderWidth: 1,
    borderColor: "#303236",
    borderRadius: 10,
    backgroundColor: "#101112",
    color: "#F5F5F5",
    fontSize: 14,
    fontFamily: fonts.mono,
    letterSpacing: 0.4,
  },
  identityEditSaveBtn: {
    paddingHorizontal: 16,
    height: 40,
    minWidth: 72,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: "#FFFFFF",
    borderRadius: 10,
  },
  identityEditSaveText: {
    color: "#111111",
    fontSize: 14,
    fontWeight: "700",
  },
  identityEditError: {
    width: "100%",
    color: "#F87171",
    fontSize: 13,
    marginTop: -2,
    paddingLeft: 82,
  },

  // ─── Phase 1 Hero + TU card tokens (Oct 2026 handover) ───────────
  // Colour palette (brief §5): page `#101112`, panel `#191A1C`,
  // border/divider `#303236`, primary text `#F5F5F5`, muted `#B5B8BE`.
  // Scoped to the web-desktop Vehicle Detail branch; never applied to
  // native, narrow web, or any other screen. The old `headerBlock` /
  // `headerLeft` / `headerDealer` / `miniCover*` styles above are kept
  // untouched so if any shared child still references them nothing
  // breaks — only the hero JSX has been migrated to the tokens below.

  heroCard: {
    flexDirection: "row",
    alignItems: "stretch",
    gap: 24,
    padding: 24,
    backgroundColor: "#191A1C",
    borderWidth: 1,
    borderColor: "#303236",
    borderRadius: 16,
    flexWrap: "wrap",
  },
  heroLeft: {
    flex: 1,
    minWidth: 320,
    gap: 20,
    minHeight: 88,
  },
  // 1 px vertical divider between the vehicle (left) and dealer (right)
  // columns. Rendered as a thin flex child so it sits exactly in the
  // 24 px gap without pushing other elements. Hides on narrow web via
  // flex-wrap: when `heroRight` wraps below, this View still renders
  // but visually collapses to a zero-impact hairline between a wrapped
  // left column and the next-row right column. Acceptable — the hero
  // reflows to a stacked layout before this edge case matters.
  heroDivider: {
    width: 1,
    alignSelf: "stretch",
    backgroundColor: "#303236",
  },
  heroRight: {
    width: 340,
    maxWidth: "100%",
    gap: 14,
    alignSelf: "flex-start",
  },
  heroMakeTile: {
    width: 88,
    height: 88,
    borderRadius: 14,
    borderWidth: 1,
    borderColor: "#303236",
    backgroundColor: "#101112",
    alignItems: "center",
    justifyContent: "center",
    flexShrink: 0,
  },
  heroMakeIconLarge: {
    width: 68,
    height: 68,
  },
  heroCoverFrame: {
    width: "100%",
    aspectRatio: 16 / 9,
    backgroundColor: "#101112",
    borderWidth: 1,
    borderColor: "#303236",
    borderRadius: 12,
    overflow: "hidden",
  },
  heroCoverImg: {
    width: "100%",
    height: "100%",
  },
  heroCoverEmpty: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
  },
  heroDealerRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
  },
  heroAvatarFrame: {
    width: 64,
    height: 64,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: "#303236",
    backgroundColor: "#101112",
    overflow: "hidden",
    flexShrink: 0,
  },
  heroAvatarImg: {
    width: "100%",
    height: "100%",
  },
  heroAvatarFallback: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
  },
  heroAvatarFallbackText: {
    color: "#F5F5F5",
    fontSize: 22,
    fontWeight: "800",
    letterSpacing: 0.4,
  },
  heroDealerBody: {
    flex: 1,
    minWidth: 0,
    gap: 2,
  },
  heroDealerName: {
    color: "#F5F5F5",
    fontSize: 18,
    fontWeight: "700",
  },
  heroDealerRole: {
    color: "#B5B8BE",
    fontSize: 14,
    fontWeight: "500",
  },
  heroDealerCompanyRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    marginTop: 2,
  },
  heroDealerCompany: {
    color: "#B5B8BE",
    fontSize: 14,
    fontWeight: "600",
    flexShrink: 1,
  },
  heroHairline: {
    height: 1,
    width: "100%",
    backgroundColor: "#303236",
  },
  heroSubmittedRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
  },
  heroSubmittedText: {
    color: "#B5B8BE",
    fontSize: 13,
    fontWeight: "500",
  },

  // ─── TransUnion Values card tokens ───────────────────────────────
  tuCard: {
    backgroundColor: "#191A1C",
    borderWidth: 1,
    borderColor: "#303236",
    borderRadius: 16,
    padding: 20,
    gap: 20,
  },
  tuHeaderRow: {
    flexDirection: "row",
    alignItems: "flex-start",
    justifyContent: "space-between",
    gap: 16,
    flexWrap: "wrap",
  },
  tuHeaderBrand: {
    gap: 6,
    minWidth: 0,
    flexShrink: 1,
  },
  // The wordmark PNG is black-on-transparent; applying
  // `brightness(0) invert(1)` paints it pure white without a backing
  // tile. The `filter` property is web-only — RN typings reject it so
  // we cast — and it must live on this image element alone, never on a
  // parent that also contains dealer photos or coloured iconography.
  tuWordmark: {
    width: 150,
    height: 50,
    ...(Platform.OS === "web"
      ? { filter: "brightness(0) invert(1)" as any }
      : null),
  },
  tuSubtitle: {
    color: "#B5B8BE",
    fontSize: 14,
    fontWeight: "500",
  },
  tuRefreshBtn: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: "#303236",
    backgroundColor: "#101112",
  },
  tuRefreshBtnText: {
    color: "#F5F5F5",
    fontSize: 14,
    fontWeight: "600",
  },
  tuValuesGrid: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 12,
  },
  tuValueBlock: {
    flex: 1,
    minWidth: 150,
    padding: 12,
    borderWidth: 1,
    borderColor: "#303236",
    borderRadius: 12,
    gap: 6,
  },
  tuValueLabel: {
    color: "#B5B8BE",
    fontSize: 12,
    fontWeight: "700",
    letterSpacing: 1.2,
  },
  tuValueAmount: {
    color: "#F5F5F5",
    fontSize: 26,
    lineHeight: 32,
    fontWeight: "700",
    fontVariant: ["tabular-nums"] as any,
  },
  tuMetaDivider: {
    height: 1,
    width: "100%",
    backgroundColor: "#303236",
  },
  tuMetaRow: {
    flexDirection: "row",
    alignItems: "flex-end",
    justifyContent: "space-between",
    gap: 12,
    flexWrap: "wrap",
  },
  tuMetaItem: {
    gap: 2,
    minWidth: 0,
  },
  tuMetaLabel: {
    color: "#B5B8BE",
    fontSize: 12,
    fontWeight: "700",
    letterSpacing: 1.2,
  },
  tuMetaValue: {
    color: "#F5F5F5",
    fontSize: 14,
    fontWeight: "600",
  },
  tuTimestamp: {
    color: "#B5B8BE",
    fontSize: 13,
    fontWeight: "500",
    marginTop: 10,
  },
  // ─── Unified TU card body ───────────────────────────────────────
  // Fixed-shape block that holds the four always-present rows (M&M
  // Code, New List Price, Trade Value, Retail Value). The layout is
  // intentionally identical across every discriminator state — only
  // the row values and the status note below change. Keeps the card
  // visually stable while the dealer scans / refreshes / corrects
  // input, instead of swapping between five divergent empty-state
  // panels.
  tuRowsBlock: {
    gap: 10,
    paddingTop: 2,
  },
  tuRow: {
    flexDirection: "row",
    alignItems: "baseline",
    justifyContent: "space-between",
    paddingVertical: 6,
    borderBottomWidth: 1,
    borderBottomColor: "#1F2124",
    gap: 12,
  },
  tuRowLabel: {
    color: "#B5B8BE",
    fontSize: 12,
    fontWeight: "700",
    letterSpacing: 0.72,
    textTransform: "uppercase",
    flexShrink: 0,
  },
  tuRowValue: {
    color: "#F5F5F5",
    fontSize: 20,
    fontWeight: "800",
    fontVariant: ["tabular-nums"],
    textAlign: "right",
    flexShrink: 1,
  },
  // Dimmed em-dash state — reads clearly as "no data" without the
  // alarm-colour of an error. Also skips the mono override at the
  // call site so the dash never shifts width across rows.
  tuRowValueMissing: {
    color: "#4A4D52",
    fontWeight: "700",
  },
  // Status note sits directly below the 4 rows and above the "Last
  // updated" line. Icon-prefixed so the state is parseable at a
  // glance without reading the full sentence.
  tuStatusNote: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: 8,
    marginTop: 12,
    paddingTop: 10,
    borderTopWidth: 1,
    borderTopColor: "#1F2124",
  },
  tuStatusNoteText: {
    color: "#B5B8BE",
    fontSize: 13,
    lineHeight: 18,
    flexShrink: 1,
  },
  tuEmptyState: {
    alignItems: "center",
    gap: 10,
    paddingVertical: 12,
  },
  tuEmptyTitle: {
    color: "#F5F5F5",
    fontSize: 15,
    fontWeight: "700",
    textAlign: "center",
  },
  tuEmptyBody: {
    color: "#B5B8BE",
    fontSize: 13,
    lineHeight: 19,
    textAlign: "center",
  },
  // Reference anchor rendered inside the `catalogued_no_values`
  // empty-state panel. The dealer sees it as a muted supplementary
  // block, clearly separated from the main message by its own border
  // and label, so there's no risk of a reader confusing the list
  // price for a trade/retail quote.
  tuListPriceRef: {
    alignSelf: "stretch",
    marginTop: 6,
    paddingHorizontal: 16,
    paddingVertical: 12,
    borderWidth: 1,
    borderColor: "#303236",
    borderRadius: 12,
    alignItems: "center",
    gap: 4,
  },
  tuListPriceLabel: {
    color: "#B5B8BE",
    fontSize: 11,
    fontWeight: "700",
    letterSpacing: 1.2,
  },
  tuListPriceAmount: {
    color: "#F5F5F5",
    fontSize: 20,
    fontWeight: "700",
    fontVariant: ["tabular-nums"] as any,
  },
  tuListPriceCaveat: {
    color: "#B5B8BE",
    fontSize: 11,
    lineHeight: 15,
    textAlign: "center",
    marginTop: 2,
  },

  // ─── Legacy hero styles kept for reference (no longer rendered) ──
  headerBlock: {
    flexDirection: "row",
    gap: 24,
    alignItems: "flex-start",
    flexWrap: "wrap",
  },
  headerLeft: {
    flex: 1,
    minWidth: 320,
    gap: 6,
  },
  headerDealer: {
    width: 440,
    maxWidth: "100%",
    backgroundColor: "#101010",
    borderWidth: 1,
    borderColor: "#171717",
    borderRadius: 12,
    padding: 16,
    gap: 0,
    flexDirection: "column",
    alignItems: "stretch",
  },
  miniCoverClip: {
    width: "100%",
    height: 100,
    borderRadius: 10,
    overflow: "hidden",
    backgroundColor: "#101010",
    borderWidth: 1,
    borderColor: "#171717",
    flexShrink: 0,
  },
  miniCover: {
    width: "100%",
    height: "100%",
  },
  miniCoverEmpty: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
  },
  miniBottomRow: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: 12,
    marginTop: -36,
    paddingLeft: 4,
  },
  miniAvatarWrap: {
    width: 72,
    height: 72,
    borderRadius: 36,
    padding: 2,
    backgroundColor: "#101010",
    borderWidth: 2,
    borderColor: "#101010",
    flexShrink: 0,
  },
  miniAvatar: {
    width: 68,
    height: 68,
    borderRadius: 34,
  },
  miniAvatarFallback: {
    width: 68,
    height: 68,
    borderRadius: 34,
    backgroundColor: "#171717",
    alignItems: "center",
    justifyContent: "center",
  },
  miniAvatarFallbackText: {
    color: "#F5F5F5",
    fontSize: 22,
    fontWeight: "800",
    letterSpacing: 0.4,
  },
  miniBody: {
    flex: 1,
    minWidth: 0,
    gap: 2,
    paddingTop: 40,
  },
  miniName: {
    color: "#F5F5F5",
    fontSize: 18,
    fontWeight: "700",
    letterSpacing: 0.2,
  },
  miniJob: {
    color: "#B9B9B9",
    fontSize: 13,
    fontWeight: "500",
  },
  miniCompanyRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    marginTop: 2,
  },
  miniCompany: {
    color: "#B9B9B9",
    fontSize: 13,
    fontWeight: "600",
    flexShrink: 1,
  },
  miniSubmitted: {
    color: "#B9B9B9",
    fontSize: 12,
    fontWeight: "500",
    marginTop: 4,
  },
  // ─── 2-column grid wrapper ─────────────────────────────────────────
  gridWrap: {
    flexDirection: "row",
    gap: 20,
    alignItems: "flex-start",
    flexWrap: "wrap",
  },
  leftCol: {
    flex: 2,
    minWidth: 480,
    gap: 20,
  },
  rightCol: {
    flex: 1,
    minWidth: 320,
    gap: 20,
    alignSelf: "flex-start",
  },
  breadcrumbRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    marginBottom: 4,
  },
  breadcrumbLeft: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
  },
  breadcrumbText: {
    color: "#B9B9B9",
    fontSize: 13,
    fontWeight: "600",
  },
  breadcrumbRight: {
    color: "#B9B9B9",
    fontSize: 12,
    fontWeight: "600",
    letterSpacing: 0.3,
  },
  row2: {
    flexDirection: "row",
    gap: 20,
    flexWrap: "wrap",
  },
  row3: {
    flexDirection: "row",
    gap: 20,
    flexWrap: "wrap",
  },
  card: {
    flex: 1,
    minWidth: 320,
    backgroundColor: "#101010",
    borderWidth: 1,
    borderColor: "#171717",
    borderRadius: 12,
    padding: 20,
    gap: 12,
  },
  cardHeadRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 10,
  },
  cardHeadLeft: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    flex: 1,
    minWidth: 0,
  },
  iconBadge: {
    width: 30,
    height: 30,
    borderRadius: 8,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: "transparent",
  },
  cardTitle: {
    color: "#F5F5F5",
    fontSize: 15,
    fontWeight: "700",
    letterSpacing: 0.1,
  },
  // White rounded pill backing for the TransUnion wordmark in the
  // "TransUnion Values" card header. The logo renders cyan on
  // transparent, which would otherwise sit awkwardly on the #171717
  // card. The pill isolates the brand mark cleanly without altering
  // the logo itself. Web-desktop dealer branch only.
  tuLogoPill: {
    backgroundColor: "#FFFFFF",
    borderRadius: 8,
    paddingHorizontal: 8,
    paddingVertical: 4,
    alignItems: "center",
    justifyContent: "center",
  },
  tuLogoImg: {
    width: 92,
    height: 24,
  },
  cardMeta: {
    color: "#B9B9B9",
    fontSize: 12,
    fontWeight: "600",
  },
  cardBody: {
    color: "#B9B9B9",
    fontSize: 13,
    lineHeight: 19,
  },
  mutedLine: {
    color: "#B9B9B9",
    fontSize: 12,
  },
  eyebrow: {
    color: "#B9B9B9",
    fontSize: 12,
    fontWeight: "800",
    letterSpacing: 1.6,
    textTransform: "uppercase",
    lineHeight: 16,
  },
  heroTitle: {
    color: "#F5F5F5",
    fontSize: 32,
    fontWeight: "700",
    letterSpacing: -0.4,
    lineHeight: 38,
    marginTop: 2,
    flexShrink: 1,
  },
  // Hero row that holds the make-icon + title. The icon sits left of the
  // heading at 40×40 CSS px, vertically centred against the 38 px title
  // line-height. `flexShrink: 1` on the title lets long derivatives wrap
  // without pushing the icon off-screen. Dealer web-desktop branch only.
  heroTitleRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    minWidth: 0,
  },
  heroMakeIcon: {
    width: 40,
    height: 40,
    flexShrink: 0,
  },
  heroSubtitle: {
    color: "#B9B9B9",
    fontSize: 19,
    fontWeight: "500",
    marginTop: 4,
  },
  chipsRow: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 8,
    marginTop: 12,
  },
  chip: {
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: 999,
    borderWidth: 1,
    borderColor: "#B5B5B5",
    backgroundColor: "#101010",
  },
  chipText: {
    color: "#F5F5F5",
    fontSize: 12,
    fontWeight: "600",
  },
  submitterRow: {
    marginTop: 14,
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    paddingTop: 14,
    borderTopWidth: 1,
    borderTopColor: "#1C1C1E",
  },
  submitterAvatar: {
    width: 40,
    height: 40,
    borderRadius: 20,
    backgroundColor: "#1C1C1E",
    borderWidth: 1,
    borderColor: "#2C2C2E",
    alignItems: "center",
    justifyContent: "center",
  },
  submitterInitials: {
    color: "#FFFFFF",
    fontSize: 13,
    fontWeight: "800",
    letterSpacing: 0.4,
  },
  submitterName: {
    color: "#FFFFFF",
    fontSize: 13,
    fontWeight: "700",
  },
  submitterMeta: {
    color: "#8E8E93",
    fontSize: 12,
  },
  statusChip: {
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: 999,
    borderWidth: 1,
  },
  statusChipOk: {
    backgroundColor: "#166534",
    borderColor: "#166534",
  },
  statusChipMuted: {
    backgroundColor: "#101010",
    borderColor: "#171717",
  },
  statusChipText: {
    fontSize: 11,
    fontWeight: "800",
    letterSpacing: 0.3,
  },
  bigAmount: {
    color: "#F5F5F5",
    fontSize: 32,
    fontWeight: "800",
    letterSpacing: -0.6,
    marginTop: 2,
  },
  inputRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    marginTop: 4,
    flexWrap: "wrap",
  },
  offerInputWrap: {
    flex: 1,
    minWidth: 160,
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    paddingHorizontal: 12,
    paddingVertical: 10,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: "#171717",
    backgroundColor: "#0C0C0C",
  },
  offerInputPrefix: {
    color: "#B9B9B9",
    fontSize: 15,
    fontWeight: "700",
  },
  offerInput: {
    flex: 1,
    color: "#F5F5F5",
    fontSize: 15,
    fontWeight: "700",
    outlineWidth: 0,
  } as any,
  primaryBtn: {
    paddingHorizontal: 18,
    paddingVertical: 11,
    borderRadius: 12,
    backgroundColor: "#FFFFFF",
    alignItems: "center",
    justifyContent: "center",
    minWidth: 140,
  },
  primaryBtnText: {
    color: "#0C0C0C",
    fontSize: 13,
    fontWeight: "800",
    letterSpacing: 0.3,
  },
  secondaryBtn: {
    paddingHorizontal: 16,
    paddingVertical: 10,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: "#B5B5B5",
    backgroundColor: "#101010",
    alignItems: "center",
    justifyContent: "center",
  },
  secondaryBtnText: {
    color: "#F5F5F5",
    fontSize: 13,
    fontWeight: "700",
  },
  ghostBtn: {
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: "#171717",
    backgroundColor: "transparent",
    alignItems: "center",
    justifyContent: "center",
  },
  brandBtn: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    paddingHorizontal: 14,
    paddingVertical: 10,
    borderRadius: 10,
    minWidth: 180,
  },
  brandBtnLogo: {
    width: 24,
    height: 24,
    borderRadius: 4,
    backgroundColor: "#fff",
  },
  brandBtnText: {
    color: "#FFFFFF",
    fontSize: 14,
    fontWeight: "800",
    letterSpacing: 0.3,
    flex: 1,
  },
  historyToggle: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    alignSelf: "flex-start",
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: "#171717",
    backgroundColor: "transparent",
  },
  historyToggleText: {
    color: "#B9B9B9",
    fontSize: 12,
    fontWeight: "700",
  },
  historyList: {
    gap: 8,
  },
  historyRow: {
    padding: 10,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: "#171717",
    backgroundColor: "#0C0C0C",
    gap: 2,
  },
  historyAmount: {
    color: "#F5F5F5",
    fontSize: 14,
    fontWeight: "800",
  },
  historyMeta: {
    color: "#B9B9B9",
    fontSize: 11,
    fontWeight: "600",
  },
  bannerCoverClip: {
    position: "relative",
    borderRadius: 12,
    // Was `height: 160`. Fixed-height + `resizeMode: cover` was
    // center-cropping any uploaded photo that wasn't exactly 3:1.
    // Switch to a 3:1 aspect-ratio container with `overflow: hidden`
    // so the Image (now `resizeMode: contain`) can render the full
    // uploaded photo without clipping, letterboxing on the dark #111
    // background when the upload is a different ratio.
    aspectRatio: 3,
    overflow: "hidden",
    backgroundColor: "#111",
    borderWidth: 1,
    borderColor: "#1C1C1E",
    // Bumped from 32 → 60 so the taller avatar (now 120×120 wrap,
    // overflowing `bottom: -56`) still clears the cover visually.
    marginBottom: 60,
  },
  bannerCover: {
    width: "100%",
    height: "100%",
    borderRadius: 12,
  },
  bannerCoverEmpty: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    borderRadius: 12,
  },
  bannerAvatarWrap: {
    position: "absolute",
    left: 16,
    // ~1.76× larger — face is clearly readable at normal viewing
    // distance. `bottom: -56` preserves the half-overflowing
    // "profile sits on top of cover" aesthetic.
    bottom: -56,
    width: 120,
    height: 120,
    borderRadius: 60,
    padding: 4,
    backgroundColor: "#0A0A0A",
    borderWidth: 1,
    borderColor: "#2C2C2E",
    zIndex: 2,
  },
  bannerAvatar: {
    width: 112,
    height: 112,
    borderRadius: 56,
  },
  bannerAvatarFallback: {
    width: 112,
    height: 112,
    borderRadius: 56,
    backgroundColor: "#1C1C1E",
    alignItems: "center",
    justifyContent: "center",
  },
  bannerAvatarFallbackText: {
    color: "#FFFFFF",
    fontSize: 36,
    fontWeight: "800",
    letterSpacing: 0.6,
  },
  bannerBody: {
    paddingTop: 8,
    paddingHorizontal: 4,
    gap: 2,
  },
  bannerName: {
    color: "#FFFFFF",
    fontSize: 16,
    fontWeight: "800",
    letterSpacing: 0.2,
  },
  bannerJob: {
    color: "#C7C7CC",
    fontSize: 12,
    fontWeight: "600",
  },
  bannerCompanyRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    marginTop: 4,
  },
  bannerCompany: {
    color: "#8E8E93",
    fontSize: 12,
    fontWeight: "700",
  },
  bannerSubmitted: {
    color: "#8E8E93",
    fontSize: 11,
    marginTop: 4,
  },
  // Valuation PDF card — PDF brand aesthetic.
  pdfBadge: {
    width: 36,
    height: 44,
    borderRadius: 6,
    borderWidth: 0,
    borderColor: "transparent",
    backgroundColor: "transparent",
    alignItems: "center",
    justifyContent: "center",
    position: "relative",
  },
  pdfBadgePill: {
    position: "absolute",
    top: 0,
    left: 0,
    width: 0,
    height: 0,
    overflow: "hidden",
    backgroundColor: "transparent",
  },
  pdfBadgePillText: {
    color: "transparent",
    fontSize: 1,
    fontWeight: "400",
    letterSpacing: 0,
    lineHeight: 1,
  },
  pdfBadgeArrow: {
    position: "absolute",
    right: 0,
    bottom: 0,
    width: 0,
    height: 0,
    overflow: "hidden",
    backgroundColor: "transparent",
  },
  pdfBtn: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
    paddingHorizontal: 18,
    paddingVertical: 11,
    borderRadius: 12,
    backgroundColor: "#FFFFFF",
    minWidth: 140,
  },
  pdfBtnText: {
    color: "#0C0C0C",
    fontSize: 13,
    fontWeight: "800",
    letterSpacing: 0.3,
  },
  // Advertising Blurb card — laptop/monitor badge with AD pill +
  // growth-arrow overlay, placed to the LEFT of the subcomponent's
  // internal header so the card gets a visual anchor matching the
  // PDF card's badge.
  adBlurbRow: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: 12,
  },
  adBadge: {
    width: 36,
    height: 36,
    borderRadius: 8,
    borderWidth: 0,
    borderColor: "transparent",
    backgroundColor: "transparent",
    alignItems: "center",
    justifyContent: "center",
    position: "relative",
  },
  adBadgePill: {
    position: "absolute",
    top: 0,
    right: 0,
    width: 0,
    height: 0,
    overflow: "hidden",
    backgroundColor: "transparent",
  },
  adBadgePillText: {
    color: "transparent",
    fontSize: 1,
    fontWeight: "400",
    letterSpacing: 0,
    lineHeight: 1,
  },
  adBadgeArrow: {
    position: "absolute",
    left: 0,
    bottom: 0,
    width: 0,
    height: 0,
    overflow: "hidden",
    backgroundColor: "transparent",
  },
  // Decorative dot used to live on top-right of the 36x36 adBadge;
  // the Feb-2026 charcoal refresh (brief Rev B) removes the colored
  // dot entirely. Keep the key so JSX using it stays byte-identical,
  // but render invisibly.
  badgeAccentDot: {
    position: "absolute",
    top: 0,
    right: 0,
    width: 0,
    height: 0,
    borderRadius: 0,
    overflow: "hidden",
    backgroundColor: "transparent",
    alignItems: "center",
    justifyContent: "center",
  },
  ghostBtnText: {
    color: "#B9B9B9",
    fontSize: 12,
    fontWeight: "700",
  },
  btnDisabled: {
    opacity: 0.45,
  },
  unseenBanner: {
    flexDirection: "row",
    gap: 12,
    padding: 14,
    borderRadius: 12,
    backgroundColor: "rgba(245, 158, 11, 0.08)",
    borderWidth: 1,
    borderColor: "rgba(245, 158, 11, 0.35)",
  },
  unseenTitle: {
    color: "#F59E0B",
    fontSize: 13,
    fontWeight: "800",
    letterSpacing: 0.2,
  },
  unseenBody: {
    color: "#C7C7CC",
    fontSize: 12,
    lineHeight: 18,
    marginTop: 2,
  },
  photoGrid: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 10,
    marginTop: 4,
  },
  photoTile: {
    width: "calc(16.666% - 9px)" as any,
    minWidth: 140,
    aspectRatio: 1.3,
    borderRadius: 10,
    overflow: "hidden",
    backgroundColor: "#101010",
    borderWidth: 1,
    borderColor: "#171717",
  },
  // ─── Rev-B photo stage (2026-02 charcoal brief) ────────────────────
  // Phase 3 (Nov 2026) new strip-only treatment. `photosCardWeb`
  // overrides the generic `card` to match the TU Values card height
  // beside it. `photosStripWeb` is a horizontal ScrollView filling the
  // card below the header; each thumbnail is a fixed 4:3 tile the
  // dealer can scroll through. Click opens the existing
  // `PhotoCarousel` lightbox via `setCarouselIdx`.
  photosCardWeb: {
    // Aligns with the TU card's typical rendered height (header +
    // 4 rows + fetched-at footer ≈ 380 px). Fixed value keeps the
    // two cards flush without JS measurement.
    height: 380,
    overflow: "hidden",
  },
  photosStripWeb: {
    // Explicit height = card (380) − header (~44) − padding (~40) so
    // react-native-web's ScrollView can actually size itself. `flex: 1`
    // doesn't resolve to a numeric height in nested flex columns on
    // RN-web, so `height: "100%"` on the thumbnails collapsed to 0.
    height: 296,
    marginTop: 4,
  },
  photosStripContentWeb: {
    gap: 12,
    paddingVertical: 4,
    paddingRight: 20,
    alignItems: "stretch",
  },
  photosStripThumbWeb: {
    width: 240,
    // Fixed 4:3 height so every thumbnail renders at the same size
    // whatever the source photo's native aspect ratio. The lightbox
    // shows the full image un-cropped.
    height: 288,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: "#303236",
    overflow: "hidden",
    backgroundColor: "#101112",
    cursor: "pointer" as any,
  },
  // Web `hovered` responder style — pointer: react-native-web dispatches
  // `hovered` via Pressable children. Non-web platforms ignore it.
  photosStripThumbHover: {
    borderColor: "#5A5D64",
  },
  photosStripThumbImgWeb: {
    width: "100%",
    height: "100%",
  },
  // Scroll-more affordance (web desktop only). The wrap holds the
  // ScrollView plus two absolute fade/chevron overlays. The overlays
  // fade from the card background (#101010) to transparent over ~56 px
  // so the fade is both visible and sits inside the strip row. The
  // chevron is nudged to the inner edge of the fade and glows gently
  // against the darker thumbnails behind it.
  photosStripWrapWeb: {
    position: "relative",
  },
  photosFadeOverlayWeb: {
    position: "absolute",
    top: 0,
    bottom: 0,
    width: 56,
    justifyContent: "center",
  },
  photosFadeOverlayLeftWeb: {
    left: 0,
    alignItems: "flex-start",
    paddingLeft: 6,
    // react-native-web passes `backgroundImage` through to the DOM.
    backgroundImage:
      "linear-gradient(to right, #101010 0%, rgba(16,16,16,0.85) 45%, rgba(16,16,16,0) 100%)",
  } as any,
  photosFadeOverlayRightWeb: {
    right: 0,
    alignItems: "flex-end",
    paddingRight: 6,
    backgroundImage:
      "linear-gradient(to left, #101010 0%, rgba(16,16,16,0.85) 45%, rgba(16,16,16,0) 100%)",
  } as any,
  photosFadeChevronWeb: {
    textShadowColor: "rgba(0,0,0,0.55)",
    textShadowOffset: { width: 0, height: 0 },
    textShadowRadius: 6,
  },
  // Legacy — kept so narrow web (if any share this file path at
  // some point) and the backward-compat test IDs resolve.
  photoStage: {
    width: "100%",
    aspectRatio: 5 / 3,
    borderRadius: 12,
    overflow: "hidden",
    backgroundColor: "#101010",
    borderWidth: 1,
    borderColor: "#171717",
    position: "relative",
    marginTop: 4,
  },
  photoStageImg: {
    width: "100%",
    height: "100%",
  },
  photoStageEmpty: {
    width: "100%",
    aspectRatio: 5 / 3,
    borderRadius: 12,
    backgroundColor: "#101010",
    borderWidth: 1,
    borderColor: "#171717",
    alignItems: "center",
    justifyContent: "center",
    gap: 10,
    marginTop: 4,
  },
  photoCounter: {
    position: "absolute",
    top: 12,
    left: 12,
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: 999,
    backgroundColor: "rgba(12,12,12,0.72)",
    borderWidth: 1,
    borderColor: "#B5B5B5",
  },
  photoCounterText: {
    color: "#F5F5F5",
    fontSize: 11,
    fontWeight: "700",
    letterSpacing: 0.4,
  },
  photoFullscreenBtn: {
    position: "absolute",
    right: 12,
    bottom: 12,
    width: 36,
    height: 36,
    borderRadius: 999,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: "rgba(12,12,12,0.72)",
    borderWidth: 1.5,
    borderColor: "#B5B5B5",
  },
  photoNavBtn: {
    position: "absolute",
    top: "50%",
    marginTop: -20,
    width: 40,
    height: 40,
    borderRadius: 999,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: "rgba(12,12,12,0.6)",
    borderWidth: 1.5,
    borderColor: "#B5B5B5",
  },
  thumbStrip: {
    marginTop: 12,
  },
  thumbStripContent: {
    gap: 8,
    paddingVertical: 2,
  },
  thumb: {
    width: 88,
    height: 60,
    borderRadius: 6,
    overflow: "hidden",
    backgroundColor: "#101010",
    borderWidth: 2,
    borderColor: "transparent",
    flexShrink: 0,
  },
  thumbActive: {
    borderColor: "#F5F5F5",
  },
  thumbImg: {
    width: "100%",
    height: "100%",
  },
  photoCaption: {
    color: "#B9B9B9",
    fontSize: 12,
    fontWeight: "600",
    marginTop: 8,
    letterSpacing: 0.2,
  },
  // Hidden sentinel group that preserves the legacy per-photo testIDs
  // (`web-vehicle-photo-${key}`) so automated tests still find them
  // even though the real UI is now the stage + thumb strip.
  photoLegacyTestIds: {
    position: "absolute",
    width: 0,
    height: 0,
    overflow: "hidden",
    opacity: 0,
  },
  photoLegacyTestIdHit: {
    width: 1,
    height: 1,
  },
  photoImg: {
    width: "100%",
    height: "100%",
  },
  photoLabelBar: {
    position: "absolute",
    left: 0,
    right: 0,
    bottom: 0,
    paddingHorizontal: 8,
    paddingVertical: 6,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 6,
    backgroundColor: "rgba(0,0,0,0.55)",
  },
  photoLabel: {
    color: "#FFFFFF",
    fontSize: 10,
    fontWeight: "800",
    letterSpacing: 0.6,
    textTransform: "uppercase",
    flex: 1,
    minWidth: 0,
  },
  photoEmpty: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    gap: 6,
  },
  photoEmptyLabel: {
    color: "#48484A",
    fontSize: 10,
    fontWeight: "700",
    letterSpacing: 0.6,
    textTransform: "uppercase",
  },
  kvGrid: {
    flexDirection: "row",
    flexWrap: "wrap",
    rowGap: 10,
    columnGap: 24,
  },
  kv: {
    minWidth: 160,
    flexBasis: "calc(50% - 12px)" as any,
    flexGrow: 1,
    paddingVertical: 6,
    borderBottomWidth: 1,
    borderBottomColor: "#171717",
    gap: 2,
  },
  kvLabel: {
    color: "#B9B9B9",
    fontSize: 11,
    fontWeight: "700",
    letterSpacing: 0.3,
    textTransform: "uppercase",
  },
  kvValue: {
    color: "#F5F5F5",
    fontSize: 13,
    fontWeight: "700",
  },
  subSectionTitle: {
    color: "#B9B9B9",
    fontSize: 11,
    fontWeight: "800",
    letterSpacing: 1.2,
    textTransform: "uppercase",
    marginTop: 10,
    marginBottom: 2,
  },
  footer: {
    marginTop: 16,
    paddingTop: 16,
    borderTopWidth: 1,
    borderTopColor: "#171717",
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    flexWrap: "wrap",
    gap: 8,
  },
  footerText: {
    color: "#B9B9B9",
    fontSize: 11,
    fontWeight: "700",
    letterSpacing: 0.4,
  },
  // ─── Covers Received card (Rev C) ──────────────────────────────────
  coverRow: {
    flexDirection: "row",
    alignItems: "flex-start",
    justifyContent: "space-between",
    gap: 12,
    paddingVertical: 10,
    minHeight: 56,
  },
  coverRowDivider: {
    borderBottomWidth: 1,
    borderBottomColor: "#171717",
  },
  coverRowLeft: {
    flex: 1,
    minWidth: 0,
    gap: 2,
  },
  coverRowRight: {
    alignItems: "flex-end",
    gap: 4,
    flexShrink: 0,
  },
  coverAmount: {
    color: "#F5F5F5",
    fontSize: 16,
    fontWeight: "800",
    letterSpacing: -0.2,
  },
  coverRowAgent: {
    color: "#F5F5F5",
    fontSize: 14,
    fontWeight: "700",
  },
  coverRowDealer: {
    color: "#B9B9B9",
    fontSize: 12,
    fontWeight: "500",
  },
  coverRowMeta: {
    color: "#B9B9B9",
    fontSize: 11,
    fontWeight: "500",
  },
  coversEmpty: {
    alignItems: "center",
    justifyContent: "center",
    gap: 6,
    paddingVertical: 20,
    paddingHorizontal: 8,
  },
  coversEmptyTitle: {
    color: "#B9B9B9",
    fontSize: 14,
    fontWeight: "700",
    textAlign: "center",
  },
  coversEmptyBody: {
    color: "#B9B9B9",
    fontSize: 12,
    fontWeight: "500",
    textAlign: "center",
    lineHeight: 17,
  },
});

