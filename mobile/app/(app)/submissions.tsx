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
import { TRADEAPP_OFFER_ACCENT, COVER_OFFER_ACCENT, MY_OFFER_ACCENT, DONE_DEAL_GREEN, type Submission, resolveSubMmCode, type DealBucket, computeDealBucket, fmtKm, fmtMoneyZar, type BucketCounts, type Draft } from "@/src/features/submissions/model";
import { makeStyles, v2Styles } from "@/src/features/submissions/styles";
import { webDeskStyles } from "@/src/features/submissions/webDeskStyles";
import { TextInputProxy, WebQuickKV } from "@/src/features/submissions/WebBits";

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

