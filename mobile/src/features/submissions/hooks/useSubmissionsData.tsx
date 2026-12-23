import { useCallback, useState, useMemo, useRef, useEffect } from "react";
import { Platform, useWindowDimensions } from "react-native";
import { useRouter, useFocusEffect } from "expo-router";
import { useBottomTabBarHeight } from "@/src/utils/useSafeTabBarHeight";
import { useThemeColors } from "@/src/theme/ThemeContext";
import { useAuth } from "@/src/context/AuthContext";
import { apiFetch } from "@/src/api";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { type Submission, type DealBucket, computeDealBucket, type BucketCounts } from "@/src/features/submissions/model";
import { makeStyles } from "@/src/features/submissions/styles";
import { isAppVisible, onAppVisible } from "@/src/utils/appVisible";
import { useChangeWatch } from "@/src/redesign/useChangeWatch";
import { reloadGate } from "@/src/redesign/reloadGate";

const PATH = "/api/admin/submissions";

/** The stage a car is in; an older server leaves `bucket` out. */
const stageOf = (s: Submission) => s.bucket || (s.status === "priced" || s.status === "declined" ? "priced" : "incoming");

/** The admin's submissions on a phone or a narrow window: loading, stage and deal filters, counts and the list or grid
 *  choice. A wide window opens the cockpit's own queue, and dealers have the Car Feed's board. */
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
  const [gate] = useState(reloadGate);
  /** `auto` (focus and the poll): the list isn't read again while nothing changed since the last good load (#556). */
  const load = useCallback(async (opts?: { silent?: boolean; auto?: boolean }) => {
    if (!opts?.silent) setLoading(true);
    const key = `${user?.id ?? ""}|${PATH}`;
    try {
      const g = await gate.check(key);
      const data = opts?.auto && g.fresh ? null : await apiFetch(PATH);
      if (data) {
        gate.loaded(key, g.v);
        const subs: Submission[] = data.submissions || [];
        setItems(subs);
        const c: BucketCounts = { incoming: 0, priced: 0, archived: 0 };
        // Fallback: an older server sends no counts, so they come from the list.
        if (!data.counts) subs.forEach((s) => { c[stageOf(s)] += 1; });
        setCounts({ ...(data.counts ?? c), partial: data.counts_truncated === true });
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
  }, [user?.id, gate]);
  // Silent poll while the list is focused, so a new car or a changed
  // status shows without a pull-to-refresh or a browser reload.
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
  const baseItems = items.filter((s) => stageOf(s) === bucket);
  // Roll-up counts across the whole stage so the tile counts don't jump
  // around as the user clicks between filter tiles.
  const dealCounts: Record<DealBucket, number> = { pending: 0, deal_done: 0, no_deal: 0 };
  baseItems.forEach((s) => { dealCounts[computeDealBucket(s)] += 1; });
  const visibleItems = baseItems.filter((s) => computeDealBucket(s) === dealFilter);

  return {
    colors,
    styles,
    router,
    tabBarHeight,
    items,
    counts,
    bucket,
    setBucket,
    dealFilter,
    setDealFilter,
    loading,
    refreshing,
    failed,
    width,
    canUseGrid,
    viewMode,
    setViewModePersist,
    setGridColumnsPersist,
    effectiveGridColumns,
    load,
    onRefresh,
    baseItems,
    dealCounts,
    visibleItems,
  };
}
