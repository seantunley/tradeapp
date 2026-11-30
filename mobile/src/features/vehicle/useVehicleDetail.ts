import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ScrollView, Platform, Alert, LayoutAnimation, Keyboard, useWindowDimensions } from "react-native";
import { useLocalSearchParams, useRouter, useFocusEffect } from "expo-router";
import * as WebBrowser from "expo-web-browser";
import * as FileSystem from "expo-file-system/legacy";
import * as Sharing from "expo-sharing";
import type { Submission, DealInfo, ReportOrder } from "@/src/types/vehicle";
import { PHOTO_ORDER } from "@/src/types/vehicle";
import { makeStyles } from "@/src/styles/vehicleDetail";
import { evaluateResubmitState, buildResubmitConfirmMessage } from "@/src/components/vehicle/EditResubmitCard";
import { useThemeColors } from "@/src/theme/ThemeContext";
import { apiFetch } from "@/src/api";
import { storage } from "@/src/utils/storage";
import { TOKEN_KEY } from "@/src/api";
import { useAuth } from "@/src/context/AuthContext";
import { CarouselPhoto } from "@/src/components/PhotoCarousel";
import { type LiveListingsBrand } from "@/src/components/vehicle/modals/LiveListingsModal";
import { formatZAR, parseRand } from "@/src/utils/format";
import { resolvePhoto, confirmAsync } from "@/src/utils/vehicle-detail";
import { SCAN_BUFFER_KEY, SCAN_PARSED_KEY, SCAN_PHOTO_KEY } from "@/src/features/vehicle/constants";

export // -------- TU Values (Phase B) --------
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

export // Kredo VIN accident history (admin-only)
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

export type KredoHistory = {
    result: { claim_count: number; claims: KredoClaim[] };
    cached_at: string | null;
    source: "kredo" | "cache";
  };

export // Cover Offers received on this submission (from Pricing Agents).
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

export // Tri-state outcome CHOICES held locally until the user hits Save.
  // "pending" is the default; "yes"/"no" are set when the user taps a
  // pill. Persisted state (`sub.deal.done`) only changes on save.
  type OutcomeChoice = "pending" | "yes" | "no";

export // Kredo CarTrust PDF (async report, order + webhook + Cloudinary hosted)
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

// Live comma-thousands formatter for numeric money inputs. Given any
// user-typed string, strip out everything except digits + optional
// decimal, then re-insert commas every three digits from the right so
// the value on screen reads "1,234,500" as they type. Empty input
// returns "" so the placeholder can show through.
function formatMoneyString(raw: string): string {
  const cleaned = (raw || "").replace(/[^0-9.]/g, "");
  if (!cleaned) return "";
  // Preserve a trailing "." while the user is mid-typing decimals.
  const [intPart, ...rest] = cleaned.split(".");
  const withCommas = intPart.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  return rest.length ? `${withCommas}.${rest.join("")}` : withCommas;
}

/** State, data loading and every handler of the VehicleDetail screen, returned as one view model. */
export function useVehicleDetail() {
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
  }, [sub?.id, (sub as any)?.tu_values_fetched_at, (sub as any)?.vin, _tuFromSub, fetchTuValues]);

 // eslint-disable-line react-hooks/exhaustive-deps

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

  const [kredoHistory, setKredoHistory] = useState<KredoHistory | null>(null);

  const [kredoLoading, setKredoLoading] = useState(false);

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
    identityDraft,
    setIdentityDraft,
    identitySaving,
    setIdentitySaving,
    identityError,
    setIdentityError,
    canEditIdentity,
    _normIdentityInput,
    _identityValid,
    saveIdentityField,
    _formatTuMoney,
    _formatTuFetchedAt,
    bimmerSpec,
    bimmerLoading,
    setBimmerLoading,
    isBimmerSupported,
    isPorscheSupported,
    isFerrariSupported,
    isLandroverSupported,
    isMbSupported,
    isOutvinSupported,
    outvinReportLabel,
    fetchBimmerSpec,
    declineModal,
    setDeclineModal,
    declineNote,
    setDeclineNote,
    declining,
    setDeclining,
    kredoHistory,
    setKredoHistory,
    kredoLoading,
    setKredoLoading,
    coverOffers,
    setCoverOffers,
    coverOffersOpen,
    setCoverOffersOpen,
    priceHistoryOpen,
    setPriceHistoryOpen,
    coverMeta,
    setCoverMeta,
    placingCover,
    setPlacingCover,
    decliningCover,
    setDecliningCover,
    coverPriceInput,
    setCoverPriceInput,
    dealSaving,
    setDealSaving,
    dealDoneChoice,
    setDealDoneChoice,
    dealSoldChoice,
    setDealSoldChoice,
    dealPurchaseInput,
    setDealPurchaseInput,
    dealReconInput,
    setDealReconInput,
    dealSaleInput,
    setDealSaleInput,
    dealOfferInput,
    setDealOfferInput,
    dealerOfferHistoryOpen,
    setDealerOfferHistoryOpen,
    dealPdfDownloading,
    setDealPdfDownloading,
    assignSuppliersOpen,
    setAssignSuppliersOpen,
    dealDoneOptimistic,
    setDealDoneOptimistic,
    liveListingsOpen,
    setLiveListingsOpen,
    liveListingsBrand,
    setLiveListingsBrand,
    parseMoneyInput,
    formatMoneyString,
    fmtZar,
    patchDeal,
    setDealOutcomeOptimistic,
    choiceToApi,
    dealFinancialsDirty,
    saveDealFinancials,
    handleDownloadProfitPdf,
    scrollRef,
    kbHeight,
    setKbHeight,
    cartrust,
    setCartrust,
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
    loadCartrustStatus,
    loadCoverOffers,
    loadCoverMeta,
    orderCartrust,
    openCartrust,
    carouselPhotos,
    averageRating,
    handleOfferPrice,
    handleDeclineOffer,
    handleMarketAnalysis,
    handleTyreEstimate,
    loadingInsights,
    setLoadingInsights,
    tyreCollapsed,
    setTyreCollapsed,
    insightsCollapsed,
    setInsightsCollapsed,
    loadingAdBlurb,
    setLoadingAdBlurb,
    adBlurbCollapsed,
    setAdBlurbCollapsed,
    handleFetchInsights,
    handleFetchAdBlurb,
    adBlurbAutoTriggered,
    REPORT_CATALOG,
    orderedReportTypes,
    submitReportOrder,
    handleDownloadPdf,
    downloadingRecon,
    setDownloadingRecon,
    handleDownloadReconditioningPdf,
    refreshSubmission,
    handleEditResubmit,
    handleOpenReportPdf,
    handleDelete,
  };
}

export type VehicleDetailVM = ReturnType<typeof useVehicleDetail>;

/** Values derived once the screen has its data (`sub` is present). */
export function deriveVehicleDetailView(vm: VehicleDetailVM & { sub: NonNullable<VehicleDetailVM["sub"]> }) {
  const {
    sub,
    dealDoneOptimistic,
    isAdmin,
    isOwningDealer,
    user,
    parseMoneyInput,
    dealOfferInput,
  } = vm;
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
  return { ...vm, rawDealDone, effectiveDealDone , dealerOfferAmount, dealerOfferAt, canEditDealerOffer, parsedDealerOffer, dealerOfferDirty };
}

export type VehicleDetailView = ReturnType<typeof deriveVehicleDetailView>;
