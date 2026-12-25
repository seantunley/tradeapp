import { TouchableOpacity } from "@/src/components/HapticButtons";
import { View, Text, Image } from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { TRADEAPP_OFFER_ACCENT, COVER_OFFER_ACCENT, MY_OFFER_ACCENT, type Submission, resolveSubMmCode } from "@/src/features/submissions/model";
import { QueuePhoto } from "@/src/features/admin-shell/QueuePhoto";
import type { useSubmissionsData } from "@/src/features/submissions/hooks/useSubmissionsData";

/** Grid cards (web, from 700 px). */
export function useSubmissionsGrid(prev: ReturnType<typeof useSubmissionsData>) {
  const {
    colors,
    styles,
    router,
    effectiveGridColumns,
  } = prev;
  // ---- Grid card renderer (WeBuyCars-style — web only) --------------
  // Image-forward layout with the front photo at the top, title + meta
  // beneath, and a subtle price/status footer. Tapping any card opens
  // the vehicle detail.
  const renderGridCard = (item: Submission) => {
    const gridColWidth = `${(100 / effectiveGridColumns).toFixed(4)}%` as any;
    // Feb 2027: the deal-outcome overlay chip, SUBJECT TO VIEW
    // ribbon and condition rating were removed from this grid card
    // alongside the list-card redesign — the filter tile silo above
    // tells the admin where each submission sits.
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
                redesign — the filter tile silo above tells the admin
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
                list card: the same grouped TradeAPP / Cover Offer / Dealer
                Offer panel across both views. */}
            <View style={styles.offersPanel}>
              {item.status === "priced" && item.price != null ? (
                <View style={styles.offersRow}>
                  <View style={[styles.offersDot, { backgroundColor: TRADEAPP_OFFER_ACCENT }]} />
                  <Text style={styles.offersRowLabel}>TradeApp Offer</Text>
                  <Text style={[styles.offersRowValue, { color: colors.text, fontSize: 14 }]}>
                    R {item.price.toLocaleString()}
                  </Text>
                </View>
              ) : item.status === "declined" ? (
                <View style={styles.offersRow}>
                  <View style={[styles.offersDot, { backgroundColor: TRADEAPP_OFFER_ACCENT }]} />
                  <Text style={styles.offersRowLabel}>TradeApp Offer</Text>
                  <Text style={[styles.offersRowValueMuted, { color: colors.textSecondary }]}>
                    No offer
                  </Text>
                </View>
              ) : (
                <View style={styles.offersRow}>
                  <View style={[styles.offersDot, { backgroundColor: TRADEAPP_OFFER_ACCENT }]} />
                  <Text style={styles.offersRowLabel}>TradeApp Offer</Text>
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
                  Dealer Offer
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
  return {
    renderGridCard,
  };
}
