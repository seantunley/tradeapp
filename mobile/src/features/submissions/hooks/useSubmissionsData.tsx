import type { TableSortKey, WebDeskTab, WebDeskSortKey } from "@/src/features/submissions/deskTypes";
import { useCallback, useState, useMemo, useRef, useEffect } from "react";
import { Platform, useWindowDimensions } from "react-native";
import { useRouter, useFocusEffect } from "expo-router";
import { useBottomTabBarHeight } from "@/src/utils/useSafeTabBarHeight";
import { useThemeColors } from "@/src/theme/ThemeContext";
import { useAuth } from "@/src/context/AuthContext";
import { apiFetch } from "@/src/api";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { type Submission, type DealBucket, computeDealBucket, type BucketCounts, type Draft } from "@/src/features/submissions/model";
import { makeStyles } from "@/src/features/submissions/styles";
import { isAppVisible, onAppVisible } from "@/src/utils/appVisible";
import { useChangeWatch } from "@/src/redesign/useChangeWatch";
import { reloadGate } from "@/src/redesign/reloadGate";
import { useActingDealership } from "@/src/features/groups/DealershipSwitcher";

/** Submissions state and loading, deal filters, counts and the sorted lists. */
export function useSubmissionsData() {
  const colors = useThemeColors();
  const styles = useMemo(() => makeStyles(colors), [colors]);
  const { user } = useAuth();
  const router = useRouter();
  const tabBarHeight = useBottomTabBarHeight();
  const [items, setItems] = useState<Submission[]>([]);
  const [counts, setCounts] = useState<BucketCounts>({ incoming: 0, priced: 0, archived: 0 });
  const [bucket, setBucket] = useState<"incoming" | "priced">("incoming");
  // Deal-tracking outcome filter — orthogonal to the stage bucket.
  // Default is "pending" on every mount per Feb 2027 spec; the old
  // "all" bucket was retired (Dave: the three filter tiles are the
  // primary nav for this screen). Not persisted across sessions.
  const [dealFilter, setDealFilter] = useState<DealBucket>("pending");
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [failed, setFailed] = useState(false);
  const [drafts, setDrafts] = useState<Draft[]>([]);
  const [draftsExpanded, setDraftsExpanded] = useState(false);
  const isAdmin = user?.role === "admin";
  // ---- List / Grid view toggle (web-first) --------------------------
  // Two orthogonal preferences persisted to AsyncStorage so the user's
  // last choice sticks between sessions:
  //   • `viewMode` — "list" (traditional row cards) OR "grid" (WeBuyCars-
  //     style image-forward card catalogue). Grid is only OFFERED on web
  //     at ≥700px wide; native and narrow web stay on the list.
  //   • `gridColumns` — 3 or 6. On very wide desktops (>=1500px) users
  //     can pack 6 cards per row for a WeBuyCars-showroom feel; 3 keeps
  //     each card comfortably large.
  const { width } = useWindowDimensions();
  const canUseGrid = Platform.OS === "web" && width >= 700;
  const [viewMode, setViewMode] = useState<"list" | "grid">(
    canUseGrid ? "grid" : "list",
  );
  const [gridColumns, setGridColumns] = useState<3 | 6>(3);
  // Change 20d (Submissions web table) — sort state is web-only and
  // lives entirely inside this hook; the native tree never reads it.
  // `isWebDesktopTable` gates the sortable table layout at >= 1024px
  // on web. Narrow web + native keep the FlatList/grid intact.
  const isWebDesktopTable = Platform.OS === "web" && width >= 1024;
  const [tableSortKey, setTableSortKey] =
    useState<TableSortKey>("submitted");
  const [tableSortDir, setTableSortDir] = useState<"asc" | "desc">("desc");
  const toggleTableSort = (k: TableSortKey) => {
    if (k === tableSortKey) {
      setTableSortDir((d) => (d === "asc" ? "desc" : "asc"));
    } else {
      setTableSortKey(k);
      setTableSortDir(k === "submitted" ? "desc" : "asc");
    }
  };
  // Load persisted preferences on mount and normalise legacy values.
  useEffect(() => {
    (async () => {
      try {
        const savedMode = await AsyncStorage.getItem("submissions.viewMode");
        if ((savedMode === "list" || savedMode === "grid") && canUseGrid) {
          setViewMode(savedMode);
        }
        const savedCols = await AsyncStorage.getItem("submissions.gridColumns");
        const n = Number(savedCols);
        if (n === 3 || n === 6) setGridColumns(n as 3 | 6);
      } catch { /* silent-ok: a display preference: the defaults are kept */ }
    })();
  }, [canUseGrid]);
  // Persist whenever the user changes either preference.
  const setViewModePersist = useCallback((next: "list" | "grid") => {
    setViewMode(next);
    AsyncStorage.setItem("submissions.viewMode", next).catch(() => {});  // silent-ok: a display preference: the screen already shows the choice, only the next start forgets it
  }, []);
  const setGridColumnsPersist = useCallback((next: 3 | 6) => {
    setGridColumns(next);
    AsyncStorage.setItem("submissions.gridColumns", String(next)).catch(() => {});  // silent-ok: a display preference: the screen already shows the choice, only the next start forgets it
  }, []);
  // The grid can't render at 6 columns on narrow web (< 1280px) without
  // cards becoming too skinny to read the offer amounts — auto-clamp
  // to 3 columns below that threshold. 1280px is chosen so a MacBook
  // Air 13" (~1440px) still allows 6 cols; anything smaller (11" MBA,
  // tablet-web, portrait iPad) drops back to 3.
  const effectiveGridColumns: 3 | 6 =
    viewMode === "grid" && gridColumns === 6 && width < 1280 ? 3 : gridColumns;
  const [webDeskTab, setWebDeskTab] = useState<WebDeskTab>("pending");
  const [webDeskSearch, setWebDeskSearch] = useState("");
  const [webDeskFilterNoOffer, setWebDeskFilterNoOffer] = useState(false);
  const [webDeskFilterMissingDetails, setWebDeskFilterMissingDetails] =
    useState(false);
  const [webDeskSortKey, setWebDeskSortKey] =
    useState<WebDeskSortKey>("submitted");
  const [webDeskSortDir, setWebDeskSortDir] = useState<"asc" | "desc">("desc");
  const [webDeskQuickView, setWebDeskQuickView] = useState<
    Record<string, boolean>
  >({});
  const webDeskToggleSort = useCallback((k: WebDeskSortKey) => {
    setWebDeskSortKey((cur) => {
      if (cur === k) {
        setWebDeskSortDir((d) => (d === "asc" ? "desc" : "asc"));
        return cur;
      }
      setWebDeskSortDir(k === "submitted" ? "desc" : "asc");
      return k;
    });
  }, []);
  const [gate] = useState(reloadGate);
  const acting = useActingDealership();
  /** `auto` (focus and the poll): the list isn't read again while nothing changed since the last good load (#556). */
  const load = useCallback(async (opts?: { silent?: boolean; auto?: boolean }) => {
    if (!opts?.silent) setLoading(true);
    const path = isAdmin ? "/api/admin/submissions" : "/api/submissions/my";
    const key = `${user?.id ?? ""}|${acting ?? ""}|${path}`;
    try {
      const g = await gate.check(key);
      const data = opts?.auto && g.fresh ? null : await apiFetch(path);
      if (data) {
        gate.loaded(key, g.v);
        setItems(data.submissions || []);
      }
      const subs: Submission[] = data?.submissions || [];
      if (!isAdmin) {
        // Fetch dealer's drafts alongside their submissions.
        try {
          const dRes = await apiFetch("/api/drafts");
          setDrafts(dRes.drafts || []);
        } catch {
          setDrafts([]);
        }
      }
      if (isAdmin && data) {
        if (data.counts) {
          setCounts({ ...data.counts, partial: data.counts_truncated === true });
        } else {
          // Fallback: derive counts client-side.
          const c: BucketCounts = { incoming: 0, priced: 0, archived: 0 };
          subs.forEach((s) => {
            const b = s.bucket || (s.status === "priced" || s.status === "declined" ? "priced" : "incoming");
            c[b] = (c[b] || 0) + 1;
          });
          setCounts({ ...c, partial: data.counts_truncated === true });
        }
      }
      setFailed(false);
    } catch (e) {
      gate.loaded(key, null);
      console.log("load error", e);
      setFailed(true);
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, [isAdmin, user?.id, acting, gate]);
  // Silent poll while the list is focused so status/price changes made
  // by admins (or by the pricing agent placing a cover) surface without
  // the dealer having to pull-to-refresh or reload the browser.
  const pollRef = useRef<ReturnType<typeof setInterval> | null>(null);
  useFocusEffect(
    useCallback(() => {
      load({ silent: true, auto: true });
      if (process.env.EXPO_PUBLIC_APP_ECONOMY_MODE === "true") return;
      // No requests while the app is in the background or the browser tab is hidden; catch up at once when it
      // comes back.
      pollRef.current = setInterval(() => {
        if (isAppVisible()) load({ silent: true, auto: true });
      }, 30_000);
      const stopListening = onAppVisible(() => load({ silent: true, auto: true }));
      return () => {
        stopListening();
        if (pollRef.current) {
          clearInterval(pollRef.current);
          pollRef.current = null;
        }
      };
    }, [load])
  );
  // Economy mode skips the poll above; the change check reads no database, so new cars still show (#332).
  useChangeWatch(() => { void load({ silent: true }); }, process.env.EXPO_PUBLIC_APP_ECONOMY_MODE === "true");
  const onRefresh = () => {
    setRefreshing(true);
    load();
  };
  // Filter items by the current silo (admin only). Non-admin sees all their
  // (non-archived) items which are already filtered server-side.
  // Base list — admins are already scoped by stage bucket, dealers see
  // every non-archived submission (server-filtered).
  const baseItems = isAdmin
    ? items.filter((s) => (s.bucket || (s.status === "priced" || s.status === "declined" ? "priced" : "incoming")) === bucket)
    : items;
  // Roll-up counts across ALL items so the tile counts don't jump
  // around as the user clicks between filter tiles.
  const dealCounts = useMemo(() => {
    const c: Record<DealBucket, number> = { pending: 0, deal_done: 0, no_deal: 0 };
    baseItems.forEach((s) => { c[computeDealBucket(s)] += 1; });
    return c;
  }, [baseItems]);
  const visibleItems = baseItems.filter((s) => computeDealBucket(s) === dealFilter);
  // Change 20d — sorted list used ONLY by the web desktop table
  // branch. Pure client-side sort of the already-loaded `visibleItems`
  // array; no new API calls. All comparator reads are defensive so a
  // missing field never throws.
  const sortedTableItems = useMemo(() => {
    if (!isWebDesktopTable) return visibleItems;
    const arr = visibleItems.slice();
    const dir = tableSortDir === "asc" ? 1 : -1;
    const cmpStr = (a: string, b: string) =>
      a.toLowerCase().localeCompare(b.toLowerCase());
    arr.sort((a, b) => {
      switch (tableSortKey) {
        case "title": {
          const at = `${a?.year ?? ""} ${a?.make_name ?? ""} ${a?.model_name ?? ""}`;
          const bt = `${b?.year ?? ""} ${b?.make_name ?? ""} ${b?.model_name ?? ""}`;
          return dir * cmpStr(at, bt);
        }
        case "mileage":
          return dir * ((a?.mileage ?? 0) - (b?.mileage ?? 0));
        case "status": {
          const order: Record<DealBucket, number> = {
            pending: 0,
            deal_done: 1,
            no_deal: 2,
          };
          return dir * (order[computeDealBucket(a)] - order[computeDealBucket(b)]);
        }
        case "offer":
          return dir * ((a?.dealer_offer_zar ?? -1) - (b?.dealer_offer_zar ?? -1));
        case "submitted":
        default: {
          const at = a?.created_at ?? "";
          const bt = b?.created_at ?? "";
          return dir * cmpStr(at, bt);
        }
      }
    });
    return arr;
  }, [visibleItems, tableSortKey, tableSortDir, isWebDesktopTable]);

  return {
    colors,
    styles,
    user,
    router,
    tabBarHeight,
    items,
    setItems,
    counts,
    setCounts,
    bucket,
    setBucket,
    dealFilter,
    setDealFilter,
    loading,
    setLoading,
    refreshing,
    setRefreshing,
    failed,
    drafts,
    setDrafts,
    draftsExpanded,
    setDraftsExpanded,
    isAdmin,
    width,
    canUseGrid,
    viewMode,
    setViewMode,
    gridColumns,
    setGridColumns,
    isWebDesktopTable,
    tableSortKey,
    setTableSortKey,
    tableSortDir,
    setTableSortDir,
    toggleTableSort,
    setViewModePersist,
    setGridColumnsPersist,
    effectiveGridColumns,
    webDeskTab,
    setWebDeskTab,
    webDeskSearch,
    setWebDeskSearch,
    webDeskFilterNoOffer,
    setWebDeskFilterNoOffer,
    webDeskFilterMissingDetails,
    setWebDeskFilterMissingDetails,
    webDeskSortKey,
    setWebDeskSortKey,
    webDeskSortDir,
    setWebDeskSortDir,
    webDeskQuickView,
    setWebDeskQuickView,
    webDeskToggleSort,
    load,
    pollRef,
    onRefresh,
    baseItems,
    dealCounts,
    visibleItems,
    sortedTableItems,
  };
}
