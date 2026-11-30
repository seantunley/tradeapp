import { useCallback, useState, useMemo, useRef, useEffect } from "react";
import { TouchableOpacity } from "@/src/components/HapticButtons";
import {
  View,
  Text,
  StyleSheet,
  FlatList,
  RefreshControl,
  ActivityIndicator,
  Image,
  Platform,
  useWindowDimensions,
  ScrollView,
  TextInput,
} from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { useRouter, useFocusEffect } from "expo-router";
import { Ionicons } from "@expo/vector-icons";
import { useBottomTabBarHeight } from "@/src/utils/useSafeTabBarHeight";
import { spacing, radius, fonts } from "@/src/theme";
import { useThemeColors, type Palette } from "@/src/theme/ThemeContext";
import { useAuth } from "@/src/context/AuthContext";
import { apiFetch } from "@/src/api";
import BrandLogo from "@/src/components/BrandLogo";
import { getMakeIcon } from "@/src/utils/makeIcons";
import AsyncStorage from "@react-native-async-storage/async-storage";

// Accent colours for the three-offer panel on submission cards.
// Redesigned Nov 2026 — replaced the loud gold "My Offer" chip with
// a unified emerald/indigo/neutral palette so the three offers read
// as one grouped panel rather than a mismatched stack of pills.
//   • TradeAPP Offer  → neutral text / soft chip (informational)
//   • Highest Cover  → brand primary (blue) — the market's answer
//   • My Offer       → emerald — the dealer's own stake, positive but calm
const TRADEAPP_OFFER_ACCENT = "#94A3B8";     // slate — neutral
const COVER_OFFER_ACCENT   = "#3B82F6";     // brand blue — external market
const MY_OFFER_ACCENT      = "#10B981";     // emerald — dealer's own number

// Fixed emerald for the "Done Deal" outcome. Not tied to `colors.success`
// because the app's monochrome theme swaps success between black/white
// depending on light/dark mode, which read as washed-out on photo
// overlays. `#22C55E` is Tailwind's `green-500` — solid, readable on
// both dark and light backgrounds.
const DONE_DEAL_GREEN      = "#22C55E";

type Submission = {
  id: string;
  reference?: string;
  dealer_name?: string;
  submitted_by_name?: string | null;
  submitted_by_job_title?: string | null;
  company_name?: string;
  make_name: string;
  model_name: string;
  derivative_name: string;
  year: number;
  mileage: number;
  condition: number;
  colour: string;
  status: "pending" | "priced" | "declined";
  bucket?: "incoming" | "priced" | "archived";
  price: number | null;
  priced_at?: string | null;
  created_at: string;
  front_photo?: string | null;
  unseen?: boolean;
  // Three-offer summary — enriched by the backend so the list UI can
  // show all pricing signals at a glance without a per-row query.
  dealer_offer_zar?: number | null;   // dealer's own recorded buy-in
  highest_cover_zar?: number | null;  // max pricing-agent cover on this sub
  cover_count?: number;
  // Deal-tracking outcome — set by the dealer AFTER pricing lands:
  //   deal.done === true  → "Done Deal"  (deal_bucket = "deal_done")
  //   deal.done === false → "No Deal"    (deal_bucket = "no_deal")
  //   otherwise / missing → "Pending"    (deal_bucket = "pending")
  deal?: { done?: boolean | null; sold?: boolean | null } | null;
  // Rev C (Feb 2026) — list-level alias fields emitted by the backend
  // so the web dealer-desktop table can render recon totals + the
  // 4-component condition tiles without a per-row fetch.
  recon_total_zar?: number | null;
  condition_mechanical?: number | null;
  condition_cosmetic?: number | null;
  condition_interior?: number | null;
  condition_general?: number | null;
  // Authoritative M&M catalogue code (populated at submit time from
  // the Kredo flatfile) and the TU-sourced fallback. Either feeds the
  // muted "· MM {code}" suffix on the derivative subtitle. Legacy
  // submissions without either simply show the derivative on its own.
  mm_code?: string | null;
  tu_values_mm_code?: string | null;
};

// Resolve the M&M catalogue code for a list row with priority:
// stored submission mm_code (non-"FREETEXT") → tu_values_mm_code.
// Returns null when nothing is resolvable so the subtitle suffix is
// simply omitted.
function resolveSubMmCode(s: {
  mm_code?: string | null;
  tu_values_mm_code?: string | null;
}): string | null {
  const stored = s.mm_code;
  if (stored && String(stored).toUpperCase() !== "FREETEXT") {
    const t = String(stored).trim();
    if (t) return t;
  }
  const tu = s.tu_values_mm_code;
  if (tu) {
    const t = String(tu).trim();
    if (t) return t;
  }
  return null;
}

type DealBucket = "pending" | "deal_done" | "no_deal";

// Map a submission's `deal.done` value into one of the three outcome
// buckets. Aug 2026: dealers can mark deal-done / no-deal on any
// submission (including pending / not-yet-priced ones), so the
// bucketing now looks at `deal.done` FIRST regardless of the pricing
// status and only falls back to "pending" when the dealer hasn't
// answered yet.
function computeDealBucket(s: Submission): DealBucket {
  const done = s.deal?.done;
  if (done === true) return "deal_done";
  if (done === false) return "no_deal";
  return "pending";
}

// Crash-hardening helpers — shared between native and web branches so
// a missing `mileage` / `dealer_offer_zar` field on the submission
// payload no longer tears down the whole list. Output format matches
// what the row card used to render pre-hardening (`"62,450"` style),
// so the native render tree is visually byte-identical.
function fmtKm(x: number | null | undefined): string {
  if (x == null || typeof x !== "number" || !Number.isFinite(x)) return "—";
  try {
    return `${x.toLocaleString()} km`;
  } catch {
    return `${x} km`;
  }
}
function fmtMoneyZar(x: number | null | undefined): string {
  if (x == null || typeof x !== "number" || !Number.isFinite(x)) return "—";
  try {
    return `R ${x.toLocaleString()}`;
  } catch {
    return `R ${x}`;
  }
}

type BucketCounts = { incoming: number; priced: number; archived: number };

type Draft = {
  id: string;
  label: string;
  updated_at: string;
  data?: any;
};

export default function DashboardScreen() {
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
  type TableSortKey =
    | "title"
    | "mileage"
    | "status"
    | "offer"
    | "submitted";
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
      } catch {
        // First load / storage unavailable — keep defaults.
      }
    })();
  }, [canUseGrid]);

  // Persist whenever the user changes either preference.
  const setViewModePersist = useCallback((next: "list" | "grid") => {
    setViewMode(next);
    AsyncStorage.setItem("submissions.viewMode", next).catch(() => {});
  }, []);
  const setGridColumnsPersist = useCallback((next: 3 | 6) => {
    setGridColumns(next);
    AsyncStorage.setItem("submissions.gridColumns", String(next)).catch(() => {});
  }, []);

  // The grid can't render at 6 columns on narrow web (< 1280px) without
  // cards becoming too skinny to read the offer amounts — auto-clamp
  // to 3 columns below that threshold. 1280px is chosen so a MacBook
  // Air 13" (~1440px) still allows 6 cols; anything smaller (11" MBA,
  // tablet-web, portrait iPad) drops back to 3.
  const effectiveGridColumns: 3 | 6 =
    viewMode === "grid" && gridColumns === 6 && width < 1280 ? 3 : gridColumns;

  // ─── Rev C (Feb-2026) — Submissions page redesign, web-only ──────────
  // All state below is CONSUMED ONLY by the dealer desktop web branch
  // further down. Native + narrow web + admin desktop never read these.
  // Pending is default per Dave's spec; not persisted across sessions.
  type WebDeskTab = "all" | "pending" | "deal_done" | "no_deal";
  type WebDeskSortKey =
    | "vehicle"
    | "mileage"
    | "condition"
    | "recon"
    | "offer"
    | "status"
    | "submitted";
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

  const load = useCallback(async (opts?: { silent?: boolean }) => {
    if (!opts?.silent) setLoading(true);
    try {
      const path = isAdmin ? "/api/admin/submissions" : "/api/submissions/my";
      const data = await apiFetch(path);
      const subs: Submission[] = data.submissions || [];
      setItems(subs);
      if (!isAdmin) {
        // Fetch dealer's drafts alongside their submissions.
        try {
          const dRes = await apiFetch("/api/drafts");
          setDrafts(dRes.drafts || []);
        } catch {
          setDrafts([]);
        }
      }
      if (isAdmin) {
        if (data.counts) {
          setCounts(data.counts);
        } else {
          // Fallback: derive counts client-side.
          const c: BucketCounts = { incoming: 0, priced: 0, archived: 0 };
          subs.forEach((s) => {
            const b = s.bucket || (s.status === "priced" || s.status === "declined" ? "priced" : "incoming");
            c[b] = (c[b] || 0) + 1;
          });
          setCounts(c);
        }
      }
    } catch (e) {
      console.log("load error", e);
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, [isAdmin]);

  // Silent poll while the list is focused so status/price changes made
  // by admins (or by the pricing agent placing a cover) surface without
  // the dealer having to pull-to-refresh or reload the browser.
  const pollRef = useRef<ReturnType<typeof setInterval> | null>(null);
  useFocusEffect(
    useCallback(() => {
      load({ silent: true });
      pollRef.current = setInterval(() => {
        load({ silent: true });
      }, 30_000);
      return () => {
        if (pollRef.current) {
          clearInterval(pollRef.current);
          pollRef.current = null;
        }
      };
    }, [load])
  );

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

  const renderItem = ({ item }: { item: Submission }) => {
    // Feb 2027 redesign: image-forward card with a clean hierarchy —
    // hero photo → small TA-ref → bold year+make → model+trim → tight
    // mileage/colour meta → submitter line → prominent My Offer bar.
    // The deal-outcome chip, "SUBJECT TO VIEW" ribbon, and condition
    // rating were removed from this card — the filter tile silo tells
    // the dealer where the submission sits, and condition lives on
    // the vehicle detail screen instead.
    const titleTop = [item.year, item.make_name].filter(Boolean).join(" ") || "Vehicle";
    const titleBottom = item.derivative_name || item.model_name || "";
    const _mmCode = resolveSubMmCode(item);

    // Change 20a — on web ≥1200 use the horizontal row layout
    // (thumb 160×120, info, mileage+ref, MY OFFER right-aligned).
    // Keeps the vertical hero card everywhere else so native and
    // narrow web stay pixel-identical to today.
    const isWideWebList = Platform.OS === "web" && width >= 1200;
    if (isWideWebList) {
      const submitterLine = isAdmin
        ? [item.dealer_name, item.company_name].filter(Boolean).join(" · ")
        : [item.submitted_by_name, item.submitted_by_job_title].filter(Boolean).join(" · ");
      const dateStr = item.created_at ? (item.created_at || "").slice(0, 10) : "";
      return (
        <TouchableOpacity
          testID={`submission-card-${item.id}`}
          style={styles.rowCard}
          onPress={() => router.push({ pathname: "/(app)/vehicle/[id]", params: { id: item.id, from: "/(app)/submissions" } } as any)}
          activeOpacity={0.92}
        >
          <View style={styles.rowThumbWrap}>
            {item.front_photo ? (
              <Image source={{ uri: item.front_photo }} style={styles.rowThumb} resizeMode="cover" />
            ) : (
              <View style={[styles.rowThumb, styles.rowThumbEmpty]}>
                <Ionicons name="car-outline" size={28} color={colors.textDisabled} />
              </View>
            )}
          </View>
          <View style={styles.rowInfo}>
            <Text style={styles.rowTitle} numberOfLines={1}>
              {titleTop}
            </Text>
            {titleBottom ? (
              <Text style={styles.rowSubtitle} numberOfLines={2}>
                {titleBottom}
              </Text>
            ) : null}
            {_mmCode ? (
              <Text style={styles.rowMmLine} testID="submission-mm-code">
                MM {_mmCode}
              </Text>
            ) : null}
            {(submitterLine || dateStr) ? (
              <View style={styles.rowSubmitterLine}>
                <Ionicons
                  name={isAdmin ? "business-outline" : "person-circle-outline"}
                  size={12}
                  color={colors.textSecondary}
                />
                <Text style={styles.rowSubmitterTxt} numberOfLines={1}>
                  {[submitterLine, dateStr].filter(Boolean).join(" · ")}
                </Text>
              </View>
            ) : null}
          </View>
          <View style={styles.rowMeta}>
            <View style={styles.rowMetaChip}>
              <Ionicons name="speedometer-outline" size={13} color={colors.textSecondary} />
              <Text style={styles.rowMetaTxt}>{fmtKm(item.mileage)}</Text>
            </View>
            {item.colour ? (
              <View style={styles.rowMetaChip}>
                <Ionicons name="color-palette-outline" size={13} color={colors.textSecondary} />
                <Text style={styles.rowMetaTxt}>{item.colour}</Text>
              </View>
            ) : null}
            {item.reference ? (
              <Text style={styles.rowRef} testID="submission-ref-badge">{item.reference}</Text>
            ) : null}
          </View>
          <View style={styles.rowOffer} testID="submission-my-offer">
            <Text style={styles.rowOfferLabel}>
              {isAdmin ? "DEALER OFFER" : "MY OFFER"}
            </Text>
            {item.dealer_offer_zar != null ? (
              <Text style={styles.rowOfferAmount} testID="submission-my-offer-amount">
                {fmtMoneyZar(item.dealer_offer_zar)}
              </Text>
            ) : (
              <Text style={styles.rowOfferAmountMuted}>Not set</Text>
            )}
          </View>
        </TouchableOpacity>
      );
    }

    // Native-only redesign (Feb 2026 brief) — compact horizontal card
    // with charcoal palette, off-white MY OFFER strip, ref ID at top of
    // text column. Renders only on iOS/Android; web paths fall through
    // to the existing vertical-hero card below (byte-identical).
    if (Platform.OS !== "web") {
      const submitterName = isAdmin ? item.dealer_name : item.submitted_by_name;
      const submitterRole = isAdmin ? item.company_name : item.submitted_by_job_title;
      const dateStr = item.created_at ? (item.created_at || "").slice(0, 10) : "";
      return (
        <TouchableOpacity
          testID={`submission-card-${item.id}`}
          style={v2Styles.card}
          onPress={() => router.push({ pathname: "/(app)/vehicle/[id]", params: { id: item.id, from: "/(app)/submissions" } } as any)}
          activeOpacity={0.9}
        >
          <View style={v2Styles.cardBody}>
            {item.reference ? (
              <Text style={v2Styles.refTop} testID="submission-ref-badge">{item.reference}</Text>
            ) : null}
            <View style={v2Styles.topRow}>
              <View style={v2Styles.thumbWrap}>
                {item.front_photo ? (
                  <Image source={{ uri: item.front_photo }} style={v2Styles.thumb} resizeMode="cover" />
                ) : (
                  <View style={[v2Styles.thumb, v2Styles.thumbEmpty]}>
                    <Ionicons name="car-outline" size={28} color="#B9B9B9" />
                  </View>
                )}
              </View>
              <View style={v2Styles.topInfo}>
                <Text style={v2Styles.titleYm} testID="submission-title">
                  {titleTop}
                </Text>
                {titleBottom ? (
                  <Text style={v2Styles.titleDeriv}>{titleBottom}</Text>
                ) : null}
                {_mmCode ? (
                  <Text style={v2Styles.mmCode} testID="submission-mm-code-big">MM {_mmCode}</Text>
                ) : null}
              </View>
            </View>
            <View style={v2Styles.metaRow}>
              <View style={v2Styles.metaItem}>
                <Ionicons name="speedometer-outline" size={13} color="#B9B9B9" />
                <Text style={v2Styles.metaTxt}>{fmtKm(item.mileage)}</Text>
              </View>
              {item.colour ? (
                <View style={v2Styles.metaItem}>
                  <Ionicons name="color-palette-outline" size={13} color="#B9B9B9" />
                  <Text style={v2Styles.metaTxt}>{item.colour}</Text>
                </View>
              ) : null}
            </View>
            {(submitterName || dateStr) ? (
              <>
                <View style={v2Styles.divider} />
                {submitterName ? (
                  <Text style={v2Styles.submitter}>
                    {submitterName}{submitterRole ? ` · ${submitterRole}` : ""}
                  </Text>
                ) : null}
                {dateStr ? <Text style={v2Styles.dateLine}>{dateStr}</Text> : null}
              </>
            ) : null}
          </View>
          <View style={v2Styles.offerStrip} testID="submission-my-offer">
            <Text style={v2Styles.offerLabel}>
              {isAdmin ? "DEALER OFFER" : "MY OFFER"}
            </Text>
            {item.dealer_offer_zar != null ? (
              <Text style={v2Styles.offerAmount} testID="submission-my-offer-amount">
                {fmtMoneyZar(item.dealer_offer_zar)}
              </Text>
            ) : (
              <Text style={v2Styles.offerAmountMuted}>Not set</Text>
            )}
          </View>
        </TouchableOpacity>
      );
    }

    return (
      <TouchableOpacity
        testID={`submission-card-${item.id}`}
        style={styles.card}
        onPress={() => router.push({ pathname: "/(app)/vehicle/[id]", params: { id: item.id, from: "/(app)/submissions" } } as any)}
        activeOpacity={0.9}
      >
        {/* Hero photo — full card width, 16:9ish. Rounded top matches
            the card radius via the parent's overflow:"hidden". */}
        <View style={styles.heroImgWrap} testID="submission-hero">
          {item.front_photo ? (
            <Image source={{ uri: item.front_photo }} style={styles.heroImg} resizeMode="cover" />
          ) : (
            <View style={[styles.heroImg, styles.heroImgEmpty]}>
              <Ionicons name="car-outline" size={48} color={colors.textDisabled} />
            </View>
          )}
          {item.reference ? (
            <View style={styles.heroRefBadge} testID="submission-ref-badge">
              <Text style={styles.heroRefBadgeTxt}>{item.reference}</Text>
            </View>
          ) : null}
        </View>

        <View style={styles.cardBody}>
          {/* Title stack — bold year+make on line 1, regular model+trim on line 2. */}
          <Text style={styles.cardTitleBig} numberOfLines={1} testID="submission-title">
            {titleTop}
          </Text>
          {titleBottom ? (
            <Text style={styles.cardSubtitleBig} numberOfLines={2}>
              {titleBottom}
            </Text>
          ) : null}
          {_mmCode ? (
            <Text style={styles.cardMmLine} testID="submission-mm-code-big">
              MM {_mmCode}
            </Text>
          ) : null}

          {/* Clean meta row — mileage + colour only. */}
          <View style={styles.cleanMetaRow}>
            <View style={styles.cleanMetaItem}>
              <Ionicons name="speedometer-outline" size={13} color={colors.textSecondary} />
              <Text style={styles.cleanMetaTxt}>{fmtKm(item.mileage)}</Text>
            </View>
            {item.colour ? (
              <View style={styles.cleanMetaItem}>
                <Ionicons name="color-palette-outline" size={13} color={colors.textSecondary} />
                <Text style={styles.cleanMetaTxt}>{item.colour}</Text>
              </View>
            ) : null}
          </View>

          {/* Submitter + date — admin sees dealership, dealer sees the
              teammate who captured the valuation. */}
          {isAdmin && item.dealer_name ? (
            <View style={styles.dealerRow}>
              <Ionicons name="business-outline" size={12} color={colors.textSecondary} />
              <Text style={styles.dealerText} numberOfLines={1}>
                {item.dealer_name}
                {item.company_name ? ` · ${item.company_name}` : ""}
                {item.created_at ? ` · ${(item.created_at || "").slice(0, 10)}` : ""}
              </Text>
            </View>
          ) : null}
          {!isAdmin && item.submitted_by_name ? (
            <View style={styles.dealerRow}>
              <Ionicons name="person-circle-outline" size={12} color={colors.textSecondary} />
              <Text style={styles.dealerText} numberOfLines={1}>
                {item.submitted_by_name}
                {item.submitted_by_job_title ? ` · ${item.submitted_by_job_title}` : ""}
                {item.created_at ? ` · ${(item.created_at || "").slice(0, 10)}` : ""}
              </Text>
            </View>
          ) : null}

          {/* MY OFFER bar — the headline bottom-of-card affordance.
              Full-width, emerald accent, visually heavier than any
              other row. "Not set" when the dealer hasn't recorded an
              offer yet. Admins see the dealership's offer under the
              same bar but labelled "Dealer Offer". */}
          <View style={styles.myOfferBar} testID="submission-my-offer">
            <View style={styles.myOfferDot} />
            <Text style={styles.myOfferLabel}>
              {isAdmin ? "DEALER OFFER" : "MY OFFER"}
            </Text>
            {item.dealer_offer_zar != null ? (
              <Text style={styles.myOfferAmount} testID="submission-my-offer-amount">
                {fmtMoneyZar(item.dealer_offer_zar)}
              </Text>
            ) : (
              <Text style={styles.myOfferAmountMuted}>Not set</Text>
            )}
          </View>
        </View>
      </TouchableOpacity>
    );
  };

  // ---- Grid card renderer (WeBuyCars-style — web only) --------------
  // Image-forward layout with the front photo at the top, title + meta
  // beneath, and a subtle price/status footer. Mirrors the same visual
  // language as `Give Cover`, minus the Offer/Decline action bar since
  // this is the dealer's own submission catalogue, not the pricing-
  // agent inbox. Tapping any card opens the vehicle detail.
  const renderGridCard = (item: Submission) => {
    const gridColWidth = `${(100 / effectiveGridColumns).toFixed(4)}%` as any;
    // Feb 2027: the deal-outcome overlay chip, SUBJECT TO VIEW
    // ribbon and condition rating were removed from this grid card
    // alongside the list-card redesign — the filter tile silo above
    // tells the dealer where each submission sits.
    return (
      <View
        key={item.id}
        style={[styles.gridCol, { width: gridColWidth }]}
      >
        <TouchableOpacity
          testID={`submission-card-${item.id}`}
          onPress={() => router.push({ pathname: "/(app)/vehicle/[id]", params: { id: item.id, from: "/(app)/submissions" } } as any)}
          activeOpacity={0.92}
          style={[
            styles.gridCard,
            { backgroundColor: colors.paper, borderColor: colors.border },
          ]}
        >
          {/* Front image — 4:3 aspect matches the Give Cover grid. */}
          <View style={styles.gridImgWrap}>
            {item.front_photo ? (
              <Image
                source={{ uri: item.front_photo }}
                style={styles.gridImg}
                resizeMode="cover"
              />
            ) : (
              <View style={[styles.gridImg, styles.gridImgEmpty, { backgroundColor: colors.bg }]}>
                <Ionicons name="car-outline" size={44} color={colors.textDisabled} />
              </View>
            )}
            {item.reference ? (
              <View style={styles.gridRefBadge}>
                <Text style={styles.gridRefBadgeText}>{item.reference}</Text>
              </View>
            ) : null}
            {/* Workflow status badge (PRICED / PENDING / NO OFFER) was
                already removed Nov 2026. The deal-outcome pill, the
                SUBJECT TO VIEW ribbon, and the condition rating were
                also stripped from this grid card in the Feb 2027
                redesign — the filter tile silo above tells the dealer
                where each submission sits, so these chips on the
                image overlay were redundant and visually noisy. */}
          </View>

          {/* Text stack — title, meta chips. Vehicle title is split
              into TWO lines everywhere in the app:
                • bold `year + make` (e.g. "2021 Land Rover")
                • lighter `derivative` line below (falls back to model)
              This avoids the previous duplication where derivative
              appeared both in the title and as a subtitle. */}
          <View style={styles.gridBody}>
            <Text style={[styles.gridTitle, { color: colors.text }]} numberOfLines={1}>
              {item.year} {item.make_name}
            </Text>
            {item.derivative_name || item.model_name ? (
              <Text
                style={[styles.gridDeriv, { color: colors.textSecondary }]}
                numberOfLines={2}
              >
                {item.derivative_name || item.model_name}
              </Text>
            ) : null}
            {(() => {
              const mm = resolveSubMmCode(item);
              return mm ? (
                <Text style={styles.gridMmLine} testID="submission-mm-code-grid">
                  MM {mm}
                </Text>
              ) : null;
            })()}
            <View style={styles.gridMetaRow}>
              <View style={styles.gridMetaChip}>
                <Ionicons name="speedometer-outline" size={11} color={colors.textSecondary} />
                <Text style={[styles.gridMetaChipText, { color: colors.textSecondary }]}>
                  {item.mileage.toLocaleString()} km
                </Text>
              </View>
              <View style={styles.gridMetaChip}>
                <Ionicons name="color-palette-outline" size={11} color={colors.textSecondary} />
                <Text style={[styles.gridMetaChipText, { color: colors.textSecondary }]}>
                  {item.colour}
                </Text>
              </View>
            </View>

            {/* Unified offers footer — same visual language as the
                list card so dealers see the same grouped TradeAPP / Cover
                Offer / My Offer panel across both views. */}
            <View style={styles.offersPanel}>
              {item.status === "priced" && item.price !== null ? (
                <View style={styles.offersRow}>
                  <View style={[styles.offersDot, { backgroundColor: TRADEAPP_OFFER_ACCENT }]} />
                  <Text style={styles.offersRowLabel}>TradeAPP Offer</Text>
                  <Text style={[styles.offersRowValue, { color: colors.text, fontSize: 14 }]}>
                    R {item.price.toLocaleString()}
                  </Text>
                </View>
              ) : item.status === "declined" ? (
                <View style={styles.offersRow}>
                  <View style={[styles.offersDot, { backgroundColor: TRADEAPP_OFFER_ACCENT }]} />
                  <Text style={styles.offersRowLabel}>TradeAPP Offer</Text>
                  <Text style={[styles.offersRowValueMuted, { color: colors.textSecondary }]}>
                    No offer
                  </Text>
                </View>
              ) : (
                <View style={styles.offersRow}>
                  <View style={[styles.offersDot, { backgroundColor: TRADEAPP_OFFER_ACCENT }]} />
                  <Text style={styles.offersRowLabel}>TradeAPP Offer</Text>
                  <Text style={[styles.offersRowValueMuted, { color: colors.textSecondary }]}>
                    Awaiting
                  </Text>
                </View>
              )}
              {item.highest_cover_zar != null ? (
                <View style={[styles.offersRow, styles.offersRowDivider]}>
                  <View style={[styles.offersDot, { backgroundColor: COVER_OFFER_ACCENT }]} />
                  <Text style={styles.offersRowLabel}>Cover Offer</Text>
                  <Text style={[styles.offersRowValue, { color: COVER_OFFER_ACCENT, fontSize: 14 }]}>
                    R {item.highest_cover_zar.toLocaleString()}
                  </Text>
                </View>
              ) : null}
              <View
                style={[
                  styles.offersMyRow,
                  styles.offersMyRowWithDivider,
                  { backgroundColor: MY_OFFER_ACCENT + "12" },
                ]}
              >
                <View style={[styles.offersDot, { backgroundColor: MY_OFFER_ACCENT }]} />
                <Text style={[styles.offersRowLabel, { color: MY_OFFER_ACCENT }]}>
                  {isAdmin ? "Dealer Offer" : "My Offer"}
                </Text>
                {item.dealer_offer_zar != null ? (
                  <Text style={[styles.offersRowValue, { color: MY_OFFER_ACCENT, fontSize: 14 }]}>
                    R {item.dealer_offer_zar.toLocaleString()}
                  </Text>
                ) : (
                  <Text style={[styles.offersRowValueMuted, { color: MY_OFFER_ACCENT + "99" }]}>
                    Not set
                  </Text>
                )}
              </View>
            </View>
          </View>
        </TouchableOpacity>
      </View>
    );
  };

  // ─── Rev C — dealer desktop web filtered / sorted items ──────────
  // Pure in-memory filter + sort over the already-loaded `items`
  // array. Zero new API calls. All reads defensive so a missing
  // field never throws.
  const webDeskFilteredItems = useMemo(() => {
    if (isAdmin) return [] as Submission[]; // branch only renders for dealers
    const q = webDeskSearch.trim().toLowerCase();
    const arr = items.filter((s) => {
      // Tab (deal bucket) filter — "all" skips bucketing.
      if (webDeskTab !== "all") {
        if (computeDealBucket(s) !== webDeskTab) return false;
      }
      // Search filter — case-insensitive across reference / year /
      // make / model / derivative. Submission payload doesn't carry
      // VIN at list-level, so VIN search quietly matches nothing;
      // zero new API calls per the brief.
      if (q) {
        const hay = [
          s.reference,
          s.year,
          s.make_name,
          s.model_name,
          s.derivative_name,
        ]
          .filter(Boolean)
          .join(" ")
          .toLowerCase();
        if (!hay.includes(q)) return false;
      }
      // "No offer recorded" toggle — explicit null/undefined check.
      if (webDeskFilterNoOffer) {
        if (s.dealer_offer_zar != null) return false;
      }
      // "Missing details" toggle — any required identity field blank.
      if (webDeskFilterMissingDetails) {
        if (s.year && s.make_name && s.model_name) return false;
      }
      return true;
    });
    const dir = webDeskSortDir === "asc" ? 1 : -1;
    const cmpStr = (a: string, b: string) =>
      a.toLowerCase().localeCompare(b.toLowerCase());
    arr.sort((a, b) => {
      switch (webDeskSortKey) {
        case "vehicle": {
          const at = `${a?.year ?? ""} ${a?.make_name ?? ""} ${a?.model_name ?? ""}`;
          const bt = `${b?.year ?? ""} ${b?.make_name ?? ""} ${b?.model_name ?? ""}`;
          return dir * cmpStr(at, bt);
        }
        case "mileage":
          return dir * ((a?.mileage ?? 0) - (b?.mileage ?? 0));
        case "condition":
          return dir * ((a?.condition ?? 0) - (b?.condition ?? 0));
        case "recon": {
          // Null-last sort — rows without a recon total sink to the
          // bottom regardless of asc/desc direction.
          const av = a?.recon_total_zar;
          const bv = b?.recon_total_zar;
          if (av == null && bv == null) return 0;
          if (av == null) return 1;
          if (bv == null) return -1;
          return dir * (av - bv);
        }
        case "offer":
          return (
            dir *
            ((a?.dealer_offer_zar ?? -1) - (b?.dealer_offer_zar ?? -1))
          );
        case "status": {
          const order: Record<DealBucket, number> = {
            pending: 0,
            deal_done: 1,
            no_deal: 2,
          };
          return (
            dir * (order[computeDealBucket(a)] - order[computeDealBucket(b)])
          );
        }
        case "submitted":
        default: {
          const at = a?.created_at ?? "";
          const bt = b?.created_at ?? "";
          return dir * cmpStr(at, bt);
        }
      }
    });
    return arr;
  }, [
    isAdmin,
    items,
    webDeskTab,
    webDeskSearch,
    webDeskFilterNoOffer,
    webDeskFilterMissingDetails,
    webDeskSortKey,
    webDeskSortDir,
  ]);

  // Live tab counts (computed off the same `items` array for cohesion).
  const webDeskTabCounts = useMemo(() => {
    if (isAdmin) return { all: 0, pending: 0, deal_done: 0, no_deal: 0 };
    const c = { all: items.length, pending: 0, deal_done: 0, no_deal: 0 };
    items.forEach((s) => {
      const b = computeDealBucket(s);
      c[b] += 1;
    });
    return c;
  }, [items, isAdmin]);

  const filtersActive =
    !!webDeskSearch.trim() ||
    webDeskFilterNoOffer ||
    webDeskFilterMissingDetails ||
    webDeskTab !== "pending";

  // ─── Rev C — Dealer desktop web early return ─────────────────────
  // Entire new layout for dealers on wide web. Admin desktop still
  // falls through to the existing table below. Native + narrow web
  // never evaluate this branch (gate by width + Platform).
  if (Platform.OS === "web" && width >= 1024 && !isAdmin) {
    return (
      <SafeAreaView style={webDeskStyles.safe} edges={["top"]}>
        <ScrollView contentContainerStyle={webDeskStyles.scroll}>
          {/* Header */}
          <View
            style={webDeskStyles.headerRow}
            testID="web-submissions-header"
          >
            <View style={{ flex: 1, minWidth: 240 }}>
              <Text style={webDeskStyles.title}>My Submissions</Text>
              <Text style={webDeskStyles.count}>
                {items.length} {items.length === 1 ? "vehicle" : "vehicles"}
              </Text>
              <Text style={webDeskStyles.subtitle}>
                Review your vehicles, offers and deal progress.
              </Text>
            </View>
            <TouchableOpacity
              testID="header-new-submission-button"
              onPress={() => router.push("/(app)/submit" as any)}
              style={webDeskStyles.newBtn}
              activeOpacity={0.85}
            >
              <Ionicons name="add" size={16} color="#0C0C0C" />
              <Text style={webDeskStyles.newBtnText}>New submission</Text>
            </TouchableOpacity>
          </View>

          {/* Tabs */}
          <View style={webDeskStyles.tabsRow}>
            {(
              [
                { key: "all", label: "All", n: webDeskTabCounts.all },
                { key: "pending", label: "Pending", n: webDeskTabCounts.pending },
                { key: "deal_done", label: "Deal done", n: webDeskTabCounts.deal_done },
                { key: "no_deal", label: "No deal", n: webDeskTabCounts.no_deal },
              ] as { key: WebDeskTab; label: string; n: number }[]
            ).map((t) => {
              const active = webDeskTab === t.key;
              const slug =
                t.key === "deal_done"
                  ? "deal-done"
                  : t.key === "no_deal"
                    ? "no-deal"
                    : t.key;
              return (
                <TouchableOpacity
                  key={t.key}
                  testID={`web-submissions-tabs-${slug}`}
                  onPress={() => setWebDeskTab(t.key)}
                  activeOpacity={0.8}
                  style={[
                    webDeskStyles.tab,
                    active && webDeskStyles.tabActive,
                  ]}
                >
                  <Text
                    style={[
                      webDeskStyles.tabLabel,
                      active && webDeskStyles.tabLabelActive,
                    ]}
                  >
                    {t.label}
                  </Text>
                  <View style={webDeskStyles.tabCount}>
                    <Text style={webDeskStyles.tabCountTxt}>{t.n}</Text>
                  </View>
                </TouchableOpacity>
              );
            })}
          </View>

          {/* Filters row */}
          <View style={webDeskStyles.filtersRow}>
            <View style={webDeskStyles.searchWrap}>
              <Ionicons name="search" size={16} color="#E5E5E5" />
              <TextInputProxy
                value={webDeskSearch}
                onChangeText={setWebDeskSearch}
                placeholder="Search vehicle, reference or VIN"
                placeholderColor="#8E8E8E"
                testID="web-submissions-search"
              />
            </View>
            <TouchableOpacity
              testID="web-submissions-filter-no-offer"
              onPress={() => setWebDeskFilterNoOffer((v) => !v)}
              activeOpacity={0.85}
              style={[
                webDeskStyles.filterPill,
                webDeskFilterNoOffer && webDeskStyles.filterPillActive,
              ]}
            >
              <Ionicons
                name="document-outline"
                size={13}
                color={webDeskFilterNoOffer ? "#0C0C0C" : "#E5E5E5"}
              />
              <Text
                style={[
                  webDeskStyles.filterPillTxt,
                  webDeskFilterNoOffer && webDeskStyles.filterPillTxtActive,
                ]}
              >
                No offer recorded
              </Text>
            </TouchableOpacity>
            <TouchableOpacity
              testID="web-submissions-filter-missing-details"
              onPress={() => setWebDeskFilterMissingDetails((v) => !v)}
              activeOpacity={0.85}
              style={[
                webDeskStyles.filterPill,
                webDeskFilterMissingDetails && webDeskStyles.filterPillActive,
              ]}
            >
              <Ionicons
                name="warning-outline"
                size={13}
                color={webDeskFilterMissingDetails ? "#0C0C0C" : "#E5E5E5"}
              />
              <Text
                style={[
                  webDeskStyles.filterPillTxt,
                  webDeskFilterMissingDetails &&
                    webDeskStyles.filterPillTxtActive,
                ]}
              >
                Missing details
              </Text>
            </TouchableOpacity>
            <TouchableOpacity
              testID="web-submissions-sort"
              onPress={() =>
                setWebDeskSortDir((d) => (d === "asc" ? "desc" : "asc"))
              }
              activeOpacity={0.85}
              style={webDeskStyles.sortBtn}
            >
              <Text style={webDeskStyles.sortBtnTxt}>
                Submitted:{" "}
                {webDeskSortDir === "desc" ? "newest" : "oldest"}
              </Text>
              <Ionicons
                name={
                  webDeskSortDir === "desc" ? "chevron-down" : "chevron-up"
                }
                size={13}
                color="#E5E5E5"
              />
            </TouchableOpacity>
          </View>

          {/* Showing N count */}
          <Text style={webDeskStyles.showingLine}>
            Showing {webDeskFilteredItems.length} submission
            {webDeskFilteredItems.length === 1 ? "" : "s"}
          </Text>

          {/* Loading / empty states */}
          {loading ? (
            <View style={webDeskStyles.center}>
              <ActivityIndicator color="#E5E5E5" />
            </View>
          ) : items.length === 0 ? (
            <View
              style={webDeskStyles.emptyCard}
              testID="web-submissions-empty-no-submissions"
            >
              <Ionicons name="car-outline" size={48} color="#B9B9B9" />
              <Text style={webDeskStyles.emptyTitle}>No submissions yet</Text>
              <Text style={webDeskStyles.emptyBody}>
                Submit your first vehicle for pricing.
              </Text>
              <TouchableOpacity
                onPress={() => router.push("/(app)/submit" as any)}
                style={webDeskStyles.newBtn}
                activeOpacity={0.85}
              >
                <Ionicons name="add" size={16} color="#0C0C0C" />
                <Text style={webDeskStyles.newBtnText}>Submit a vehicle</Text>
              </TouchableOpacity>
            </View>
          ) : webDeskFilteredItems.length === 0 ? (
            <View
              style={webDeskStyles.emptyCard}
              testID="web-submissions-empty-no-matches"
            >
              <Ionicons name="search" size={40} color="#B9B9B9" />
              <Text style={webDeskStyles.emptyTitle}>No matches</Text>
              <Text style={webDeskStyles.emptyBody}>
                Try a different search or clear the active filters.
              </Text>
              {filtersActive ? (
                <TouchableOpacity
                  onPress={() => {
                    setWebDeskSearch("");
                    setWebDeskFilterNoOffer(false);
                    setWebDeskFilterMissingDetails(false);
                    setWebDeskTab("pending");
                  }}
                  style={webDeskStyles.resetBtn}
                  activeOpacity={0.85}
                >
                  <Text style={webDeskStyles.resetBtnTxt}>Reset filters</Text>
                </TouchableOpacity>
              ) : null}
            </View>
          ) : (
            <>
              {/* Column header row */}
              <View style={webDeskStyles.colHeadRow}>
                {/* Thumb spacer — matches the 96px thumbCol in each data row
                    so every header cell sits directly above its matching data
                    cell. Without this, all non-Vehicle headers were offset
                    ~108px to the left of their data. */}
                <View style={webDeskStyles.colHeadThumbSpacer} />
                {(
                  [
                    { k: "vehicle", label: "Vehicle", flex: 3, align: "left" },
                    { k: "mileage", label: "Mileage", width: 120, align: "center" },
                    { k: "condition", label: "Condition", width: 140, align: "center" },
                    { k: "recon", label: "Recon est.", width: 110, align: "center" },
                    { k: "offer", label: "My offer", width: 130, align: "center" },
                    { k: "status", label: "Status", width: 120, align: "center" },
                    // Phase 2 (Nov 2026): Submitted-by column. Not sortable
                    // — the current sort set is purely numeric/date/status;
                    // sorting by a free-text name doesn't match the usage
                    // patterns dealers have described. Rendered as a
                    // non-pressable `View` so the sort affordance is
                    // absent (consistent signal to the user).
                    { k: "submitted_by", label: "Submitted by", width: 150, align: "center", sortable: false },
                    { k: "submitted", label: "Submitted", width: 120, align: "center" },
                  ] as {
                    k: WebDeskSortKey | "submitted_by";
                    label: string;
                    flex?: number;
                    width?: number;
                    align: "left" | "center";
                    sortable?: boolean;
                  }[]
                ).map((c) => {
                  const isSortable = c.sortable !== false;
                  const active = isSortable && webDeskSortKey === (c.k as WebDeskSortKey);
                  const dirIcon = !active
                    ? "swap-vertical"
                    : webDeskSortDir === "asc"
                      ? "caret-up"
                      : "caret-down";
                  // Non-sortable columns render as a plain View (no onPress,
                  // no sort chevron) so the header reads as a label only.
                  const Container: any = isSortable ? TouchableOpacity : View;
                  return (
                    <Container
                      key={c.k}
                      {...(isSortable
                        ? {
                            activeOpacity: 0.75,
                            onPress: () => webDeskToggleSort(c.k as WebDeskSortKey),
                          }
                        : {})}
                      style={[
                        webDeskStyles.colHeadCell,
                        c.flex ? { flex: c.flex } : null,
                        c.width ? { width: c.width } : null,
                        c.align === "center" ? { justifyContent: "center" as any } : null,
                      ]}
                    >
                      <Text
                        style={[
                          webDeskStyles.colHeadTxt,
                          active && { color: "#F5F5F5" },
                        ]}
                      >
                        {c.label}
                      </Text>
                      {isSortable ? (
                        <Ionicons
                          name={dirIcon as any}
                          size={11}
                          color={active ? "#F5F5F5" : "#B9B9B9"}
                        />
                      ) : null}
                    </Container>
                  );
                })}
              </View>

              {/* Rows */}
              {webDeskFilteredItems.map((item) => {
                const open = !!webDeskQuickView[item.id];
                const detailsMissing =
                  !item.year || !item.make_name || !item.model_name;
                const titleTop = detailsMissing
                  ? "Vehicle details missing"
                  : [item.year, item.make_name, item.model_name]
                      .filter(Boolean)
                      .join(" ");
                const titleBottom =
                  item.derivative_name && item.model_name
                    ? item.derivative_name
                        .toUpperCase()
                        .startsWith(item.model_name.toUpperCase())
                      ? item.derivative_name
                          .slice(item.model_name.length)
                          .trim() || item.derivative_name
                      : item.derivative_name
                    : item.derivative_name || "";
                const _mmCodeW = resolveSubMmCode(item);
                const bucket = computeDealBucket(item);
                const statusTxt =
                  bucket === "deal_done"
                    ? "Deal done"
                    : bucket === "no_deal"
                      ? "No deal"
                      : "Pending";
                const statusDotColor =
                  bucket === "deal_done"
                    ? "#4ADE80"
                    : bucket === "no_deal"
                      ? "#EF4444"
                      : "#B9B9B9";
                const submittedWhen = (() => {
                  if (!item.created_at) return { date: "—", ago: "" };
                  try {
                    const d = new Date(String(item.created_at));
                    const date = d.toLocaleDateString("en-ZA", {
                      day: "2-digit",
                      month: "short",
                      year: "numeric",
                    });
                    const diffMs = Date.now() - d.getTime();
                    const days = Math.floor(diffMs / 86_400_000);
                    const ago =
                      days <= 0
                        ? "Today"
                        : days === 1
                          ? "Yesterday"
                          : `${days} days ago`;
                    return { date, ago };
                  } catch {
                    return {
                      date: String(item.created_at).slice(0, 10),
                      ago: "",
                    };
                  }
                })();
                const conditionScore =
                  typeof item.condition === "number"
                    ? item.condition.toFixed(1)
                    : "—";
                return (
                  <View
                    key={item.id}
                    style={webDeskStyles.rowCard}
                    testID={`web-submissions-row-${item.id}`}
                  >
                    <TouchableOpacity
                      activeOpacity={0.9}
                      onPress={() =>
                        router.push({
                          pathname: "/(app)/vehicle/[id]",
                          params: {
                            id: item.id,
                            from: "/(app)/submissions",
                          },
                        } as any)
                      }
                      style={webDeskStyles.rowBody}
                    >
                      {/* Thumb — contain to letterbox mixed-aspect photos */}
                      <View style={webDeskStyles.thumbCol}>
                        {item.front_photo ? (
                          <Image
                            source={{ uri: item.front_photo }}
                            style={webDeskStyles.thumb}
                            resizeMode="contain"
                          />
                        ) : (
                          <View
                            style={[
                              webDeskStyles.thumb,
                              webDeskStyles.thumbEmpty,
                            ]}
                          >
                            <Ionicons
                              name="car-outline"
                              size={28}
                              color="#B9B9B9"
                            />
                          </View>
                        )}
                      </View>
                      {/* Vehicle */}
                      <View style={[webDeskStyles.cell, { flex: 3 }]}>
                        <View style={webDeskStyles.vehRowInner}>
                          {(() => {
                            // Make-icon pack (Oct 2026): 63 real emblems
                            // registered in `getMakeIcon`; placeholders /
                            // unknown makes resolve to `null` so this cell
                            // falls back to text-only without a broken box.
                            // Phase 2 (Nov 2026): bumped from 28 px to a
                            // 56 px tile with the emblem at 44 px so the
                            // transparent padding varies across brand
                            // files don't make smaller emblems (e.g.
                            // VW roundel) look lost.
                            const _makeIcon = getMakeIcon(item.make_name);
                            return _makeIcon ? (
                              <View style={webDeskStyles.rowMakeTile}>
                                <Image
                                  testID={`web-submissions-row-makeicon-${item.id}`}
                                  source={_makeIcon}
                                  style={webDeskStyles.rowMakeIcon}
                                  resizeMode="contain"
                                  accessibilityLabel={item.make_name ?? undefined}
                                />
                              </View>
                            ) : null;
                          })()}
                          <View style={webDeskStyles.vehTextCol}>
                            <Text
                              style={webDeskStyles.vehTitle}
                              numberOfLines={2}
                            >
                              {titleTop}
                            </Text>
                            {titleBottom ? (
                              <Text
                                style={webDeskStyles.vehSubtitle}
                                numberOfLines={2}
                              >
                                {titleBottom}
                              </Text>
                            ) : null}
                            {_mmCodeW ? (
                              <Text
                                style={webDeskStyles.vehMmLine}
                                numberOfLines={1}
                                testID="web-submission-mm-code"
                              >
                                MM {_mmCodeW}
                              </Text>
                            ) : null}
                            <View style={webDeskStyles.refRow}>
                              <Text style={webDeskStyles.vehRef}>
                                {item.reference || "—"}
                              </Text>
                              {detailsMissing ? (
                                <View style={webDeskStyles.missingChip}>
                                  <Text style={webDeskStyles.missingChipTxt}>
                                    Details missing
                                  </Text>
                                </View>
                              ) : null}
                            </View>
                          </View>
                        </View>
                      </View>
                      {/* Mileage */}
                      <View style={[webDeskStyles.cell, { width: 120, alignItems: "center" }]}>
                        <Text style={webDeskStyles.cellValue}>
                          {fmtKm(item?.mileage)}
                        </Text>
                      </View>
                      {/* Condition */}
                      <View style={[webDeskStyles.cell, { width: 140, alignItems: "center" }]}>
                        <Text style={webDeskStyles.conditionScore}>
                          {conditionScore}
                          <Text style={webDeskStyles.conditionDenom}>
                            {" "}
                            / 10
                          </Text>
                        </Text>
                        <View style={webDeskStyles.conditionTiles}>
                          {(
                            [
                              item.condition_mechanical,
                              item.condition_cosmetic,
                              item.condition_interior,
                              item.condition_general,
                            ] as (number | null | undefined)[]
                          ).map((v, i) => (
                            <View
                              key={i}
                              style={webDeskStyles.conditionTile}
                            >
                              <Text style={webDeskStyles.conditionTileTxt}>
                                {typeof v === "number" ? String(v) : "—"}
                              </Text>
                            </View>
                          ))}
                        </View>
                      </View>
                      {/* Recon est. — Rev C: now reads server-side alias */}
                      <View style={[webDeskStyles.cell, { width: 110, alignItems: "center" }]}>
                        {item.recon_total_zar != null ? (
                          <Text style={webDeskStyles.cellValue}>
                            {fmtMoneyZar(item.recon_total_zar)}
                          </Text>
                        ) : (
                          <Text style={webDeskStyles.cellMuted}>—</Text>
                        )}
                      </View>
                      {/* My offer */}
                      <View style={[webDeskStyles.cell, { width: 130, alignItems: "center" }]}>
                        {item.dealer_offer_zar != null ? (
                          <Text style={webDeskStyles.cellValueBold}>
                            {fmtMoneyZar(item.dealer_offer_zar)}
                          </Text>
                        ) : (
                          <Text style={webDeskStyles.cellMuted}>Not set</Text>
                        )}
                      </View>
                      {/* Status */}
                      <View style={[webDeskStyles.cell, { width: 120, alignItems: "center" }]}>
                        <View style={webDeskStyles.statusChip}>
                          <View
                            style={[
                              webDeskStyles.statusDot,
                              { backgroundColor: statusDotColor },
                            ]}
                          />
                          <Text style={webDeskStyles.statusTxt}>
                            {statusTxt}
                          </Text>
                        </View>
                      </View>
                      {/* Submitted by — Phase 2 (Nov 2026). Reads the
                          `submitted_by_name` field persisted at submit
                          time (NOT the currently-logged-in user). Shows
                          an em-dash when absent so the column renders
                          cleanly without a "Unknown" / stale-user leak. */}
                      <View style={[webDeskStyles.cell, { width: 150, alignItems: "center" }]}>
                        {item.submitted_by_name &&
                        String(item.submitted_by_name).trim() ? (
                          <Text
                            style={webDeskStyles.cellValue}
                            numberOfLines={1}
                            testID={`web-submissions-row-submitted-by-${item.id}`}
                          >
                            {String(item.submitted_by_name).trim()}
                          </Text>
                        ) : (
                          <Text style={webDeskStyles.cellMuted}>—</Text>
                        )}
                      </View>
                      {/* Submitted */}
                      <View style={[webDeskStyles.cell, { width: 120, alignItems: "center" }]}>
                        <Text style={webDeskStyles.cellValue}>
                          {submittedWhen.date}
                        </Text>
                        {submittedWhen.ago ? (
                          <Text style={webDeskStyles.cellMuted}>
                            {submittedWhen.ago}
                          </Text>
                        ) : null}
                      </View>
                    </TouchableOpacity>
                    {/* Actions column */}
                    <View style={webDeskStyles.actionsCol}>
                      <TouchableOpacity
                        testID={`web-submissions-row-${item.id}-view`}
                        onPress={() =>
                          router.push({
                            pathname: "/(app)/vehicle/[id]",
                            params: {
                              id: item.id,
                              from: "/(app)/submissions",
                            },
                          } as any)
                        }
                        activeOpacity={0.85}
                        style={webDeskStyles.viewBtn}
                      >
                        <Text style={webDeskStyles.viewBtnTxt}>
                          View valuation →
                        </Text>
                      </TouchableOpacity>
                      <TouchableOpacity
                        testID={`web-submissions-row-${item.id}-quickview-toggle`}
                        onPress={(e: any) => {
                          try {
                            e?.stopPropagation?.();
                          } catch (e) { console.warn("Ignored error:", e); }
                          setWebDeskQuickView((cur) => ({
                            ...cur,
                            [item.id]: !cur[item.id],
                          }));
                        }}
                        activeOpacity={0.85}
                        style={webDeskStyles.quickBtn}
                      >
                        <Text style={webDeskStyles.quickBtnTxt}>
                          Quick view {open ? "↑" : "⌄"}
                        </Text>
                      </TouchableOpacity>
                    </View>
                    {/* Quick-view disclosure panel */}
                    {open ? (
                      <View
                        testID={`web-submissions-row-${item.id}-quickview-panel`}
                        style={webDeskStyles.quickPanel}
                      >
                        <Text style={webDeskStyles.quickPanelLabel}>
                          QUICK VIEW · {item.reference || "—"}
                        </Text>
                        <View style={webDeskStyles.quickPanelCols}>
                          <View style={webDeskStyles.quickCol}>
                            <View style={webDeskStyles.quickColHead}>
                              <Ionicons
                                name="car-outline"
                                size={14}
                                color="#E5E5E5"
                              />
                              <Text style={webDeskStyles.quickColTitle}>
                                Vehicle details
                              </Text>
                            </View>
                            <WebQuickKV
                              label="Transmission"
                              value={(item as any)?.transmission || "—"}
                            />
                            <WebQuickKV
                              label="Fuel type"
                              value={(item as any)?.fuel_type || "—"}
                            />
                            <WebQuickKV
                              label="Colour"
                              value={item.colour || "—"}
                            />
                            <WebQuickKV
                              label="Licence disk"
                              value={
                                (item as any)?.license_disk_status || "Not available"
                              }
                            />
                            <WebQuickKV
                              label="Photos"
                              value={
                                item.front_photo ? "At least 1" : "Not available"
                              }
                            />
                          </View>
                          <View style={webDeskStyles.quickCol}>
                            <View style={webDeskStyles.quickColHead}>
                              <Ionicons
                                name="construct-outline"
                                size={14}
                                color="#E5E5E5"
                              />
                              <Text style={webDeskStyles.quickColTitle}>
                                Condition & Recon
                              </Text>
                            </View>
                            <WebQuickKV
                              label="Overall score"
                              value={
                                typeof item.condition === "number"
                                  ? `${item.condition.toFixed(1)} / 10`
                                  : "Not available"
                              }
                            />
                            <WebQuickKV
                              label="Previous accident"
                              value="Not available"
                            />
                            <WebQuickKV
                              label="Paint evidence"
                              value="Not available"
                            />
                            <WebQuickKV
                              label="Recon total"
                              value={
                                item.recon_total_zar != null
                                  ? fmtMoneyZar(item.recon_total_zar)
                                  : "Not available"
                              }
                            />
                          </View>
                          <View style={webDeskStyles.quickCol}>
                            <View style={webDeskStyles.quickColHead}>
                              <Ionicons
                                name="document-outline"
                                size={14}
                                color="#E5E5E5"
                              />
                              <Text style={webDeskStyles.quickColTitle}>
                                Submission & Reports
                              </Text>
                            </View>
                            <WebQuickKV
                              label="Submitted by"
                              value={item.submitted_by_name || "—"}
                            />
                            <WebQuickKV
                              label="Dealership"
                              value={item.company_name || item.dealer_name || "—"}
                            />
                            <WebQuickKV
                              label="VIN reports"
                              value="Open vehicle to view"
                            />
                            <WebQuickKV
                              label="AI analysis"
                              value="Open vehicle to view"
                            />
                          </View>
                        </View>
                      </View>
                    ) : null}
                  </View>
                );
              })}
            </>
          )}

          {/* Footer */}
          <View style={webDeskStyles.footer} testID="web-submissions-footer">
            <Text style={webDeskStyles.footerTxt}>
              © TradeAPP · My Submissions
            </Text>
            <Text style={webDeskStyles.footerTxt}>
              {items.length} total vehicle{items.length === 1 ? "" : "s"}
            </Text>
          </View>
        </ScrollView>
      </SafeAreaView>
    );
  }

  return (
    <SafeAreaView style={styles.safe} edges={["top"]}>
      {/* Slim brand strip so the logo is always visible above the header. */}
      <View style={styles.brandStrip}>
        <BrandLogo size="sm" linkToHome />
      </View>
      {Platform.OS !== "web" ? (
        <>
          {/* Feb 2026 native-only header: tight single row + slim flat tabs */}
          <View style={v2Styles.header}>
            <View style={{ flex: 1 }}>
              <Text style={v2Styles.headerTitle}>{isAdmin ? "TradeAPP Admin" : "My Submissions"}</Text>
              <Text style={v2Styles.headerSub}>
                {isAdmin
                  ? `${counts.incoming + counts.priced} active · ${counts.archived} archived`
                  : `${items.length} ${items.length === 1 ? "vehicle" : "vehicles"}`}
              </Text>
            </View>
            {!isAdmin ? (
              <TouchableOpacity
                testID="header-new-submission-button"
                style={v2Styles.newBtn}
                onPress={() => router.push("/(app)/submit" as any)}
              >
                <Ionicons name="add" size={16} color="#111111" />
                <Text style={v2Styles.newBtnTxt}>New</Text>
              </TouchableOpacity>
            ) : null}
          </View>
          {isAdmin ? (
            <View style={v2Styles.tabsRow}>
              {(["incoming", "priced"] as const).map((b) => {
                const active = bucket === b;
                const label = b === "incoming" ? "Incoming" : "Priced";
                const n = counts[b] || 0;
                return (
                  <TouchableOpacity
                    key={b}
                    testID={`silo-${b}`}
                    onPress={() => setBucket(b)}
                    style={v2Styles.tab}
                    activeOpacity={0.85}
                  >
                    <View style={v2Styles.tabInner}>
                      <Text style={[v2Styles.tabLabel, active && v2Styles.tabLabelActive]}>{label}</Text>
                      <View style={v2Styles.tabBadgeNeutral}>
                        <Text style={v2Styles.tabBadgeNeutralTxt}>{n}</Text>
                      </View>
                    </View>
                    {active ? <View style={v2Styles.tabUnderline} /> : null}
                  </TouchableOpacity>
                );
              })}
            </View>
          ) : null}
          {!loading && baseItems.length > 0 ? (
            <View style={v2Styles.tabsRow} testID="deal-filter-row">
              {([
                { key: "pending", label: "Pending", tone: "neutral" as const },
                { key: "deal_done", label: "Deal Done", tone: "done" as const },
                { key: "no_deal", label: "No Deal", tone: "no" as const },
              ]).map((c) => {
                const active = dealFilter === c.key;
                const n = dealCounts[c.key as DealBucket] || 0;
                const badgeStyle =
                  c.tone === "done" ? v2Styles.tabBadgeDone :
                  c.tone === "no"   ? v2Styles.tabBadgeNo   :
                                      v2Styles.tabBadgeNeutral;
                const badgeTxt =
                  c.tone === "done" ? v2Styles.tabBadgeDoneTxt :
                  c.tone === "no"   ? v2Styles.tabBadgeNoTxt   :
                                      v2Styles.tabBadgeNeutralTxt;
                return (
                  <TouchableOpacity
                    key={c.key}
                    testID={`deal-filter-${c.key}`}
                    onPress={() => setDealFilter(c.key as DealBucket)}
                    style={v2Styles.tab}
                    activeOpacity={0.85}
                  >
                    <View style={v2Styles.tabInner}>
                      <Text style={[v2Styles.tabLabel, active && v2Styles.tabLabelActive]}>{c.label}</Text>
                      <View style={badgeStyle}>
                        <Text style={badgeTxt}>{n}</Text>
                      </View>
                    </View>
                    {active ? <View style={v2Styles.tabUnderline} /> : null}
                  </TouchableOpacity>
                );
              })}
            </View>
          ) : null}
        </>
      ) : null}
      {Platform.OS === "web" ? (
        <>
        <View style={styles.header}>
        <View style={{ flex: 1 }}>
          <Text style={styles.greeting}>{isAdmin ? "TradeAPP Admin" : "My Submissions"}</Text>
          <Text style={styles.subGreeting}>
            {isAdmin
              ? `${counts.incoming + counts.priced} active · ${counts.archived} archived`
              : `${items.length} ${items.length === 1 ? "vehicle" : "vehicles"}`}
          </Text>
        </View>
        {!isAdmin ? (
          <TouchableOpacity
            testID="header-new-submission-button"
            style={styles.newBtn}
            onPress={() => router.push("/(app)/submit" as any)}
          >
            <Ionicons name="add" size={20} color={colors.onPrimary} />
            <Text style={styles.newBtnText}>New</Text>
          </TouchableOpacity>
        ) : null}
      </View>

      {isAdmin ? (
        <View style={styles.silosRow}>
          {(["incoming", "priced"] as const).map((b) => {
            const active = bucket === b;
            const label = b === "incoming" ? "Incoming" : "Priced";
            const n = counts[b] || 0;
            return (
              <TouchableOpacity
                key={b}
                testID={`silo-${b}`}
                onPress={() => setBucket(b)}
                style={[styles.silo, active && styles.siloActive]}
                activeOpacity={0.85}
              >
                <Text style={[styles.siloLabel, active && styles.siloLabelActive]}>{label}</Text>
                <View style={[styles.siloBadge, active && styles.siloBadgeActive]}>
                  <Text style={[styles.siloBadgeText, active && styles.siloBadgeTextActive]}>{n}</Text>
                </View>
              </TouchableOpacity>
            );
          })}
        </View>
      ) : null}

      {/* Deal-outcome filter tiles — three equal-flex tiles that
          collectively silo every submission into Pending / Deal Done
          / No Deal. The old "All" bucket was retired in Feb 2027 per
          Dave's redesign; dealers now see Pending by default on
          every screen mount (not persisted across sessions). Counts
          reflect the currently-scoped baseItems so the numbers
          always add up to the dealer's total. */}
      {!loading && baseItems.length > 0 ? (
        <View style={styles.dealFilterRow} testID="deal-filter-row">
          {([
            {
              key: "pending",
              label: "Pending",
              // Monochrome / neutral — tiles 1 of 3. The accent is the
              // theme's text colour so it reads white on dark theme,
              // black on light theme, without flagging anything as a
              // positive or negative outcome.
              tint: colors.text,
            },
            {
              key: "deal_done",
              label: "Deal Done",
              tint: DONE_DEAL_GREEN,
            },
            {
              key: "no_deal",
              label: "No Deal",
              tint: colors.danger,
            },
          ] as { key: DealBucket; label: string; tint: string }[]).map((c) => {
            const active = dealFilter === c.key;
            const n = dealCounts[c.key] || 0;
            // Persistent accent colouring per Change 12. The border +
            // label + count badge always take the tile's intrinsic
            // tint; selection just intensifies the stroke and adds a
            // soft fill. Unselected tiles keep a muted border/text so
            // dealers can still read the colour code.
            const borderColor = active ? c.tint : c.tint + "99";
            const textColor = active ? c.tint : c.tint + "CC";
            const borderWidth = active ? 2.5 : 1.5;
            const fillColor = active ? c.tint + "26" : "transparent";
            const countBg = c.tint + (active ? "33" : "22");
            return (
              <TouchableOpacity
                key={c.key}
                testID={`deal-filter-${c.key}`}
                onPress={() => setDealFilter(c.key)}
                accessibilityRole="button"
                accessibilityState={{ selected: active }}
                style={[
                  styles.filterTile,
                  {
                    borderColor,
                    borderWidth,
                    backgroundColor: active ? fillColor : colors.card,
                  },
                ]}
                activeOpacity={0.85}
              >
                <Text
                  style={[styles.filterTileLabel, { color: textColor }]}
                  numberOfLines={1}
                >
                  {c.label}
                </Text>
                <View style={[styles.filterTileCount, { backgroundColor: countBg }]}>
                  <Text style={[styles.filterTileCountTxt, { color: textColor }]}>
                    {n}
                  </Text>
                </View>
              </TouchableOpacity>
            );
          })}
        </View>
      ) : null}

      {/* Drafts card — shown to dealers with in-progress submissions. Sits
          above both the empty-state and the list so it's always accessible. */}
      {!isAdmin && drafts.length > 0 ? (
        <View style={styles.draftsCardWrap}>
          <View style={styles.draftsCard} testID="drafts-card">
            <TouchableOpacity
              style={styles.draftsHeader}
              onPress={() => setDraftsExpanded((v) => !v)}
              testID="drafts-toggle"
              activeOpacity={0.75}
            >
              <View style={styles.draftsBadge}>
                <Ionicons name="document-outline" size={16} color={colors.text} />
              </View>
              <View style={{ flex: 1 }}>
                <Text style={styles.draftsTitle}>Drafts ({drafts.length})</Text>
                <Text style={styles.draftsSub}>
                  In-progress vehicle submissions
                </Text>
              </View>
              <Ionicons
                name={draftsExpanded ? "chevron-up" : "chevron-down"}
                size={18}
                color={colors.textSecondary}
              />
            </TouchableOpacity>

            {draftsExpanded ? (
              <View style={styles.draftsList}>
                {drafts.map((d) => (
                  <View key={d.id} style={styles.draftRow}>
                    <TouchableOpacity
                      style={{ flex: 1, paddingVertical: 4 }}
                      onPress={() => router.push(`/(app)/submit?draft=${d.id}` as any)}
                      testID={`resume-draft-${d.id}`}
                    >
                      <Text style={styles.draftLabel}>{d.label}</Text>
                      <Text style={styles.draftMeta}>
                        Updated {new Date(d.updated_at).toLocaleString()}
                      </Text>
                    </TouchableOpacity>
                    <TouchableOpacity
                      style={styles.draftDeleteBtn}
                      testID={`delete-draft-${d.id}`}
                      onPress={async () => {
                        try {
                          await apiFetch(`/api/drafts/${d.id}`, { method: "DELETE" });
                          setDrafts((prev) => prev.filter((x) => x.id !== d.id));
                        } catch {
                          /* silent */
                        }
                      }}
                    >
                      <Ionicons name="trash-outline" size={16} color={colors.danger} />
                    </TouchableOpacity>
                  </View>
                ))}
              </View>
            ) : null}
          </View>
        </View>
      ) : null}
        </>
      ) : null}

      {loading ? (
        <View style={styles.center}>
          <ActivityIndicator color={colors.primary} />
        </View>
      ) : visibleItems.length === 0 ? (
        <View style={styles.center}>
          <Ionicons name="car-outline" size={64} color={colors.textDisabled} />
          <Text style={styles.emptyTitle}>
            {isAdmin
              ? bucket === "incoming"
                ? "No incoming submissions"
                : "Nothing priced in the last 30 days"
              : "No submissions yet"}
          </Text>
          <Text style={styles.emptyText}>
            {isAdmin
              ? bucket === "incoming"
                ? "New dealer submissions will appear here"
                : "Priced vehicles appear here for 30 days then move to Archive on desktop"
              : "Submit your first vehicle for pricing"}
          </Text>
          {!isAdmin ? (
            <TouchableOpacity
              testID="empty-new-submission-button"
              style={styles.emptyBtn}
              onPress={() => router.push("/(app)/submit" as any)}
            >
              <Text style={styles.emptyBtnText}>Submit Vehicle</Text>
            </TouchableOpacity>
          ) : null}
        </View>
      ) : (
        <>
          {isWebDesktopTable ? (
            // Change 20d — Desktop web (≥1024px) sortable table view.
            // Reuses `visibleItems` + the exact router.push target each
            // row card already navigates to. All formatting routes
            // through the safe `fmtKm` / `fmtMoneyZar` helpers above.
            <ScrollView
              testID="submissions-web-table-scroll"
              contentContainerStyle={styles.webTableScroll}
            >
              <View
                style={styles.webTableWrap}
                testID="submissions-web-table"
              >
                {/* Header row with sort toggles */}
                <View style={styles.webTableHeadRow}>
                  <View style={styles.webTableThumbCol} />
                  {(
                    [
                      { k: "title", label: "Vehicle", flex: 3 },
                      { k: "mileage", label: "Mileage", width: 120, numeric: true },
                      { k: "status", label: "Status", width: 120 },
                      { k: "offer", label: isAdmin ? "Dealer Offer" : "My Offer", width: 140, numeric: true },
                      { k: "submitted", label: "Submitted", width: 110 },
                    ] as Array<{
                      k: TableSortKey;
                      label: string;
                      flex?: number;
                      width?: number;
                      numeric?: boolean;
                    }>
                  ).map((col) => {
                    const active = tableSortKey === col.k;
                    const dirIcon =
                      !active ? "swap-vertical" :
                      tableSortDir === "asc" ? "caret-up" : "caret-down";
                    return (
                      <TouchableOpacity
                        key={col.k}
                        testID={`submissions-web-table-sort-${col.k}`}
                        onPress={() => toggleTableSort(col.k)}
                        activeOpacity={0.75}
                        style={[
                          styles.webTableHeadCell,
                          col.flex ? { flex: col.flex } : null,
                          col.width ? { width: col.width } : null,
                          col.numeric && { justifyContent: "flex-end" },
                        ]}
                      >
                        <Text
                          style={[
                            styles.webTableHeadTxt,
                            active && { color: colors.text },
                          ]}
                        >
                          {col.label}
                        </Text>
                        <Ionicons
                          name={dirIcon as any}
                          size={12}
                          color={active ? colors.text : colors.textDisabled}
                        />
                      </TouchableOpacity>
                    );
                  })}
                  <View style={styles.webTableCaretCol} />
                </View>

                {/* Body rows */}
                {sortedTableItems.map((item) => {
                  const bucket = computeDealBucket(item);
                  const statusTxt =
                    bucket === "deal_done"
                      ? "Deal done"
                      : bucket === "no_deal"
                        ? "No deal"
                        : "Pending";
                  const statusColor =
                    bucket === "deal_done"
                      ? DONE_DEAL_GREEN
                      : bucket === "no_deal"
                        ? "#EF4444"
                        : colors.textSecondary;
                  const submittedShort =
                    item?.created_at
                      ? (() => {
                          try {
                            return new Date(
                              String(item.created_at),
                            ).toLocaleDateString("en-ZA", {
                              day: "2-digit",
                              month: "short",
                            });
                          } catch {
                            return String(item.created_at).slice(0, 10);
                          }
                        })()
                      : "—";
                  const titleTopT =
                    [item?.year, item?.make_name].filter(Boolean).join(" ") ||
                    "Vehicle";
                  const titleBottomT =
                    item?.derivative_name || item?.model_name || "";
                  const _mmCodeT = resolveSubMmCode(item || {});
                  return (
                    <TouchableOpacity
                      key={item.id}
                      testID={`submission-card-${item.id}`}
                      activeOpacity={0.85}
                      onPress={() =>
                        router.push({
                          pathname: "/(app)/vehicle/[id]",
                          params: {
                            id: item.id,
                            from: "/(app)/submissions",
                          },
                        } as any)
                      }
                      style={styles.webTableRow}
                    >
                      <View style={styles.webTableThumbCol}>
                        {item?.front_photo ? (
                          <Image
                            source={{ uri: item.front_photo }}
                            style={styles.webTableThumb}
                            resizeMode="cover"
                          />
                        ) : (
                          <View
                            style={[
                              styles.webTableThumb,
                              styles.webTableThumbEmpty,
                            ]}
                          >
                            <Ionicons
                              name="car-outline"
                              size={16}
                              color={colors.textDisabled}
                            />
                          </View>
                        )}
                      </View>
                      <View
                        style={[styles.webTableCell, { flex: 3 }]}
                      >
                        <Text
                          style={styles.webTableTitle}
                          numberOfLines={1}
                        >
                          {titleTopT}
                        </Text>
                        {titleBottomT ? (
                          <Text
                            style={styles.webTableSubtitle}
                            numberOfLines={1}
                          >
                            {titleBottomT}
                          </Text>
                        ) : null}
                        {_mmCodeT ? (
                          <Text
                            style={styles.webTableMmLine}
                            numberOfLines={1}
                            testID="webtable-mm-code"
                          >
                            MM {_mmCodeT}
                          </Text>
                        ) : null}
                      </View>
                      <View
                        style={[
                          styles.webTableCell,
                          { width: 120, alignItems: "flex-end" },
                        ]}
                      >
                        <Text style={styles.webTableValue}>
                          {fmtKm(item?.mileage)}
                        </Text>
                      </View>
                      <View style={[styles.webTableCell, { width: 120 }]}>
                        <View
                          style={[
                            styles.webTableStatusChip,
                            { borderColor: statusColor + "66" },
                          ]}
                        >
                          <View
                            style={[
                              styles.webTableStatusDot,
                              { backgroundColor: statusColor },
                            ]}
                          />
                          <Text
                            style={[
                              styles.webTableStatusTxt,
                              { color: statusColor },
                            ]}
                          >
                            {statusTxt}
                          </Text>
                        </View>
                      </View>
                      <View
                        style={[
                          styles.webTableCell,
                          { width: 140, alignItems: "flex-end" },
                        ]}
                      >
                        <Text
                          style={
                            item?.dealer_offer_zar != null
                              ? styles.webTableValueBold
                              : styles.webTableValueMuted
                          }
                        >
                          {item?.dealer_offer_zar != null
                            ? fmtMoneyZar(item.dealer_offer_zar)
                            : "—"}
                        </Text>
                      </View>
                      <View style={[styles.webTableCell, { width: 110 }]}>
                        <Text style={styles.webTableValue}>
                          {submittedShort}
                        </Text>
                      </View>
                      <View style={styles.webTableCaretCol}>
                        <Ionicons
                          name="chevron-forward"
                          size={16}
                          color={colors.textDisabled}
                        />
                      </View>
                    </TouchableOpacity>
                  );
                })}
              </View>
            </ScrollView>
          ) : (
          <>
          {/* View-toggle toolbar — only shown when a grid mode is
              actually usable at the current viewport (web + wide
              enough). Lets the user switch between the row list and a
              WeBuyCars-style grid, and pick 3 or 6 columns in grid
              mode. Preferences are persisted per browser via
              AsyncStorage. */}
          {canUseGrid ? (
            <View style={styles.viewToolbar} testID="submissions-view-toolbar">
              <View style={[styles.viewToggle, { borderColor: colors.border }]}>
                <TouchableOpacity
                  testID="view-toggle-list"
                  onPress={() => setViewModePersist("list")}
                  activeOpacity={0.85}
                  style={[
                    styles.viewToggleBtn,
                    viewMode === "list" && { backgroundColor: colors.primary + "22" },
                  ]}
                >
                  <Ionicons
                    name="list"
                    size={16}
                    color={viewMode === "list" ? colors.primary : colors.textSecondary}
                  />
                  <Text
                    style={[
                      styles.viewToggleText,
                      { color: viewMode === "list" ? colors.primary : colors.textSecondary },
                    ]}
                  >
                    List
                  </Text>
                </TouchableOpacity>
                <TouchableOpacity
                  testID="view-toggle-grid"
                  onPress={() => setViewModePersist("grid")}
                  activeOpacity={0.85}
                  style={[
                    styles.viewToggleBtn,
                    viewMode === "grid" && { backgroundColor: colors.primary + "22" },
                  ]}
                >
                  <Ionicons
                    name="grid"
                    size={16}
                    color={viewMode === "grid" ? colors.primary : colors.textSecondary}
                  />
                  <Text
                    style={[
                      styles.viewToggleText,
                      { color: viewMode === "grid" ? colors.primary : colors.textSecondary },
                    ]}
                  >
                    Grid
                  </Text>
                </TouchableOpacity>
              </View>

              {viewMode === "grid" ? (
                <View style={[styles.viewToggle, { borderColor: colors.border }]}>
                  {([3, 6] as const).map((n) => {
                    // 6-column mode needs at least 1280px of viewport to
                    // avoid cards becoming too skinny — greyed out on
                    // narrower windows so the intent is obvious. 1280
                    // lets MacBook Air 13" (~1440px) use 6 cols.
                    const disabled = n === 6 && width < 1280;
                    const active = effectiveGridColumns === n;
                    return (
                      <TouchableOpacity
                        key={n}
                        testID={`grid-cols-${n}`}
                        onPress={() => !disabled && setGridColumnsPersist(n)}
                        activeOpacity={disabled ? 1 : 0.85}
                        style={[
                          styles.viewToggleBtn,
                          active && { backgroundColor: colors.primary + "22" },
                          disabled && { opacity: 0.4 },
                        ]}
                      >
                        <Text
                          style={[
                            styles.viewToggleText,
                            {
                              color: active ? colors.primary : colors.textSecondary,
                              fontWeight: "800",
                            },
                          ]}
                        >
                          {n} cols
                        </Text>
                      </TouchableOpacity>
                    );
                  })}
                </View>
              ) : null}
            </View>
          ) : null}

          {viewMode === "grid" && canUseGrid ? (
            /* WeBuyCars-style grid — a plain ScrollView with flex-wrapping
               children. FlatList doesn't support arbitrary CSS-grid
               widths so we use a manual wrap layout matching the pattern
               used in the Give Cover screen. */
            <ScrollView
              testID="submissions-grid"
              contentContainerStyle={[
                styles.gridScroll,
                { paddingBottom: tabBarHeight + spacing.md },
              ]}
              refreshControl={
                <RefreshControl refreshing={refreshing} onRefresh={onRefresh} tintColor={colors.primary} />
              }
            >
              <View style={styles.gridContainer}>
                {visibleItems.map((it) => renderGridCard(it))}
              </View>
            </ScrollView>
          ) : (
            <FlatList
              data={visibleItems}
              keyExtractor={(i) => i.id}
              renderItem={renderItem}
              contentContainerStyle={[styles.list, { paddingBottom: tabBarHeight + spacing.md }]}
              refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} tintColor={colors.primary} />}
            />
          )}
          </>
          )}
        </>
      )}
    </SafeAreaView>
  );
}

const makeStyles = (colors: Palette) => StyleSheet.create({
  safe: { flex: 1, backgroundColor: colors.bg },
  brandStrip: {
    paddingHorizontal: spacing.lg,
    paddingTop: spacing.sm,
    paddingBottom: 4,
    backgroundColor: colors.bg,
    alignItems: "flex-start",
  },
  header: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.md,
    backgroundColor: colors.paper,
    borderBottomWidth: 1,
    borderBottomColor: colors.border,
  },
  greeting: { color: colors.text, fontSize: 24, fontWeight: "800", fontFamily: fonts.heading, letterSpacing: 0.3 },
  subGreeting: { color: colors.textSecondary, fontSize: 14, marginTop: 4, letterSpacing: 0.1 },
  newBtn: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    backgroundColor: colors.primary,
    paddingHorizontal: 14,
    paddingVertical: 8,
    borderRadius: radius.sm,
  },
  newBtnText: { color: colors.onPrimary, fontWeight: "800", letterSpacing: 0.5 },

  // Deal-outcome filter chip row — sits directly below the greeting/new
  // header. Chips are subtle by default; the active one lights up in
  // the outcome's tint (amber for Pending, emerald for Done Deal, red
  // for No Deal). Count badges make the split obvious at a glance.
  // Deal filter tiles (Feb 2027 Change 12).
  // Three equal-width tiles aligned to the header's lg horizontal
  // padding so the row doesn't bleed closer to the screen edge than
  // the title above it. Each tile carries its intrinsic accent
  // colour PERSISTENTLY (not only when selected) — border + label +
  // count all take the colour at full opacity when selected, muted
  // when unselected. The old dot indicator was removed to cut
  // visual noise; the tile itself IS the colour chip.
  dealFilterRow: {
    flexDirection: "row",
    alignItems: "stretch",
    gap: 10,
    paddingHorizontal: spacing.lg,
    paddingBottom: spacing.sm,
  },
  filterTile: {
    flex: 1,
    minHeight: 60,
    flexDirection: "column",
    alignItems: "center",
    justifyContent: "center",
    gap: 4,
    paddingHorizontal: 8,
    paddingVertical: 10,
    borderRadius: 14,
    backgroundColor: colors.card,
  },
  filterTileLabel: {
    fontSize: 12,
    fontWeight: "900",
    letterSpacing: 0.5,
    textTransform: "uppercase",
    textAlign: "center",
  },
  filterTileCount: {
    minWidth: 28,
    paddingHorizontal: 8,
    paddingVertical: 1,
    borderRadius: 999,
    alignItems: "center",
    justifyContent: "center",
    marginTop: 2,
  },
  filterTileCountTxt: {
    fontSize: 13,
    fontWeight: "900",
    letterSpacing: 0.3,
  },

  // Legacy pill chip (kept for backwards references if anything else
  // in the file still points at it; the live screen uses filterTile).
  dealChip: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderWidth: 1,
    borderRadius: 999,
    backgroundColor: colors.card,
  },
  dealChipDot: {
    width: 6,
    height: 6,
    borderRadius: 3,
  },
  dealChipLabel: {
    fontSize: 12,
    fontWeight: "800",
    letterSpacing: 0.2,
  },
  dealChipCount: {
    minWidth: 20,
    paddingHorizontal: 6,
    paddingVertical: 1,
    borderRadius: 999,
    alignItems: "center",
    justifyContent: "center",
  },
  dealChipCountTxt: {
    fontSize: 11,
    fontWeight: "800",
    letterSpacing: 0.2,
  },

  silosRow: {
    flexDirection: "row",
    gap: spacing.sm,
    paddingHorizontal: spacing.md,
    paddingTop: spacing.md,
    paddingBottom: spacing.sm,
    backgroundColor: colors.bg,
  },
  silo: {
    flex: 1,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
    paddingVertical: 10,
    paddingHorizontal: 12,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.card,
  },
  siloActive: {
    borderColor: colors.neon,
    backgroundColor: colors.neon + "12",
  },
  siloLabel: { color: colors.textSecondary, fontSize: 13, fontWeight: "700", letterSpacing: 0.3 },
  siloLabelActive: { color: colors.text },
  siloBadge: {
    minWidth: 24,
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: radius.pill,
    backgroundColor: colors.border,
    alignItems: "center",
  },
  siloBadgeActive: { backgroundColor: colors.neon },
  siloBadgeText: { color: colors.text, fontSize: 11, fontWeight: "800" },
  siloBadgeTextActive: { color: colors.onPrimary },
  // Feb 2027 Change 12 — align filter row + list to the same lg
  // horizontal padding the header uses so the three affordances read
  // as a single column of content down the screen.
  list: { paddingHorizontal: spacing.lg, paddingTop: spacing.md, paddingBottom: spacing.xl },

  // --- Change 20d (web desktop table) ------------------------------
  // Dense sortable table layout gated at Platform === "web" &&
  // width >= 1024. All colours/radii pull from the same palette the
  // other web redesigns use so no new tokens are introduced.
  webTableScroll: {
    paddingHorizontal: spacing.lg,
    paddingTop: spacing.md,
    paddingBottom: spacing.xl,
  },
  webTableWrap: {
    backgroundColor: "#0F0F10",
    borderWidth: 1,
    borderColor: "#2C2C2E",
    borderRadius: 14,
    overflow: "hidden",
  },
  webTableHeadRow: {
    flexDirection: "row",
    alignItems: "center",
    backgroundColor: "#1C1C1E",
    paddingVertical: 10,
    paddingHorizontal: 14,
    gap: 12,
    borderBottomWidth: 1,
    borderBottomColor: "#2C2C2E",
  },
  webTableHeadCell: {
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
    minHeight: 20,
  },
  webTableHeadTxt: {
    color: colors.textSecondary,
    fontSize: 11,
    fontWeight: "800",
    letterSpacing: 0.9,
    textTransform: "uppercase",
  },
  webTableRow: {
    flexDirection: "row",
    alignItems: "center",
    paddingVertical: 10,
    paddingHorizontal: 14,
    gap: 12,
    borderBottomWidth: 1,
    borderBottomColor: "#2C2C2E",
    ...(Platform.OS === "web" ? ({ cursor: "pointer" as any } as any) : {}),
  },
  webTableCell: {
    justifyContent: "center",
    minHeight: 44,
  },
  webTableThumbCol: {
    width: 56,
    alignItems: "center",
    justifyContent: "center",
  },
  webTableThumb: {
    width: 48,
    height: 36,
    borderRadius: 6,
    backgroundColor: "#1C1C1E",
  },
  webTableThumbEmpty: {
    alignItems: "center",
    justifyContent: "center",
    borderWidth: 1,
    borderColor: "#2C2C2E",
  },
  webTableTitle: {
    color: colors.text,
    fontSize: 13,
    fontWeight: "800",
    letterSpacing: 0.1,
  },
  webTableSubtitle: {
    color: colors.textSecondary,
    fontSize: 11,
    fontWeight: "600",
    marginTop: 2,
  },
  // Dedicated M&M catalogue code line on web-desktop table rows.
  // Appears on its own line between the derivative subtitle and the
  // reference text. Mono/tabular so codes line up vertically across
  // rows; muted so it reads as a secondary identifier.
  webTableMmLine: {
    color: colors.textSecondary,
    fontSize: 11,
    fontWeight: "600",
    marginTop: 2,
    fontVariant: ["tabular-nums"],
    fontFamily: "ui-monospace, SFMono-Regular, Menlo, monospace",
  },
  webTableValue: {
    color: colors.text,
    fontSize: 13,
    fontWeight: "600",
  },
  webTableValueBold: {
    color: colors.text,
    fontSize: 13,
    fontWeight: "800",
  },
  webTableValueMuted: {
    color: colors.textDisabled,
    fontSize: 13,
    fontWeight: "600",
  },
  webTableStatusChip: {
    alignSelf: "flex-start",
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 999,
    borderWidth: 1,
  },
  webTableStatusDot: {
    width: 6,
    height: 6,
    borderRadius: 3,
  },
  webTableStatusTxt: {
    fontSize: 11,
    fontWeight: "800",
    letterSpacing: 0.2,
  },
  webTableCaretCol: {
    width: 24,
    alignItems: "flex-end",
    justifyContent: "center",
  },

  // --- Change 20a: horizontal row card (web ≥1200 only) --------------
  // Native and narrow web continue to render the vertical hero card
  // defined further down (styles.card + styles.heroImgWrap + …). These
  // styles are only referenced from the `isWideWebList` branch in
  // renderItem so they're inert on native.
  rowCard: {
    backgroundColor: colors.card,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: radius.lg,
    marginBottom: spacing.md,
    paddingVertical: spacing.sm,
    paddingHorizontal: spacing.md,
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.md,
  },
  rowThumbWrap: { width: 160, height: 120, borderRadius: radius.md, overflow: "hidden", flexShrink: 0 },
  rowThumb: { width: "100%", height: "100%", backgroundColor: colors.paper },
  rowThumbEmpty: { alignItems: "center", justifyContent: "center" },
  rowInfo: { flex: 1, minWidth: 0, paddingVertical: 2 },
  rowTitle: { fontSize: 18, fontWeight: "700", color: colors.text },
  rowSubtitle: { fontSize: 14, color: colors.textSecondary, marginTop: 2 },
  // Dedicated M&M catalogue code line in native/narrow-web card rows.
  // Rendered immediately below the derivative subtitle so dealers can
  // scan the code without opening the vehicle detail. Hidden entirely
  // when no code resolves — the row collapses, no empty gap.
  rowMmLine: {
    fontSize: 12,
    color: colors.textSecondary,
    marginTop: 2,
    fontWeight: "600",
    fontVariant: ["tabular-nums"],
    fontFamily: Platform.select({
      ios: "Menlo",
      android: "monospace",
      default: "ui-monospace, SFMono-Regular, Menlo, monospace",
    }),
  },
  rowSubmitterLine: { flexDirection: "row", alignItems: "center", gap: 4, marginTop: 6 },
  rowSubmitterTxt: { fontSize: 12, color: colors.textSecondary, flex: 1 },
  rowMeta: { flexShrink: 0, alignItems: "flex-start", gap: 4, minWidth: 150 },
  rowMetaChip: { flexDirection: "row", alignItems: "center", gap: 4 },
  rowMetaTxt: { fontSize: 13, color: colors.textSecondary },
  rowRef: { fontSize: 11, fontWeight: "700", color: colors.textSecondary, letterSpacing: 0.6, marginTop: 4 },
  rowOffer: {
    flexShrink: 0,
    minWidth: 140,
    alignItems: "flex-end",
    paddingLeft: spacing.md,
    borderLeftWidth: 1,
    borderLeftColor: colors.border,
  },
  rowOfferLabel: { fontSize: 10, fontWeight: "700", color: colors.textSecondary, letterSpacing: 0.8 },
  rowOfferAmount: { fontSize: 20, fontWeight: "800", color: colors.success, marginTop: 4 },
  rowOfferAmountMuted: { fontSize: 14, color: colors.textDisabled, fontStyle: "italic", marginTop: 4 },
  card: {
    backgroundColor: colors.card,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: radius.lg,
    marginBottom: spacing.md,
    overflow: "hidden",
  },
  // Feb 2027 hero-first layout. Full-bleed photo at the top (16:9ish)
  // with the TA-ref tucked into a subtle top-right pill overlay so it
  // stays discoverable without stealing attention from the car.
  heroImgWrap: {
    width: "100%",
    aspectRatio: 16 / 9,
    backgroundColor: colors.paper,
    position: "relative",
  },
  heroImg: {
    width: "100%",
    height: "100%",
  },
  heroImgEmpty: {
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: colors.bg,
  },
  heroRefBadge: {
    position: "absolute",
    top: 10,
    right: 10,
    backgroundColor: "rgba(0,0,0,0.55)",
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 6,
  },
  heroRefBadgeTxt: {
    color: "#fff",
    fontSize: 11,
    fontWeight: "800",
    letterSpacing: 0.6,
    fontFamily: fonts.mono,
  },
  cardBody: {
    padding: spacing.md,
    gap: 6,
  },
  cardTitleBig: {
    color: colors.text,
    fontSize: 22,
    fontWeight: "900",
    letterSpacing: -0.3,
    lineHeight: 26,
  },
  cardSubtitleBig: {
    color: colors.textSecondary,
    fontSize: 16,
    fontWeight: "600",
    letterSpacing: 0.05,
    marginTop: 1,
    lineHeight: 20,
  },
  // Dedicated M&M catalogue code line for the hero/big card variant.
  cardMmLine: {
    color: colors.textSecondary,
    fontSize: 13,
    fontWeight: "600",
    marginTop: 4,
    fontVariant: ["tabular-nums"],
    fontFamily: Platform.select({
      ios: "Menlo",
      android: "monospace",
      default: "ui-monospace, SFMono-Regular, Menlo, monospace",
    }),
  },
  cleanMetaRow: {
    flexDirection: "row",
    gap: spacing.md,
    marginTop: 6,
    alignItems: "center",
    flexWrap: "wrap",
  },
  cleanMetaItem: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
  },
  cleanMetaTxt: {
    color: colors.textSecondary,
    fontSize: 13,
    fontWeight: "600",
    letterSpacing: 0.1,
  },
  // My Offer bar — the headline bottom-of-card affordance in the new
  // design. Full-width, emerald-tinted wash + outline, with the
  // amount or "Not set" on the right.
  myOfferBar: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    marginTop: 10,
    paddingHorizontal: 14,
    paddingVertical: 12,
    borderRadius: radius.md,
    borderWidth: 1.5,
    borderColor: MY_OFFER_ACCENT + "77",
    backgroundColor: MY_OFFER_ACCENT + "18",
  },
  myOfferDot: {
    width: 10,
    height: 10,
    borderRadius: 5,
    backgroundColor: MY_OFFER_ACCENT,
  },
  myOfferLabel: {
    flex: 1,
    color: MY_OFFER_ACCENT,
    fontSize: 13,
    fontWeight: "900",
    letterSpacing: 1,
  },
  myOfferAmount: {
    color: MY_OFFER_ACCENT,
    fontSize: 20,
    fontWeight: "900",
    letterSpacing: -0.3,
    fontFamily: fonts.number,
  },
  myOfferAmountMuted: {
    color: MY_OFFER_ACCENT + "AA",
    fontSize: 14,
    fontWeight: "700",
    fontStyle: "italic",
    letterSpacing: 0.3,
  },

  // Legacy left-thumbnail layout styles — retained for any lingering
  // references (admin stage silo list / older code paths) but the
  // main list card now uses the hero styles above.
  cardTop: { flexDirection: "row", alignItems: "center", gap: spacing.md },
  thumbWrap: {
    width: 68,
    height: 52,
    borderRadius: radius.sm,
    overflow: "hidden",
    backgroundColor: colors.paper,
    borderWidth: 1,
    borderColor: colors.border,
  },
  thumb: { width: "100%", height: "100%" },
  thumbPlaceholder: { flex: 1, alignItems: "center", justifyContent: "center" },
  cardRef: { color: colors.text, fontSize: 14, fontWeight: "800", letterSpacing: 0.6, fontFamily: fonts.mono, marginBottom: 6 },
  cardTitle: { color: colors.text, fontSize: 17, fontWeight: "700", letterSpacing: 0.1 },
  // Lighter subtitle sitting directly under the bold title. Renders
  // the derivative (or model, when no derivative). Keeps every list
  // card in step with the grid layout's title/subtitle rhythm.
  cardSubtitle: {
    color: colors.textSecondary,
    fontSize: 13,
    fontWeight: "600",
    letterSpacing: 0.05,
    marginTop: 2,
  },
  unseenPill: {
    alignSelf: "flex-start",
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    marginTop: 6,
    paddingHorizontal: 6,
    paddingVertical: 3,
    borderRadius: radius.pill,
    backgroundColor: colors.paper,
    borderWidth: 1,
    borderColor: colors.border,
  },
  unseenPillText: {
    color: colors.textSecondary,
    fontSize: 9,
    fontWeight: "700",
    letterSpacing: 0.4,
  },
  badge: {
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: radius.sm,
  },
  badgeText: { fontSize: 11, fontWeight: "700", letterSpacing: 0.3 },
  metaRow: { flexDirection: "row", gap: spacing.md, marginTop: spacing.sm, flexWrap: "wrap" },
  metaItem: { flexDirection: "row", alignItems: "center", gap: 4 },
  metaText: { color: colors.textSecondary, fontSize: 13, letterSpacing: 0.1 },
  dealerRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    marginTop: spacing.sm,
    paddingTop: spacing.sm,
    borderTopWidth: 1,
    borderTopColor: colors.border,
  },
  dealerText: { color: colors.textSecondary, fontSize: 12 },
  priceRow: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    marginTop: spacing.sm,
    paddingTop: spacing.sm,
    borderTopWidth: 1,
    borderTopColor: colors.border,
  },
  priceLabel: { color: colors.textSecondary, fontSize: 12, fontWeight: "600" },
  priceValue: { color: colors.success, fontSize: 18, fontWeight: "800" },
  // ---- Unified offers panel (list card) ----
  // A single grouped container that holds TradeAPP Offer, Cover Offer
  // (highest external cover), and the dealer's own My Offer. Each
  // row is a coloured left-dot + label + right-aligned amount. My
  // Offer sits at the bottom on a subtle emerald wash so it still
  // reads as "the dealer's own number" without shouting like the
  // previous outlined gold pill.
  offersPanel: {
    marginTop: spacing.sm,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.paper,
    overflow: "hidden",
  },
  offersRow: {
    flexDirection: "row",
    alignItems: "center",
    paddingVertical: 10,
    paddingHorizontal: 12,
    gap: 10,
  },
  offersRowDivider: {
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: colors.border,
  },
  offersMyRow: {
    flexDirection: "row",
    alignItems: "center",
    paddingVertical: 12,
    paddingHorizontal: 12,
    gap: 10,
  },
  offersMyRowWithDivider: {
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: colors.border,
  },
  offersDot: {
    width: 8,
    height: 8,
    borderRadius: 4,
  },
  offersRowLabel: {
    flex: 1,
    color: colors.textSecondary,
    fontSize: 12,
    fontWeight: "700",
    letterSpacing: 0.5,
    textTransform: "uppercase" as const,
  },
  offersRowValue: {
    fontSize: 16,
    fontWeight: "800",
    letterSpacing: -0.2,
    fontVariant: ["tabular-nums"],
  },
  offersRowValueMuted: {
    fontSize: 12,
    fontWeight: "700",
  },
  // ---- Legacy price row (kept for other callers) ----

  // ---- View toggle toolbar (list ↔ grid, plus 3/6 cols) ----
  viewToolbar: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "flex-end",
    gap: spacing.sm,
    paddingHorizontal: spacing.md,
    paddingTop: spacing.sm,
  },
  viewToggle: {
    flexDirection: "row",
    alignItems: "center",
    borderWidth: 1,
    borderRadius: radius.sm,
    padding: 2,
    gap: 2,
  },
  viewToggleBtn: {
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: radius.sm - 2,
  },
  viewToggleText: {
    fontSize: 12,
    fontWeight: "700",
    letterSpacing: 0.2,
  },

  // ---- WeBuyCars-style grid (web only) ----
  gridScroll: {
    paddingHorizontal: spacing.md,
    paddingTop: spacing.sm,
  },
  gridContainer: {
    flexDirection: "row",
    flexWrap: "wrap" as const,
    marginHorizontal: -6,
  },
  gridCol: {
    paddingHorizontal: 6,
    paddingBottom: 12,
  },
  gridCard: {
    borderRadius: radius.lg,
    borderWidth: 1,
    overflow: "hidden",
    // Match sibling card heights within a row.
    height: "100%",
    display: "flex" as any,
    flexDirection: "column",
  },
  gridImgWrap: {
    width: "100%",
    aspectRatio: 4 / 3,
    position: "relative" as any,
    ...(Platform.OS === "web" ? ({ cursor: "pointer" as any } as any) : {}),
  },
  gridImg: {
    width: "100%",
    height: "100%",
  },
  gridImgEmpty: {
    alignItems: "center",
    justifyContent: "center",
  },
  gridRefBadge: {
    position: "absolute" as any,
    top: 8,
    left: 8,
    paddingHorizontal: 7,
    paddingVertical: 3,
    borderRadius: 5,
    backgroundColor: "rgba(0,0,0,0.55)",
  },
  gridRefBadgeText: {
    color: "#fff",
    fontSize: 10,
    fontWeight: "800",
    letterSpacing: 0.4,
  },
  gridStatusBadge: {
    position: "absolute" as any,
    top: 8,
    right: 8,
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    paddingHorizontal: 7,
    paddingVertical: 3,
    borderRadius: 999,
  },
  gridStatusBadgeText: {
    color: "#fff",
    fontSize: 10,
    fontWeight: "800",
  },
  // Deal-outcome pill — bottom-right of the photo. Mirrors the shape of
  // the workflow status badge (top-right) but uses outcome colours
  // (emerald / red / amber). Compact so it doesn't fight for space with
  // the "SUBJECT TO VIEW" indicator (bottom-left).
  gridDealBadge: {
    position: "absolute" as any,
    bottom: 8,
    right: 8,
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    paddingHorizontal: 7,
    paddingVertical: 3,
    borderRadius: 999,
  },
  // Deal outcome pill for the LIST card metaRow. Softer than the grid
  // overlay pill — uses translucent background + coloured border so it
  // sits in-flow with the other meta chips without dominating.
  dealPillList: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 999,
    borderWidth: 1,
  },
  dealPillListTxt: {
    fontSize: 10,
    fontWeight: "800",
    letterSpacing: 0.3,
  },
  gridUnseenBadge: {
    position: "absolute" as any,
    bottom: 8,
    left: 8,
    flexDirection: "row",
    alignItems: "center",
    gap: 3,
    paddingHorizontal: 6,
    paddingVertical: 3,
    borderRadius: 5,
    backgroundColor: "rgba(0,0,0,0.55)",
  },
  gridUnseenBadgeText: {
    color: "#fff",
    fontSize: 9,
    fontWeight: "800",
    letterSpacing: 0.4,
  },
  gridBody: {
    padding: 10,
    gap: 3,
    flex: 1,
    justifyContent: "space-between",
  },
  gridTitle: {
    fontSize: 14,
    fontWeight: "800",
    letterSpacing: -0.1,
  },
  gridDeriv: {
    fontSize: 12,
    fontWeight: "600",
  },
  // Dedicated M&M catalogue code line for the compact grid card.
  gridMmLine: {
    color: colors.textSecondary,
    fontSize: 11,
    fontWeight: "600",
    marginTop: 2,
    fontVariant: ["tabular-nums"],
    fontFamily: Platform.select({
      ios: "Menlo",
      android: "monospace",
      default: "ui-monospace, SFMono-Regular, Menlo, monospace",
    }),
  },
  gridMetaRow: {
    flexDirection: "row",
    flexWrap: "wrap" as const,
    gap: 5,
    marginTop: 4,
  },
  gridMetaChip: {
    flexDirection: "row",
    alignItems: "center",
    gap: 3,
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: 999,
    backgroundColor: "rgba(255,255,255,0.05)",
    borderWidth: 1,
    borderColor: "rgba(255,255,255,0.10)",
  },
  gridMetaChipText: {
    fontSize: 10,
    fontWeight: "700",
  },
  gridFooter: {
    marginTop: 8,
    paddingTop: 6,
    borderTopWidth: 1,
    borderTopColor: colors.border,
    gap: 3,
  },
  gridFooterRow: {
    flexDirection: "row",
    alignItems: "baseline",
    justifyContent: "space-between",
    gap: 6,
  },
  gridFooterLabel: {
    fontSize: 10,
    fontWeight: "700",
    letterSpacing: 0.3,
    textTransform: "uppercase",
  },
  gridFooterValue: {
    fontSize: 13,
    fontWeight: "800",
  },
  // -- Grid card My Offer / Dealer Offer highlight --
  // Same "gold chip" as the list card but tuned for the grid's tighter
  // footprint. Sits directly below the neutral TradeAPP + Highest Cover
  // rows so it caps every card with a bold gold band.
  gridFooterHighlight: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    marginTop: 6,
    paddingHorizontal: 7,
    paddingVertical: 5,
    borderRadius: radius.sm,
    borderWidth: 1,
  },
  gridFooterHighlightLabel: {
    fontSize: 10,
    fontWeight: "900",
    letterSpacing: 0.6,
    textTransform: "uppercase",
  },
  gridFooterHighlightValue: {
    fontSize: 14,
    fontWeight: "900",
    letterSpacing: -0.1,
  },

  center: { flex: 1, alignItems: "center", justifyContent: "center", gap: spacing.sm, padding: spacing.lg },
  emptyTitle: { color: colors.text, fontSize: 18, fontWeight: "700", marginTop: spacing.sm },
  emptyText: { color: colors.textSecondary, fontSize: 14, textAlign: "center" },
  emptyBtn: {
    marginTop: spacing.md,
    backgroundColor: colors.primary,
    paddingHorizontal: spacing.xl,
    paddingVertical: 12,
    borderRadius: radius.sm,
  },
  emptyBtnText: { color: colors.onPrimary, fontWeight: "800", letterSpacing: 0.5 },

  // Drafts card (dealer dashboard header)
  draftsCardWrap: {
    paddingHorizontal: spacing.md,
    paddingTop: spacing.sm,
  },
  draftsCard: {
    backgroundColor: colors.card,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: radius.md,
    marginBottom: spacing.md,
    overflow: "hidden",
  },
  draftsHeader: {
    flexDirection: "row",
    alignItems: "center",
    padding: spacing.md,
    gap: spacing.sm,
  },
  draftsBadge: {
    width: 36,
    height: 36,
    borderRadius: 18,
    backgroundColor: colors.bg,
    borderWidth: 1,
    borderColor: colors.border,
    alignItems: "center",
    justifyContent: "center",
  },
  draftsTitle: {
    color: colors.text,
    fontWeight: "800",
    fontSize: 14,
    letterSpacing: 0.5,
  },
  draftsSub: {
    color: colors.textSecondary,
    fontSize: 11,
    marginTop: 2,
  },
  draftsList: {
    borderTopWidth: 1,
    borderTopColor: colors.border,
    paddingHorizontal: spacing.md,
  },
  draftRow: {
    flexDirection: "row",
    alignItems: "center",
    paddingVertical: 10,
    borderBottomWidth: 1,
    borderBottomColor: colors.border,
  },
  draftLabel: {
    color: colors.text,
    fontWeight: "700",
    fontSize: 13,
  },
  draftMeta: {
    color: colors.textDisabled,
    fontSize: 11,
    marginTop: 2,
    fontFamily: fonts.mono,
  },
  draftDeleteBtn: {
    padding: 6,
  },
});

// ─── Feb 2026 native-only redesign styles (My Submissions) ───────────
// Dedicated palette per Dave's brief — decoupled from the theme so the
// native screen looks the same regardless of global light/dark toggle.
// Used ONLY inside the `Platform.OS !== "web"` branches above.
const v2Styles = StyleSheet.create({
  // Header (compact single row)
  header: {
    flexDirection: "row",
    alignItems: "center",
    paddingHorizontal: 16,
    paddingTop: 12,
    paddingBottom: 8,
    gap: 12,
    backgroundColor: "#151515",
  },
  headerTitle: { color: "#F6F6F4", fontSize: 24, fontWeight: "700", letterSpacing: -0.3 },
  headerSub: { color: "#B9B9B9", fontSize: 13, marginTop: 2 },
  newBtn: {
    flexDirection: "row", alignItems: "center", gap: 4,
    backgroundColor: "#F4F4F0",
    paddingHorizontal: 12, paddingVertical: 8,
    borderRadius: 20,
  },
  newBtnTxt: { color: "#111111", fontSize: 13, fontWeight: "700" },

  // Slim flat tabs
  tabsRow: {
    flexDirection: "row",
    paddingHorizontal: 16,
    gap: 20,
    backgroundColor: "#151515",
    marginBottom: 8,
  },
  tab: { paddingVertical: 10 },
  tabInner: { flexDirection: "row", alignItems: "center", gap: 6 },
  tabLabel: { color: "#B9B9B9", fontSize: 14, fontWeight: "500" },
  tabLabelActive: { color: "#F6F6F4", fontWeight: "600" },
  tabUnderline: {
    position: "absolute", left: 0, right: 0, bottom: 0,
    height: 1.5, backgroundColor: "#F6F6F4", borderRadius: 1,
  },
  tabBadgeNeutral: {
    minWidth: 20, paddingHorizontal: 6, paddingVertical: 2,
    borderRadius: 10, backgroundColor: "#3A3A3A", alignItems: "center",
  },
  tabBadgeNeutralTxt: { color: "#F6F6F4", fontSize: 11, fontWeight: "700" },
  tabBadgeDone: {
    minWidth: 20, paddingHorizontal: 6, paddingVertical: 2,
    borderRadius: 10, backgroundColor: "#103E28", alignItems: "center",
  },
  tabBadgeDoneTxt: { color: "#50D890", fontSize: 11, fontWeight: "700" },
  tabBadgeNo: {
    minWidth: 20, paddingHorizontal: 6, paddingVertical: 2,
    borderRadius: 10, backgroundColor: "#412329", alignItems: "center",
  },
  tabBadgeNoTxt: { color: "#FF8DA1", fontSize: 11, fontWeight: "700" },

  // Horizontal vehicle card
  card: {
    backgroundColor: "#242424",
    marginHorizontal: 16,
    marginBottom: 12,
    borderRadius: 12,
    overflow: "hidden",
  },
  cardBody: { padding: 14, gap: 10 },
  refTop: {
    color: "#B9B9B9",
    fontSize: 11,
    fontWeight: "700",
    letterSpacing: 1.1,
  },
  topRow: { flexDirection: "row", gap: 12 },
  thumbWrap: { flex: 0.42, aspectRatio: 5 / 4, borderRadius: 8, overflow: "hidden", backgroundColor: "#151515" },
  thumb: { width: "100%", height: "100%" },
  thumbEmpty: { alignItems: "center", justifyContent: "center" },
  topInfo: { flex: 1, gap: 4 },
  titleYm: { color: "#F6F6F4", fontSize: 19, fontWeight: "700", letterSpacing: -0.2 },
  titleDeriv: { color: "#F6F6F4", fontSize: 15, fontWeight: "500" },
  mmCode: { color: "#B9B9B9", fontSize: 13, fontWeight: "500" },
  metaRow: { flexDirection: "row", gap: 16, flexWrap: "wrap" },
  metaItem: { flexDirection: "row", alignItems: "center", gap: 4 },
  metaTxt: { color: "#B9B9B9", fontSize: 13 },
  divider: { height: 1, backgroundColor: "#3A3A3A", marginTop: 2 },
  submitter: { color: "#B9B9B9", fontSize: 13, lineHeight: 18 },
  dateLine: { color: "#B9B9B9", fontSize: 12 },

  // Off-white MY OFFER strip
  offerStrip: {
    flexDirection: "row", alignItems: "center", justifyContent: "space-between",
    flexWrap: "wrap", gap: 8,
    backgroundColor: "#F4F4F0",
    paddingHorizontal: 16, paddingVertical: 12,
  },
  offerLabel: {
    color: "#111111", fontSize: 11, fontWeight: "700", letterSpacing: 1.2,
    textTransform: "uppercase",
  },
  offerAmount: { color: "#111111", fontSize: 26, fontWeight: "700", letterSpacing: -0.5 },
  offerAmountMuted: { color: "#111111", fontSize: 14, fontWeight: "500", opacity: 0.5 },
});



// ─── Rev C (Feb-2026) web-only helpers + styles ─────────────────────
// Lives at module scope so the hooks inside the component body don't
// trigger a re-create on every render. All consumed exclusively by
// the dealer desktop web early-return branch above; native + narrow
// web + admin desktop never touch these.
function TextInputProxy(props: {
  value: string;
  onChangeText: (t: string) => void;
  placeholder: string;
  placeholderColor: string;
  testID: string;
}) {
  return (
    <TextInput
      value={props.value}
      onChangeText={props.onChangeText}
      placeholder={props.placeholder}
      placeholderTextColor={props.placeholderColor}
      testID={props.testID}
      style={webDeskStyles.searchInput as any}
    />
  );
}

function WebQuickKV({ label, value }: { label: string; value: string }) {
  return (
    <View style={webDeskStyles.quickKV}>
      <Text style={webDeskStyles.quickKVLabel}>{label}</Text>
      <Text style={webDeskStyles.quickKVValue}>{value || "—"}</Text>
    </View>
  );
}

const webDeskStyles = StyleSheet.create({
  safe: {
    flex: 1,
    backgroundColor: "#0C0C0C",
  },
  scroll: {
    paddingHorizontal: 32,
    paddingTop: 24,
    paddingBottom: 64,
    gap: 20,
    maxWidth: 1480,
    width: "100%",
    marginHorizontal: "auto",
  },
  // ─── Header ─────────────────────────────────────────────────────
  headerRow: {
    flexDirection: "row",
    alignItems: "flex-start",
    justifyContent: "space-between",
    gap: 20,
    flexWrap: "wrap",
  },
  title: {
    color: "#F5F5F5",
    fontSize: 32,
    fontWeight: "700",
    letterSpacing: -0.4,
    lineHeight: 38,
  },
  count: {
    color: "#B9B9B9",
    fontSize: 14,
    fontWeight: "600",
    marginTop: 4,
  },
  subtitle: {
    color: "#B9B9B9",
    fontSize: 13,
    fontWeight: "500",
    marginTop: 8,
  },
  newBtn: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    backgroundColor: "#FFFFFF",
    paddingHorizontal: 16,
    paddingVertical: 11,
    borderRadius: 12,
  },
  newBtnText: {
    color: "#0C0C0C",
    fontSize: 13,
    fontWeight: "800",
    letterSpacing: 0.3,
  },
  // ─── Tabs ───────────────────────────────────────────────────────
  tabsRow: {
    flexDirection: "row",
    gap: 6,
    borderBottomWidth: 1,
    borderBottomColor: "#171717",
    paddingBottom: 0,
    flexWrap: "wrap",
  },
  tab: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    paddingHorizontal: 14,
    paddingVertical: 10,
    borderBottomWidth: 2,
    borderBottomColor: "transparent",
    backgroundColor: "transparent",
    marginBottom: -1,
  },
  tabActive: {
    borderBottomColor: "#F5F5F5",
    backgroundColor: "#101010",
  },
  tabLabel: {
    color: "#B9B9B9",
    fontSize: 13,
    fontWeight: "700",
  },
  tabLabelActive: {
    color: "#F5F5F5",
  },
  tabCount: {
    paddingHorizontal: 7,
    paddingVertical: 1,
    borderRadius: 999,
    backgroundColor: "#171717",
  },
  tabCountTxt: {
    color: "#B9B9B9",
    fontSize: 11,
    fontWeight: "800",
  },
  // ─── Filters ────────────────────────────────────────────────────
  filtersRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    flexWrap: "wrap",
  },
  searchWrap: {
    flex: 1,
    minWidth: 220,
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    paddingHorizontal: 12,
    paddingVertical: 10,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: "#171717",
    backgroundColor: "#101010",
  },
  searchInput: {
    flex: 1,
    color: "#F5F5F5",
    fontSize: 13,
    fontWeight: "500",
    outlineWidth: 0,
  },
  filterPill: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    paddingHorizontal: 12,
    paddingVertical: 9,
    borderRadius: 999,
    borderWidth: 1,
    borderColor: "#B5B5B5",
    backgroundColor: "#101010",
  },
  filterPillActive: {
    backgroundColor: "#F5F5F5",
    borderColor: "#F5F5F5",
  },
  filterPillTxt: {
    color: "#F5F5F5",
    fontSize: 12,
    fontWeight: "700",
  },
  filterPillTxtActive: {
    color: "#0C0C0C",
  },
  sortBtn: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    paddingHorizontal: 12,
    paddingVertical: 9,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: "#171717",
    backgroundColor: "#101010",
  },
  sortBtnTxt: {
    color: "#F5F5F5",
    fontSize: 12,
    fontWeight: "700",
  },
  showingLine: {
    color: "#B9B9B9",
    fontSize: 12,
    fontWeight: "600",
    marginTop: -4,
  },
  // ─── Column header + rows ───────────────────────────────────────
  colHeadRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    paddingHorizontal: 20,
    paddingVertical: 10,
  },
  colHeadThumbSpacer: {
    // Width mirrors the enlarged `thumbCol` so "Vehicle" header sits
    // directly above the vehicle *text*, not above the thumbnail. The
    // alignment holds on resize because both spacer and thumbCol use
    // the same fixed width.
    width: 144,
    flexShrink: 0,
  },
  colHeadCell: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
  },
  colHeadTxt: {
    color: "#B9B9B9",
    fontSize: 11,
    fontWeight: "800",
    letterSpacing: 1,
    textTransform: "uppercase",
  },
  rowCard: {
    backgroundColor: "#101010",
    borderWidth: 1,
    borderColor: "#171717",
    borderRadius: 12,
    paddingHorizontal: 20,
    paddingVertical: 14,
    flexDirection: "column",
  },
  rowBody: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    flex: 1,
  },
  thumbCol: {
    // Phase 2 (Nov 2026): photo bumped from 96×72 → 144×108 (4:3)
    // for better recognisability on wide screens. Letterboxed via
    // `object-fit: contain` on a `#101112` background so wide / tall
    // aspect photos never crop.
    width: 144,
    height: 108,
    flexShrink: 0,
  },
  thumb: {
    width: 144,
    height: 108,
    borderRadius: 8,
    backgroundColor: "#101112",
    borderWidth: 1,
    borderColor: "#171717",
  },
  thumbEmpty: {
    alignItems: "center",
    justifyContent: "center",
  },
  cell: {
    flexDirection: "column",
    justifyContent: "center",
    gap: 2,
  },
  cellValue: {
    color: "#F5F5F5",
    fontSize: 14,
    fontWeight: "600",
  },
  cellValueBold: {
    color: "#F5F5F5",
    fontSize: 14,
    fontWeight: "800",
  },
  cellMuted: {
    color: "#B9B9B9",
    fontSize: 12,
    fontWeight: "500",
  },
  vehTitle: {
    color: "#F5F5F5",
    fontSize: 14,
    fontWeight: "700",
  },
  // Row-level flex container for the make-icon + vehicle text block.
  // Keeps the icon vertically centred against the three-line text column
  // and preserves the parent cell's `flex: 3` width so adjacent columns
  // (Mileage / Condition / Recon / My offer / Status / Submitted) remain
  // byte-aligned with their header cells. Web-desktop dealer branch only.
  vehRowInner: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    minWidth: 0,
  },
  vehTextCol: {
    flex: 1,
    minWidth: 0,
    gap: 2,
  },
  // Phase 2 (Nov 2026): make-icon moved into a dedicated 56×56 tile
  // with the emblem at 44 px. Transparent padding across brand PNGs
  // varies wildly (VW ~15 %, Mercedes ~5 %), so a consistent-size
  // tile with contained emblem keeps the visual rhythm steady from
  // row to row. Transparent background preserves the row card tone.
  rowMakeTile: {
    width: 56,
    height: 56,
    alignItems: "center",
    justifyContent: "center",
    flexShrink: 0,
  },
  rowMakeIcon: {
    width: 44,
    height: 44,
    flexShrink: 0,
  },
  vehSubtitle: {
    color: "#B9B9B9",
    fontSize: 12,
    fontWeight: "500",
  },
  // Dedicated M&M catalogue code line in the web-desktop collapsible
  // table rows. Sits between the derivative subtitle and the reference
  // row. Mono so codes line up vertically; muted so it never competes
  // with the title.
  vehMmLine: {
    color: "#B9B9B9",
    fontSize: 11,
    fontWeight: "600",
    marginTop: 2,
    fontVariant: ["tabular-nums"],
    fontFamily: "ui-monospace, SFMono-Regular, Menlo, monospace",
  },
  refRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    marginTop: 2,
  },
  vehRef: {
    color: "#B9B9B9",
    fontSize: 11,
    fontWeight: "500",
  },
  missingChip: {
    paddingHorizontal: 8,
    paddingVertical: 2,
    borderRadius: 999,
    borderWidth: 1,
    borderColor: "#B5B5B5",
    backgroundColor: "#101010",
  },
  missingChipTxt: {
    color: "#F5F5F5",
    fontSize: 10,
    fontWeight: "700",
    letterSpacing: 0.3,
  },
  conditionScore: {
    color: "#F5F5F5",
    fontSize: 20,
    fontWeight: "800",
    letterSpacing: -0.3,
  },
  conditionDenom: {
    color: "#B9B9B9",
    fontSize: 12,
    fontWeight: "600",
  },
  conditionTiles: {
    flexDirection: "row",
    gap: 4,
    marginTop: 6,
  },
  conditionTile: {
    width: 26,
    height: 20,
    borderRadius: 4,
    backgroundColor: "#171717",
    alignItems: "center",
    justifyContent: "center",
  },
  conditionTileTxt: {
    color: "#F5F5F5",
    fontSize: 11,
    fontWeight: "700",
  },
  statusChip: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: 999,
    borderWidth: 1,
    borderColor: "#B5B5B5",
    backgroundColor: "#101010",
  },
  statusDot: {
    width: 7,
    height: 7,
    borderRadius: 999,
  },
  statusTxt: {
    color: "#F5F5F5",
    fontSize: 11,
    fontWeight: "700",
    letterSpacing: 0.3,
  },
  actionsCol: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    marginTop: 12,
    justifyContent: "flex-end",
  },
  viewBtn: {
    paddingHorizontal: 14,
    paddingVertical: 9,
    borderRadius: 12,
    backgroundColor: "#FFFFFF",
  },
  viewBtnTxt: {
    color: "#0C0C0C",
    fontSize: 12,
    fontWeight: "800",
    letterSpacing: 0.2,
  },
  quickBtn: {
    paddingHorizontal: 12,
    paddingVertical: 9,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: "#B5B5B5",
    backgroundColor: "#101010",
  },
  quickBtnTxt: {
    color: "#F5F5F5",
    fontSize: 12,
    fontWeight: "700",
  },
  // ─── Quick-view disclosure panel ────────────────────────────────
  quickPanel: {
    marginTop: 14,
    paddingTop: 14,
    borderTopWidth: 1,
    borderTopColor: "#171717",
    gap: 10,
  },
  quickPanelLabel: {
    color: "#B9B9B9",
    fontSize: 11,
    fontWeight: "800",
    letterSpacing: 1.2,
    textTransform: "uppercase",
  },
  quickPanelCols: {
    flexDirection: "row",
    gap: 20,
    flexWrap: "wrap",
  },
  quickCol: {
    flex: 1,
    minWidth: 220,
    gap: 8,
  },
  quickColHead: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    paddingBottom: 4,
    borderBottomWidth: 1,
    borderBottomColor: "#171717",
  },
  quickColTitle: {
    color: "#F5F5F5",
    fontSize: 13,
    fontWeight: "800",
    letterSpacing: 0.2,
  },
  quickKV: {
    flexDirection: "row",
    justifyContent: "space-between",
    gap: 10,
    paddingVertical: 4,
  },
  quickKVLabel: {
    color: "#B9B9B9",
    fontSize: 12,
    fontWeight: "600",
    flexShrink: 0,
  },
  quickKVValue: {
    color: "#F5F5F5",
    fontSize: 12,
    fontWeight: "700",
    textAlign: "right",
    flex: 1,
  },
  // ─── Empty states + footer ──────────────────────────────────────
  center: {
    alignItems: "center",
    justifyContent: "center",
    paddingVertical: 40,
  },
  emptyCard: {
    alignItems: "center",
    justifyContent: "center",
    gap: 10,
    paddingVertical: 40,
    paddingHorizontal: 20,
    backgroundColor: "#101010",
    borderWidth: 1,
    borderColor: "#171717",
    borderRadius: 12,
  },
  emptyTitle: {
    color: "#F5F5F5",
    fontSize: 16,
    fontWeight: "700",
    marginTop: 4,
  },
  emptyBody: {
    color: "#B9B9B9",
    fontSize: 13,
    fontWeight: "500",
    textAlign: "center",
  },
  resetBtn: {
    marginTop: 10,
    paddingHorizontal: 14,
    paddingVertical: 10,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: "#B5B5B5",
    backgroundColor: "#101010",
  },
  resetBtnTxt: {
    color: "#F5F5F5",
    fontSize: 12,
    fontWeight: "700",
  },
  footer: {
    marginTop: 20,
    paddingTop: 20,
    borderTopWidth: 1,
    borderTopColor: "#171717",
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    flexWrap: "wrap",
    gap: 8,
  },
  footerTxt: {
    color: "#B9B9B9",
    fontSize: 11,
    fontWeight: "700",
    letterSpacing: 0.4,
  },
});

