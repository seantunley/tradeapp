import type { CoverOffer } from "@/src/features/admin-dashboard/cockpitTypes";
import { useCallback, useEffect, useMemo, useState } from "react";
import { useWindowDimensions, Animated, Platform } from "react-native";
import { useThemeColors, useThemeMode } from "@/src/theme/ThemeContext";
import { apiFetch } from "@/src/api";
import { CarouselPhoto } from "@/src/components/PhotoCarousel";
import { resolvePhoto } from "@/src/utils/vehicle-detail";
import { type Submission, type SubmissionFull, type Bucket, type CockpitView } from "@/src/features/admin-dashboard/types";
import { PHOTO_ORDER } from "@/src/features/admin-dashboard/helpers";
import { makeStyles } from "@/src/features/admin-dashboard/styles";
import { useCockpitColors } from "@/src/theme/cockpit";

/** Which cockpit section is showing. Owned by the admin shell (its sidebar) when given; otherwise kept here. */
export type CockpitNav = { view: CockpitView; setView: (view: CockpitView) => void };

/** Admin cockpit state: the submissions list, the selected submission and VIN history. */
export function useAdminDashboardData(nav?: CockpitNav) {
  const colors = useCockpitColors();
  const themeMode = useThemeMode();
  const styles = useMemo(() => makeStyles(colors), [colors]);
  const { width } = useWindowDimensions();
  // Batch B.5: wide-web guard for the 65/35 right-pane grid.
  const isWideGrid = Platform.OS === "web" && width >= 1024;
  const [ownView, setOwnView] = useState<CockpitView>("home");
  const view = nav?.view ?? ownView;
  const setView = nav?.setView ?? setOwnView;
  const [subs, setSubs] = useState<Submission[]>([]);
  const [counts, setCounts] = useState<Record<Bucket, number>>({ incoming: 0, priced: 0, archived: 0 });
  // Public leads Pending count. Rendered inside the same "Incoming"
  // lighthouse tile on the cockpit home so an admin can't miss a
  // fresh public submission that's still awaiting a price. Kept in a
  // separate state (rather than merged into `counts.incoming`)
  // because the two lists are stored in different collections and
  // travel through independent pricing workflows — surfacing them
  // separately in the UI mirrors that.
  const [publicPendingCount, setPublicPendingCount] = useState<number>(0);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [selected, setSelected] = useState<SubmissionFull | null>(null);
  // ---- VIN history compare state ------------------------------------------
  // Fires whenever a submission is loaded and populates with sibling
  // submissions for the same VIN. Used to auto-pop a compare modal on
  // first view + to power the persistent "Compare Previous (N)" chip.
  const [vinMatches, setVinMatches] = useState<any[]>([]);
  const [vinCompareOpen, setVinCompareOpen] = useState(false);
  // Guard so the auto-open only fires ONCE per submission-id per admin session.
  const [vinAutoOpenedFor, setVinAutoOpenedFor] = useState<Set<string>>(new Set());
  // Pulsing animation for the "Compare Previous" banner. A gentle
  // scale + opacity loop draws the admin's eye without being noisy.
  // Uses useNativeDriver: false because opacity on Web with the
  // native driver has occasional glitches under React Native Web.
  const vinPulseScale = useState(() => new Animated.Value(1))[0];
  const vinPulseOpacity = useState(() => new Animated.Value(1))[0];
  useEffect(() => {
    if (vinMatches.length === 0) return;
    const scaleLoop = Animated.loop(
      Animated.sequence([
        Animated.timing(vinPulseScale, {
          toValue: 1.03,
          duration: 700,
          useNativeDriver: false,
        }),
        Animated.timing(vinPulseScale, {
          toValue: 1.0,
          duration: 700,
          useNativeDriver: false,
        }),
      ]),
    );
    const opacityLoop = Animated.loop(
      Animated.sequence([
        Animated.timing(vinPulseOpacity, {
          toValue: 0.78,
          duration: 700,
          useNativeDriver: false,
        }),
        Animated.timing(vinPulseOpacity, {
          toValue: 1,
          duration: 700,
          useNativeDriver: false,
        }),
      ]),
    );
    scaleLoop.start();
    opacityLoop.start();
    return () => {
      scaleLoop.stop();
      opacityLoop.stop();
    };
  }, [vinMatches.length, vinPulseScale, vinPulseOpacity]);
  // Pulsing animation for the INCOMING stat card on the Home screen.
  // Fires only while there is at least one submission in the incoming
  // bucket, so the admin's eye is drawn to pending work as soon as
  // they land on the cockpit. Border-color + shadow modulate together.
  const incomingPulse = useState(() => new Animated.Value(0))[0];
  const incomingSweep = useState(() => new Animated.Value(0))[0];
  // Intermittent horizontal wobble — see the attention-effect
  // useEffect below for the full choreography.
  const incomingWobble = useState(() => new Animated.Value(0))[0];
  const [loading, setLoading] = useState(true);
  const [bucket, setBucket] = useState<Bucket>("incoming");
  const [search, setSearch] = useState("");
  const [priceInput, setPriceInput] = useState("");
  const [notesInput, setNotesInput] = useState("");
  const [priceSubmitting, setPriceSubmitting] = useState(false);
  // Update-price modal state — kept separate from the initial-offer
  // input so the two flows don't step on each other. The modal enforces
  // a mandatory rationale comment which is logged into `price_history`.
  const [priceUpdateOpen, setPriceUpdateOpen] = useState(false);
  const [priceUpdateInput, setPriceUpdateInput] = useState("");
  const [priceUpdateComment, setPriceUpdateComment] = useState("");
  const [priceUpdateNotes, setPriceUpdateNotes] = useState("");
  const [analysing, setAnalysing] = useState(false);
  const [estimatingTyres, setEstimatingTyres] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [carouselIdx, setCarouselIdx] = useState<number | null>(null);
  const [conditionInfoOpen, setConditionInfoOpen] = useState(false);
  const [coverOffers, setCoverOffers] = useState<CoverOffer[]>([]);
  useEffect(() => {
    if (!selectedId) {
      setCoverOffers([]);
      return;
    }
    let cancelled = false;
    (async () => {
      try {
        const r = await apiFetch(`/api/submissions/${selectedId}/covers`);
        if (!cancelled) setCoverOffers((r?.covers as CoverOffer[]) || []);
      } catch {
        if (!cancelled) setCoverOffers([]);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [selectedId]);
  const loadList = useCallback(async () => {
    try {
      const data = await apiFetch("/api/admin/submissions");
      const items: Submission[] = data.submissions || [];
      setSubs(items);
      if (data.counts) {
        setCounts(data.counts);
      } else {
        const c: Record<Bucket, number> = { incoming: 0, priced: 0, archived: 0 };
        items.forEach((s) => {
          const b = (s.bucket || (s.status === "priced" || s.status === "declined" ? "priced" : "incoming")) as Bucket;
          c[b] = (c[b] || 0) + 1;
        });
        setCounts(c);
      }
    } catch (e) {
      console.log(e);
    } finally {
      setLoading(false);
    }
    // Public leads piggy-back fetch intentionally removed —
    // the /get-valuation flow is retired from the UI. Keep
    // `publicPendingCount` at its initial 0 so the breakdown
    // UI falls through to the dealer-only "N submissions need
    // pricing" branch.
  }, []);
  const loadSelected = useCallback(async () => {
    if (!selectedId) {
      setSelected(null);
      setVinMatches([]);
      return;
    }
    try {
      const data = await apiFetch(`/api/submissions/${selectedId}`);
      setSelected(data.submission);
      setPriceInput(data.submission.price ? String(data.submission.price) : "");
      setNotesInput(data.submission.price_notes || "");

      // Fetch previous VIN matches in parallel (best-effort — this
      // should never block the main detail view).
      try {
        const vinData = await apiFetch(
          `/api/admin/submissions/${selectedId}/vin-history`
        );
        const matches = (vinData?.matches || []) as any[];
        setVinMatches(matches);
        // Auto-open the compare modal the FIRST time an admin sees
        // this submission and there's at least one prior match. Guard
        // via `vinAutoOpenedFor` so we don't re-pop it every time the
        // user navigates back to the same file within this session.
        if (matches.length > 0 && !vinAutoOpenedFor.has(selectedId)) {
          setVinCompareOpen(true);
          setVinAutoOpenedFor((prev) => new Set(prev).add(selectedId));
        }
      } catch (vinErr) {
        // Non-fatal — just skip the compare feature for this file.
        console.log("vin-history fetch failed:", vinErr);
        setVinMatches([]);
      }
    } catch (e) {
      console.log(e);
    }
  }, [selectedId, vinAutoOpenedFor]);
  useEffect(() => {
    loadList();
  }, [loadList]);
  useEffect(() => {
    loadSelected();
  }, [loadSelected]);
  const carouselPhotos: CarouselPhoto[] = useMemo(() => {
    if (!selected) return [];
    const main = PHOTO_ORDER.map((p) => ({
      uri: resolvePhoto(selected.photos, p.key, p.fallback),
      label: p.label,
    })).filter((p) => !!p.uri);
    const reconPhotos: CarouselPhoto[] = (selected.reconditioning_items || []).flatMap((r: any) => {
      const label = r?.category || r?.label || "Recon";
      const list: string[] = Array.isArray(r?.photos) && r.photos.length > 0
        ? r.photos.filter((x: any) => typeof x === "string" && x)
        : r?.photo
          ? [r.photo]
          : [];
      return list.map((uri) => ({ uri, label: `Recon · ${label}` }));
    });
    return [...main, ...reconPhotos];
  }, [selected]);
  const averageRating = useMemo(() => {
    if (!selected) return null;
    // Weighted overall condition: Mechanical 30% · Cosmetic 25% · Interior 25% · General 20%.
    const m = selected.mechanical_condition;
    const c = selected.cosmetic_condition;
    const i = selected.interior_condition;
    const h = selected.history_condition;
    if ([m, c, i, h].every((x) => typeof x === "number" && x > 0)) {
      return (m as number) * 0.3 + (c as number) * 0.25 + (i as number) * 0.25 + (h as number) * 0.2;
    }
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
    const legacy = [
      selected.exterior_condition,
      selected.interior_condition,
      selected.tyre_condition,
    ].filter((x): x is number => typeof x === "number" && x > 0);
    if (legacy.length === 0) return null;
    return legacy.reduce((a, b) => a + b, 0) / legacy.length;
  }, [selected]);
  const filtered = subs.filter((s) => {
    const b = (s.bucket || (s.status === "priced" || s.status === "declined" ? "priced" : "incoming")) as Bucket;
    if (b !== bucket) return false;
    if (search) {
      const q = search.toLowerCase();
      const hay = `${s.reference ?? ""} ${s.make_name} ${s.model_name} ${s.derivative_name} ${
        s.dealer_name ?? ""
      } ${s.company_name ?? ""}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });

  return {
    colors,
    themeMode,
    styles,
    width,
    isWideGrid,
    view,
    setView,
    subs,
    setSubs,
    counts,
    setCounts,
    publicPendingCount,
    setPublicPendingCount,
    selectedId,
    setSelectedId,
    selected,
    setSelected,
    vinMatches,
    setVinMatches,
    vinCompareOpen,
    setVinCompareOpen,
    vinAutoOpenedFor,
    setVinAutoOpenedFor,
    vinPulseScale,
    vinPulseOpacity,
    incomingPulse,
    incomingSweep,
    incomingWobble,
    loading,
    setLoading,
    bucket,
    setBucket,
    search,
    setSearch,
    priceInput,
    setPriceInput,
    notesInput,
    setNotesInput,
    priceSubmitting,
    setPriceSubmitting,
    priceUpdateOpen,
    setPriceUpdateOpen,
    priceUpdateInput,
    setPriceUpdateInput,
    priceUpdateComment,
    setPriceUpdateComment,
    priceUpdateNotes,
    setPriceUpdateNotes,
    analysing,
    setAnalysing,
    estimatingTyres,
    setEstimatingTyres,
    deleting,
    setDeleting,
    carouselIdx,
    setCarouselIdx,
    conditionInfoOpen,
    setConditionInfoOpen,
    coverOffers,
    setCoverOffers,
    loadList,
    loadSelected,
    carouselPhotos,
    averageRating,
    filtered,
  };
}
