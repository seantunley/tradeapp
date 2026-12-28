import { Pressable } from "@/src/components/HapticButtons";
import { View, Text, StyleSheet } from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { LinearGradient } from "expo-linear-gradient";
import type { HomeScreenVM } from "@/src/features/home/useHomeScreen";
import { TransUnionLogo } from "@/src/redesign/TransUnionLogo";
import { guideMonth } from "@/src/features/vehicle/tuAnswer";

/** Feature tiles and the deal-outcome figures (phone). */
export function HomeTilesAndDeals({ view }: { view: HomeScreenVM }) {
  const {
    dealOutcomes,
    router,
    setTuGuideOpen,
    guideInUse,
    styles,
    isNativeMobile,
    NATIVE_PALETTE,
    isWide,
    colors,
    coversTotal30d,
  } = view;
  return (
    <>
      {/* ---------- TransUnion Values Guide tile (native + narrow web) ----------
              Standalone VIN + plate → trade/retail lookup. No submission
              required; every lookup is audited server-side in
              `tu_lookup_log`. Positioned below the quick-nav grid
              (Dave Feb 2026). Logo + title + chevron only — no subtitle.
              Native uses the new palette (#191C20 card / #30343A
              border) while narrow web keeps the shared tuGuideTile
              style untouched. */}
          <Pressable
            testID="native-tu-values-guide-tile"
            onPress={() => setTuGuideOpen(true)}
            style={({ pressed }) => [
              styles.tuGuideTile,
              isNativeMobile && {
                backgroundColor: NATIVE_PALETTE.card,
                borderColor: NATIVE_PALETTE.border,
              },
              pressed && { opacity: 0.92 },
            ]}
            accessibilityRole="button"
            accessibilityLabel="Open TransUnion Values Guide"
          >
            <TransUnionLogo height={22} color="#F5F5F5" />
            <Text
              style={[
                styles.tuGuideTitle,
                isNativeMobile && { color: NATIVE_PALETTE.text },
              ]}
              numberOfLines={1}
            >
              TransUnion Values Guide
            </Text>
            <View style={{ flex: 1 }} />
            <Ionicons
              name="chevron-forward"
              size={22}
              color={isNativeMobile ? NATIVE_PALETTE.textMuted : "#F5F5F5"}
            />
          </Pressable>
          {guideMonth(guideInUse) ? (
            <Text testID="home-tu-guide" style={{ color: "#B5B8BE", fontSize: 13, marginTop: 8, marginLeft: 16 }}>
              {`Guide in use: ${guideMonth(guideInUse)}`}
            </Text>
          ) : null}

          {/* Live "Value of Cars Covered in the last 30 Days" banner —
              hidden on native (Feb 2026 refresh) but preserved on
              narrow web so the shared code path remains byte-identical.
              Deliberately NOT a flip tile / not tied to rewards — it's a
              running figure of TradeAPP's real cover activity, formatted
              with comma thousand-separators (en-US). */}
          {!isNativeMobile && coversTotal30d != null ? (
            <View style={styles.coversBannerWrap}>
              <LinearGradient
                colors={[colors.primary + "55", colors.primary + "22", "transparent"]}
                start={{ x: 0, y: 0 }}
                end={{ x: 1, y: 1 }}
                style={StyleSheet.absoluteFill}
                pointerEvents="none"
              />
              <View style={styles.coversBannerRow}>
                <View style={styles.coversBannerIconChip}>
                  <Ionicons name="trending-up" size={26} color={colors.primary} />
                </View>
                <View style={{ flex: 1, minWidth: 0 }}>
                  <Text style={styles.coversBannerEyebrow}>LIVE — LAST 30 DAYS</Text>
                  <Text style={styles.coversBannerLabel}>
                    Value of Cars Covered
                  </Text>
                  <Text style={styles.coversBannerValue} testID="covers-banner-value">
                    R{coversTotal30d.toLocaleString("en-US")}
                  </Text>
                </View>
              </View>
            </View>
          ) : null}

          {/* -------- Deal Outcomes reporting tile --------
              Shows PENDING / DEAL DONE / NO DEAL DONE counts for all
              dealerships, as three coloured pills + a "sold" callout. */}
          {dealOutcomes && dealOutcomes.total > 0 ? (
            <View style={styles.dealStatWrap} testID="deal-outcomes-tile">
              <Pressable
                style={styles.dealStatHead}
                onPress={() => router.push("/(app)/deal-outcomes?bucket=pending" as never)}
                testID="deal-outcomes-header"
              >
                <View style={{ flex: 1, minWidth: 0 }}>
                  <Text style={styles.dealStatEyebrow}>
                    ALL DEALERSHIPS
                  </Text>
                  <Text style={styles.dealStatTitle}>Deal Outcomes</Text>
                  <Text style={styles.dealStatSub}>
                    Tap for the 90-day report · outcome & win-rate.
                  </Text>
                </View>
                <View style={styles.dealStatTotalChip}>
                  <Text style={styles.dealStatTotalNum}>{dealOutcomes.total}</Text>
                  <Text style={styles.dealStatTotalLbl}>TOTAL</Text>
                </View>
              </Pressable>
              <View style={styles.dealStatRow}>
                <Pressable
                  style={[styles.dealStatCard, styles.dealStatCardPending]}
                  onPress={() => router.push("/(app)/deal-outcomes?bucket=pending" as never)}
                  testID="deal-outcome-pending"
                >
                  <Ionicons name="hourglass-outline" size={16} color="#E5E7EB" />
                  <Text style={[styles.dealStatValue, { color: "#E5E7EB" }]}>
                    {dealOutcomes.pending}
                  </Text>
                  <Text style={styles.dealStatLabel}>PENDING</Text>
                  <Text style={styles.dealStatHint} numberOfLines={1}>
                    Awaiting outcome
                  </Text>
                </Pressable>
                <Pressable
                  style={[styles.dealStatCard, styles.dealStatCardDone]}
                  onPress={() => router.push("/(app)/deal-outcomes?bucket=deal_done" as never)}
                  testID="deal-outcome-done"
                >
                  <Ionicons name="checkmark-circle" size={16} color="#1F7A3A" />
                  <Text style={[styles.dealStatValue, { color: "#1F7A3A" }]}>
                    {dealOutcomes.deal_done}
                  </Text>
                  <Text style={styles.dealStatLabel}>DEAL DONE</Text>
                  <Text style={styles.dealStatHint} numberOfLines={1}>
                    {dealOutcomes.sold} sold
                  </Text>
                </Pressable>
                <Pressable
                  style={[styles.dealStatCard, styles.dealStatCardNo]}
                  onPress={() => router.push("/(app)/deal-outcomes?bucket=no_deal" as never)}
                  testID="deal-outcome-no"
                >
                  <Ionicons name="close-circle" size={16} color="#DC2626" />
                  <Text style={[styles.dealStatValue, { color: "#DC2626" }]}>
                    {dealOutcomes.no_deal}
                  </Text>
                  <Text style={styles.dealStatLabel}>NO DEAL</Text>
                  <Text style={styles.dealStatHint} numberOfLines={1}>
                    Not proceeded
                  </Text>
                </Pressable>
              </View>
              {/* Gross-profit strip removed Nov 2026 — the number was
                  informational rather than actionable and dealers found
                  it distracting under the primary Deal Outcomes counts. */}
            </View>
          ) : null}

          {/* Section heading above the marketing tiles on wide — helps
              signpost that the below area is the pitch, not primary UI. */}
          {isWide ? (
            <View style={styles.sectionHead}>
              <Text style={styles.sectionEyebrow}>WHY TRADEAPP</Text>
              <Text style={styles.sectionTitle}>Everything you need to trade with confidence</Text>
            </View>
          ) : null}

          {/* Compact iOS-style app-icon grid for quick-nav tiles. Renders
              4-up on phones and 6-up on wide screens. Sits above the
              marketing/hero tiles so the primary destinations are the
              first thing the eye lands on. */}

          {/* Flip-tiles — HIDDEN on native (Feb 2026 refresh removes
              the "Verified Dealer Network" flip tile and the companion
              Advertising flip tile from the dealer home). Narrow web
              keeps the full stack so the shared code path remains
              byte-identical for Dave's web browsers. */}
    </>
  );
}
