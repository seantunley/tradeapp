import type { WebDeskTab, WebDeskSortKey } from "@/src/features/submissions/deskTypes";
import { useMemo } from "react";
import { TouchableOpacity } from "@/src/components/HapticButtons";
import { View, Text, Image } from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { TRADEAPP_OFFER_ACCENT, COVER_OFFER_ACCENT, MY_OFFER_ACCENT, type Submission, resolveSubMmCode, type DealBucket, computeDealBucket } from "@/src/features/submissions/model";
import { QueuePhoto } from "@/src/features/admin-shell/QueuePhoto";
import type { useSubmissionsData } from "@/src/features/submissions/hooks/useSubmissionsData";
import type { useSubmissionRow } from "@/src/features/submissions/hooks/useSubmissionRow";

/** Grid cards (web) and the desktop table's filtered, sorted items and tab counts. */
export function useSubmissionsGridAndDesk(prev: ReturnType<typeof useSubmissionsData> & ReturnType<typeof useSubmissionRow>) {
  const {
    colors,
    styles,
    router,
    items,
    isAdmin,
    effectiveGridColumns,
    webDeskTab,
    webDeskSearch,
    webDeskFilterNoOffer,
    webDeskFilterMissingDetails,
    webDeskSortKey,
    webDeskSortDir,
  } = prev;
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
          <QueuePhoto car={item} style={styles.gridImgWrap}>
            {(uri) => (
              <>
                {uri ? (
                  <Image source={{ uri }} style={styles.gridImg} resizeMode="cover" />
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
              </>
            )}
            {/* Workflow status badge (PRICED / PENDING / NO OFFER) was
                already removed Nov 2026. The deal-outcome pill, the
                SUBJECT TO VIEW ribbon, and the condition rating were
                also stripped from this grid card in the Feb 2027
                redesign — the filter tile silo above tells the dealer
                where each submission sits, so these chips on the
                image overlay were redundant and visually noisy. */}
          </QueuePhoto>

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
              {item.status === "priced" && item.price != null ? (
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
                <Text style={[styles.offersRowLabel, { color: colors.queuePositive }]}>
                  {isAdmin ? "Dealer Offer" : "My Offer"}
                </Text>
                {item.dealer_offer_zar != null ? (
                  <Text style={[styles.offersRowValue, { color: colors.queuePositive, fontSize: 14 }]}>
                    R {item.dealer_offer_zar.toLocaleString()}
                  </Text>
                ) : (
                  <Text style={[styles.offersRowValueMuted, { color: colors.textSecondary }]}>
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

  return {
    renderGridCard,
    webDeskFilteredItems,
    webDeskTabCounts,
    filtersActive,
  };
}
