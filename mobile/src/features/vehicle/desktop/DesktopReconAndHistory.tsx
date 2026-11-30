import { TouchableOpacity } from "@/src/components/HapticButtons";
import { View, Text, Image } from "react-native";
import { Ionicons } from "@expo/vector-icons";
import MarketAnalysisCard from "@/src/components/vehicle/MarketAnalysisCard";
import TyreEstimateCard from "@/src/components/vehicle/TyreEstimateCard";
import VehicleInsightsCard from "@/src/components/vehicle/VehicleInsightsCard";
import { webStyles } from "@/src/features/vehicle/webStyles";
import type { VehicleDetailView } from "@/src/features/vehicle/useVehicleDetail";

/** Reconditioning, service history and related cards in the left column (desktop). */
export function DesktopReconAndHistory({ view }: { view: VehicleDetailView }) {
  const {
    sub,
    colors,
    carouselPhotos,
    setCarouselIdx,
    styles,
    isOpen,
    toggleSection,
    analysing,
    handleMarketAnalysis,
    estimatingTyres,
    handleTyreEstimate,
    tyreCollapsed,
    setTyreCollapsed,
    loadingInsights,
    handleFetchInsights,
    insightsCollapsed,
    setInsightsCollapsed,
  } = view;
  return (
    <>
      {!sub.unseen &&
            Array.isArray((sub as any).reconditioning_items) &&
            ((sub as any).reconditioning_items?.length ?? 0) > 0 ? (
              <View
                style={webStyles.card}
                testID="web-vehicle-reconditioning"
              >
                <View style={webStyles.cardHeadRow}>
                  <View style={webStyles.cardHeadLeft}>
                    <Ionicons
                      name="construct-outline"
                      size={22}
                      color="#E5E5E5"
                    />
                    <View testID="web-vehicle-reconditioning-badge" />
                    <Text style={webStyles.cardTitle}>
                      Reconditioning Estimate
                    </Text>
                  </View>
                </View>
                <View style={styles.detailsList}>
                  {((sub as any).reconditioning_items || []).map(
                    (r: any, i: number) => {
                      const photos: string[] =
                        Array.isArray(r?.photos) && r.photos.length > 0
                          ? (r.photos as string[])
                          : r?.photo
                            ? [r.photo]
                            : [];
                      const heading =
                        r?.category || r?.label || "Reconditioning";
                      const amount = Number(r?.amount_zar ?? 0);
                      return (
                        <View key={i} style={styles.reconCardRow}>
                          <View style={styles.reconHeadRow}>
                            <Text style={styles.reconLabel}>{heading}</Text>
                            <Text style={styles.reconAmount}>
                              R {amount.toLocaleString()}
                            </Text>
                          </View>
                          {photos.length > 0 ? (
                            <View style={styles.reconPhotoStripDetail}>
                              {photos.map((uri, pIdx) => (
                                <TouchableOpacity
                                  key={pIdx}
                                  onPress={() => {
                                    const idx = carouselPhotos.findIndex(
                                      (c) => c.uri === uri,
                                    );
                                    if (idx >= 0) setCarouselIdx(idx);
                                  }}
                                  style={styles.reconThumbWrap}
                                  testID={`web-recon-thumb-${i}-${pIdx}`}
                                >
                                  <Image
                                    source={{ uri }}
                                    style={styles.reconThumb}
                                  />
                                </TouchableOpacity>
                              ))}
                            </View>
                          ) : null}
                        </View>
                      );
                    },
                  )}
                  <View style={styles.reconTotalRow}>
                    <Text style={styles.reconTotalLabel}>TOTAL</Text>
                    <Text style={styles.reconTotalValue}>
                      R{" "}
                      {(
                        (sub as any).reconditioning_total_zar ??
                        ((sub as any).reconditioning_items || []).reduce(
                          (s: number, x: any) =>
                            s + (Number(x?.amount_zar) || 0),
                          0,
                        )
                      ).toLocaleString()}
                    </Text>
                  </View>
                </View>
              </View>
            ) : null}

            {/* AI Market Analysis */}
  <View
                style={webStyles.card}
                testID="web-vehicle-market-analysis"
              >
                <View style={webStyles.adBlurbRow}>
                  <View
                    style={webStyles.adBadge}
                    testID="web-vehicle-market-analysis-badge"
                  >
                    <Ionicons
                      name="trending-up-outline"
                      size={22}
                      color="#E5E5E5"
                    />
                    <View style={webStyles.badgeAccentDot}>
                      <Ionicons name="sparkles" size={7} color="transparent" />
                    </View>
                  </View>
                  <View style={{ flex: 1, minWidth: 0 }}>
                    <MarketAnalysisCard
                      analysis={sub.market_analysis}
                      open={isOpen("ai")}
                      onToggle={() => toggleSection("ai")}
                      analysing={analysing}
                      onAnalyse={handleMarketAnalysis}
                      colors={colors}
                      styles={styles}
                    />
                  </View>
                </View>
              </View>

            {/* Tyre Replacement Estimate */}
  <View style={webStyles.card} testID="web-vehicle-tyre">
                <View style={webStyles.adBlurbRow}>
                  <View
                    style={webStyles.adBadge}
                    testID="web-vehicle-tyre-badge"
                  >
                    <Ionicons
                      name="ellipse-outline"
                      size={22}
                      color="#E5E5E5"
                    />
                    <View style={webStyles.badgeAccentDot}>
                      <Ionicons name="build" size={7} color="transparent" />
                    </View>
                  </View>
                  <View style={{ flex: 1, minWidth: 0 }}>
                    <TyreEstimateCard
                      tyreEstimate={sub.tyre_estimate}
                      estimating={estimatingTyres}
                      onEstimate={handleTyreEstimate}
                      colors={colors}
                      styles={styles}
                      collapsed={tyreCollapsed}
                      onToggleCollapsed={() => setTyreCollapsed((v) => !v)}
                    />
                  </View>
                </View>
              </View>

            {/* Recalls & Known Issues */}
  <View style={webStyles.card} testID="web-vehicle-recalls">
                <View style={webStyles.adBlurbRow}>
                  <View
                    style={webStyles.adBadge}
                    testID="web-vehicle-recalls-badge"
                  >
                    <Ionicons
                      name="warning-outline"
                      size={22}
                      color="#E5E5E5"
                    />
                    <View style={webStyles.badgeAccentDot}>
                      <Ionicons
                        name="alert"
                        size={8}
                        color="transparent"
                      />
                    </View>
                  </View>
                  <View style={{ flex: 1, minWidth: 0 }}>
                    <VehicleInsightsCard
                      insights={(sub as any).vehicle_insights}
                      loading={loadingInsights}
                      onFetch={handleFetchInsights}
                      colors={colors}
                      styles={styles}
                      collapsed={insightsCollapsed}
                      onToggleCollapsed={() =>
                        setInsightsCollapsed((v) => !v)
                      }
                    />
                  </View>
                </View>
              </View>
    </>
  );
}
