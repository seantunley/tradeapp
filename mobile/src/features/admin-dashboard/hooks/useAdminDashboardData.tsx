import type { CoverOffer } from "@/src/features/admin-dashboard/cockpitTypes";
import { useCallback, useEffect, useMemo, useState, useRef } from "react";
import { adminVehicleRequests, mergeAdminVehicle } from "./adminVehicleRequests";
import { useLoadOnOpen } from "@/src/hooks/useLoadOnOpen";
import { useWindowDimensions, Animated, Platform } from "react-native";
import { useThemeColors, useThemeMode } from "@/src/theme/ThemeContext";
import { apiFetch } from "@/src/api";
import { CarouselPhoto } from "@/src/components/PhotoCarousel";
import { resolvePhoto } from "@/src/utils/vehicle-detail";
import { type Submission, type SubmissionFull, type Bucket, type CockpitView } from "@/src/features/admin-dashboard/types";
import { PHOTO_ORDER } from "@/src/features/admin-dashboard/helpers";
import { makeStyles } from "@/src/features/admin-dashboard/styles";
import { type ListPage, useListPages } from "@/src/redesign/submissions/useListPages";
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
  const [first, setFirst] = useState<ListPage<Submission> | null>(null);
  const [listError, setListError] = useState(false);
  const [revision, setRevision] = useState(0);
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
  const selection = useMemo(() => ({ id: selectedId }), [selectedId]);
  const activeSelection = useRef(selection);
  useEffect(() => { activeSelection.current = selection; }, [selection]);
  const [record, setRecord] = useState<{ key: typeof selection; value: SubmissionFull | null } | null>(null);
  const [media, setMedia] = useState<{ key: typeof selection; value: any } | null>(null);
  const selected = useMemo(() => record?.key === selection && record.value
    ? mergeAdminVehicle(record.value, media?.key === selection ? media.value : null) : null, [record, media, selection]);
  // Existing action handlers can update a car, but a late action cannot replace another selection.
  const setSelected = useCallback((value: SubmissionFull | null) => {
    if (activeSelection.current === selection) setRecord({ key: selection, value });
  }, [selection]);
  // ---- VIN history compare state ------------------------------------------
  // Fires whenever a submission is loaded and populates with sibling
  // submissions for the same VIN. Used to auto-pop a compare modal on
  // first view + to power the persistent "Compare Previous (N)" chip.
  const [vinState, setVinState] = useState<{ key: typeof selection; value: any[] } | null>(null);
  const vinMatches = vinState?.key === selection ? vinState.value : [];
  const setVinMatches = useCallback((value: any[]) => {
    if (activeSelection.current === selection) setVinState({ key: selection, value });
  }, [selection]);
  const [compareSelection, setCompareSelection] = useState<typeof selection | null>(null);
  const vinCompareOpen = !!selected && compareSelection === selection && vinMatches.length > 0;
  const setVinCompareOpen = useCallback((open: boolean) => setCompareSelection(open ? selection : null), [selection]);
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
  const [bucket, setBucket] = useState<Bucket>("incoming");
  const [search, setSearch] = useState("");
  const [analysing, setAnalysing] = useState(false);
  const [estimatingTyres, setEstimatingTyres] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [carouselIdx, setCarouselIdx] = useState<number | null>(null);
  const [conditionInfoOpen, setConditionInfoOpen] = useState(false);
  const [coverOffers, setCoverOffers] = useState<CoverOffer[]>([]);
  const coversRequest = useCallback(async () => {
    if (!selectedId) return [] as CoverOffer[];
    try {
      return ((await apiFetch(`/api/submissions/${selectedId}/covers`))?.covers as CoverOffer[]) || [];
    } catch {
      return [] as CoverOffer[];
    }
  }, [selectedId]);
  useLoadOnOpen(coversRequest, { apply: setCoverOffers });
  // Search covers the entire bucket, including cars outside the pages already fetched.
  const queue = view === "submissions";
  const listPath = queue ? `/api/admin/submissions?bucket=${bucket}${search ? "" : "&limit=40"}`
    : "/api/admin/submissions?bucket=incoming&limit=4&recent=1";
  const listQuery = useMemo(() => ({ path: listPath, revision }), [listPath, revision]);
  const listRequest = useCallback(() => apiFetch(listQuery.path), [listQuery]);
  const applyList = useCallback((data: any) => {
    const items: Submission[] = data.submissions || [];
    setFirst({ path: listPath, rows: items, next: queue && !search ? data.next_offset ?? null : null });
    setListError(false);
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
  }, [listPath, queue, search]);
  const listOpening = useLoadOnOpen(listRequest, { apply: applyList, fail: () => {
    setFirst(null);
    setListError(true);
  } });
  const loadList = useCallback(() => setRevision(previous => previous + 1), []);
  const pages = useListPages(first?.path === listPath && !listOpening ? first : null, loadList);
  const subs = pages.rows;
  const loading = listOpening;
  // Open the core record independently of photos and VIN matches. Each answer belongs to the selection
  // object (A -> B -> A creates a new one), and useLoadOnOpen drops responses from abandoned requests.
  const requests = useMemo(() => adminVehicleRequests(selection.id), [selection]);
  const applySelected = useCallback((value: SubmissionFull | null) => {
    if (activeSelection.current === selection) setRecord({ key: selection, value });
  }, [selection]);
  const applyMedia = useCallback((value: any) => {
    if (activeSelection.current === selection) setMedia({ key: selection, value });
  }, [selection]);
  const applyVin = useCallback((matches: any[]) => {
    if (activeSelection.current !== selection) return;
    setVinMatches(matches);
    if (selection.id && matches.length && !vinAutoOpenedFor.has(selection.id)) {
      setVinCompareOpen(true);
      setVinAutoOpenedFor((prev) => new Set(prev).add(selection.id as string));
    }
  }, [selection, setVinMatches, setVinCompareOpen, vinAutoOpenedFor]);
  const recordOpening = useLoadOnOpen(requests.record, { apply: applySelected, fail: (e) => console.log(e) });
  useLoadOnOpen(requests.media, { apply: applyMedia, fail: (e) => console.log(e) });
  useLoadOnOpen(requests.vin, { apply: applyVin, fail: (e) => console.log(e) });
  const loadSelected = useCallback(async () => {
    await Promise.all([
      requests.record().then(applySelected),
      requests.media().then(applyMedia),
      requests.vin().then(applyVin),
    ]).catch((e) => console.log(e));
  }, [requests, applySelected, applyMedia, applyVin]);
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
  const matching = (items: Submission[]) => items.filter(s => {
    const actual = s.bucket || (s.status === "priced" || s.status === "declined" ? "priced" : "incoming");
    if (actual !== bucket) return false;
    const hay = [s.reference, s.make_name, s.model_name, s.derivative_name, s.dealer_name, s.company_name].join(" ");
    return !search || hay.toLowerCase().includes(search.toLowerCase());
  });
  const filtered = matching(subs);
  const exportRows = async (generation: number) => {
    const result = await apiFetch(`/api/admin/submissions?bucket=${bucket}&omit_images=1`, { generation });
    return matching(result.submissions);
  };

  return {
    colors,
    themeMode,
    styles,
    width,
    isWideGrid,
    view,
    setView,
    subs,
    pages,
    listError: listError || pages.denied,
    exportRows,
    counts,
    setCounts,
    publicPendingCount,
    setPublicPendingCount,
    selectedId,
    selectionLoading: !!selectedId && recordOpening && !selected,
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
    bucket,
    setBucket,
    search,
    setSearch,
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
