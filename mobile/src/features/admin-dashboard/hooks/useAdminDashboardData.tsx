import type { CoverOffer } from "@/src/features/admin-dashboard/cockpitTypes";
import type { CoverBook, CoverCounts } from "@/src/features/admin-dashboard/sections/car/model";
import { useCallback, useEffect, useMemo, useState, useRef } from "react";
import { adminVehicleRequests, mergeAdminVehicle } from "./adminVehicleRequests";
import { useLoadOnOpen } from "@/src/hooks/useLoadOnOpen";
import { useWindowDimensions, Animated, Platform } from "react-native";
import { useThemeColors, useThemeMode } from "@/src/theme/ThemeContext";
import { apiFetch } from "@/src/api";
import { type Submission, type SubmissionFull, type Bucket, type CockpitView } from "@/src/features/admin-dashboard/types";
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
  // ---- Earlier valuations of the same VIN -----------------------------------
  // Loaded with the car; the compare card on the car page opens only when the admin asks (#1126), and closing it
  // keeps the car open.
  const [vinState, setVinState] = useState<{ key: typeof selection; value: any[] } | null>(null);
  const vinMatches = vinState?.key === selection ? vinState.value : [];
  const setVinMatches = useCallback((value: any[]) => {
    if (activeSelection.current === selection) setVinState({ key: selection, value });
  }, [selection]);
  const [compareSelection, setCompareSelection] = useState<typeof selection | null>(null);
  const vinCompareOpen = !!selected && compareSelection === selection && vinMatches.length > 0;
  const setVinCompareOpen = useCallback((open: boolean) => setCompareSelection(open ? selection : null), [selection]);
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
  // The open car's covers, kept per car with their state: loading, failed (with a retry) or ready, and the server's
  // counts of the whole book (the list holds at most 100 rows) (#1126 review).
  const [coverRead, setCoverRead] = useState<{ key: string; rows: CoverOffer[]; counts: CoverCounts | null; failed: boolean } | null>(null);
  const [coverRound, setCoverRound] = useState(0);
  const coversRequest = useCallback(async () => {
    if (!selectedId) return null;
    const r = await apiFetch(`/api/submissions/${selectedId}/covers`);
    return { key: selectedId, rows: (r?.covers as CoverOffer[]) || [], counts: (r?.counts as CoverCounts) ?? null, failed: false };
  }, [selectedId, coverRound]); // eslint-disable-line react-hooks/exhaustive-deps -- `coverRound` reads again
  useLoadOnOpen(coversRequest, {
    apply: (r) => { if (r) setCoverRead(r); },
    fail: () => { if (selectedId) setCoverRead({ key: selectedId, rows: [], counts: null, failed: true }); },
  });
  const reloadCovers = useCallback(() => {
    setCoverRead(null);
    setCoverRound((n) => n + 1);
  }, []);
  const mineCovers = coverRead && coverRead.key === selectedId ? coverRead : null;
  const coverBook: CoverBook = {
    status: !mineCovers ? "loading" : mineCovers.failed ? "failed" : "ready",
    rows: mineCovers?.rows ?? [], counts: mineCovers?.counts ?? null, reload: reloadCovers,
  };
  const coverOffers = coverBook.rows;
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
    setVinMatches(matches); // never opened on its own: the admin asks for the compare card
  }, [selection, setVinMatches]);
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
    coverOffers,
    coverBook,
    loadList,
    loadSelected,
    filtered,
  };
}
