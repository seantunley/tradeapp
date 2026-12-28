import type { CoverOffer } from "@/src/features/admin-dashboard/cockpitTypes";
import type { CoverBook, CoverCounts } from "@/src/features/admin-dashboard/sections/car/model";
import { useCallback, useEffect, useMemo, useState, useRef } from "react";
import { adminVehicleRequests, mergeAdminVehicle } from "./adminVehicleRequests";
import { useLoadOnOpen } from "@/src/hooks/useLoadOnOpen";
import { useWindowDimensions, Platform } from "react-native";
import { apiFetch } from "@/src/api";
import { type Submission, type SubmissionFull, type CockpitView, type QueueState, type QueueCounts, type AttentionReasons } from "@/src/features/admin-dashboard/types";
import { EMPTY_COUNTS, inQueue, matchesSearch, readCounts, readReasons } from "@/src/features/admin-dashboard/queue";
import { type AdminPage, useAdminPages } from "./useAdminPages";

/** Which cockpit section is showing. Owned by the admin shell (its sidebar) when given; otherwise kept here. */
export type CockpitNav = {
  view: CockpitView; setView: (view: CockpitView) => void;
  /** The open car and the open person, from the address (#1536). */
  car?: string | null; setCar?: (id: string | null) => void;
  person?: string | null; setPerson?: (id: string | null) => void;
};

/** Admin cockpit state: the submissions queue by state (#1126), its counts, the selected car and VIN history. */
export function useAdminDashboardData(nav?: CockpitNav) {
  const { width } = useWindowDimensions();
  // Wide web: the car page puts its values panel beside the tabs.
  const isWideGrid = Platform.OS === "web" && width >= 1024;
  const [ownView, setOwnView] = useState<CockpitView>("home");
  const view = nav?.view ?? ownView;
  const setView = nav?.setView ?? setOwnView;
  const [first, setFirst] = useState<AdminPage<Submission> | null>(null);
  const [listError, setListError] = useState(false);
  const [revision, setRevision] = useState(0);
  const [counts, setCounts] = useState<QueueCounts>(EMPTY_COUNTS);
  const [reasons, setReasons] = useState<AttentionReasons | null>(null);
  // Older cars are left out of the counts when the server says so (#1126 review): never read as an all-clear.
  const [countsTruncated, setCountsTruncated] = useState(false);
  const [countsReady, setCountsReady] = useState(false);
  const [ownCar, setOwnCar] = useState<string | null>(null);
  const openCar = nav?.setCar;
  const selectedId = openCar ? nav?.car ?? null : ownCar;
  const openId = useRef(selectedId);
  useEffect(() => { openId.current = selectedId; }, [selectedId]);
  const setSelectedId = useCallback((to: string | null | ((open: string | null) => string | null)) => {
    if (!openCar) { setOwnCar(to); return; }
    const next = typeof to === "function" ? to(openId.current) : to;
    if (next !== openId.current) openCar(next); // the same car again is not another step for Back
  }, [openCar]);
  const selection = useMemo(() => ({ id: selectedId }), [selectedId]);
  const activeSelection = useRef(selection);
  useEffect(() => { activeSelection.current = selection; }, [selection]);
  const [record, setRecord] = useState<{ key: typeof selection; value: SubmissionFull | null } | null>(null);
  const [media, setMedia] = useState<{ key: typeof selection; value: any } | null>(null);
  const selected = useMemo(() => record?.key === selection && record.value
    ? mergeAdminVehicle(record.value, media?.key === selection ? media.value : null) : null, [record, media, selection]);
  // An action's answer is added to the car as it is now, never to a copy from when the button was pressed: a slow
  // answer can't take another one's result off the page, and one for a car that is no longer open changes nothing.
  const patchSelected = useCallback((id: string, patch: Partial<SubmissionFull>) => {
    setRecord((now) => now?.value?.id === id ? { key: now.key, value: { ...now.value, ...patch } } : now);
  }, []);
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
  const [queueState, setQueueState] = useState<QueueState>("live");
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
  // The queue reads one state's rows, 40 at a time; a search reads the whole state so cars outside the pages already
  // fetched are found. Neither brings photos: QueuePhoto asks for those on screen. Every other view reads only the counts (no rows, no photos): the Overview and the sidebar's
  // badge need nothing else.
  const queue = view === "submissions";
  const listPath = queue ? `/api/admin/submissions?state=${queueState}${search ? "" : "&limit=40&omit_images=1"}` : "/api/admin/submissions/counts";
  const listQuery = useMemo(() => ({ path: listPath, revision }), [listPath, revision]);
  const listRequest = useCallback(() => apiFetch(listQuery.path), [listQuery]);
  // The TransUnion guide lookups use now (#1593); it comes with the counts read, not with the queue's rows.
  const [guideInUse, setGuideInUse] = useState<{ month: string; found_at: string | null; checked_at: string | null } | null>(null);
  const applyList = useCallback((data: any) => {
    setListError(false);
    if (data?.tu_guide?.month) setGuideInUse(data.tu_guide);
    setCounts(readCounts(data?.state_counts));
    setReasons(readReasons(data?.attention_reasons));
    setCountsTruncated(data?.counts_truncated === true);
    setCountsReady(true);
    if (!queue) return;
    const items: Submission[] = data?.submissions || [];
    setFirst({ path: listPath, rows: items, next: !search ? data?.next_offset ?? null : null });
  }, [listPath, queue, search]);
  const listOpening = useLoadOnOpen(listRequest, { apply: applyList, fail: () => {
    setFirst(null);
    setListError(true);
  } });
  const loadList = useCallback(() => setRevision(previous => previous + 1), []);
  const pages = useAdminPages(queue && first?.path === listPath && !listOpening ? first : null, loadList);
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
  const matching = (items: Submission[], tab: QueueState) => items.filter((s) => inQueue(s, tab) && matchesSearch(s, search));
  const filtered = matching(subs, queueState);
  // The CSV is the tab on screen (the whole queue from the Overview), without photos.
  const exportRows = async (generation: number) => {
    const result = await apiFetch(`/api/admin/submissions?${queue ? `state=${queueState}&` : ""}omit_images=1`, { generation });
    const rows: Submission[] = result.submissions || [];
    return queue ? matching(rows, queueState) : rows.filter((s) => s.state);
  };

  return {
    width,
    isWideGrid,
    view,
    setView,
    subs,
    pages,
    listError: listError || pages.denied,
    exportRows,
    counts,
    reasons,
    countsReady,
    countsTruncated,
    guideInUse,
    selectedId,
    selectionLoading: !!selectedId && recordOpening && !selected,
    setSelectedId,
    selected,
    patchSelected,
    vinMatches,
    setVinMatches,
    vinCompareOpen,
    setVinCompareOpen,
    loading,
    queueState,
    setQueueState,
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
