import { Pressable } from "@/src/components/HapticButtons";
import { View, Text, ActivityIndicator } from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { DealOutcomeCard } from "@/src/components/vehicle/DealOutcomeCard";
import AdBlurbCard from "@/src/components/vehicle/AdBlurbCard";
import { webStyles } from "@/src/features/vehicle/webStyles";
import type { VehicleDetailView } from "@/src/features/vehicle/useVehicleDetail";

/** Right-column cards: deal tracking, outcome, offers and the advert blurb (desktop). */
export function DesktopDealCards({ view }: { view: VehicleDetailView }) {
  const {
    sub,
    isAdmin,
    isOwningDealer,
    user,
    colors,
    styles,
    dealSaving,
    setLiveListingsBrand,
    setLiveListingsOpen,
    effectiveDealDone,
    setDealOutcomeOptimistic,
    downloadingRecon,
    handleDownloadReconditioningPdf,
    setAssignSuppliersOpen,
    handleDownloadPdf,
    downloadingPdf,
    loadingAdBlurb,
    handleFetchAdBlurb,
    adBlurbCollapsed,
    setAdBlurbCollapsed,
  } = view;
  return (
    <>
      <View
                style={webStyles.card}
                testID="web-vehicle-live-listings"
              >
                <View style={webStyles.cardHeadRow}>
                  <View style={webStyles.cardHeadLeft}>
                    <Ionicons
                      name="globe-outline"
                      size={22}
                      color="#E5E5E5"
                    />
                    <Text style={webStyles.cardTitle}>
                      Check Live Listings
                    </Text>
                  </View>
                </View>
                <Text style={webStyles.cardBody}>
                  Compare live listings for this vehicle on AutoTrader, WeBuyCars and Cars.co.za, summarised here.
                </Text>
                <View
                  style={{ flexDirection: "row", gap: 10, flexWrap: "wrap" }}
                >
                  <Pressable
                    testID="web-vehicle-live-autotrader"
                    onPress={() => {
                      setLiveListingsBrand("autotrader");
                      setLiveListingsOpen(true);
                    }}
                    style={({ pressed }) => [
                      webStyles.secondaryBtn,
                      { flexDirection: "row", gap: 8, flex: 1, minWidth: 140 },
                      pressed && { opacity: 0.85 },
                    ]}
                  >
                    <Text style={webStyles.secondaryBtnText}>AutoTrader</Text>
                    <Ionicons
                      name="stats-chart-outline"
                      size={14}
                      color="#F5F5F5"
                    />
                  </Pressable>
                  <Pressable
                    testID="web-vehicle-live-webuycars"
                    onPress={() => {
                      setLiveListingsBrand("webuycars");
                      setLiveListingsOpen(true);
                    }}
                    style={({ pressed }) => [
                      webStyles.secondaryBtn,
                      { flexDirection: "row", gap: 8, flex: 1, minWidth: 140 },
                      pressed && { opacity: 0.85 },
                    ]}
                  >
                    <Text style={webStyles.secondaryBtnText}>WeBuyCars</Text>
                    <Ionicons
                      name="stats-chart-outline"
                      size={14}
                      color="#F5F5F5"
                    />
                  </Pressable>
                  <Pressable
                    testID="web-vehicle-live-carscoza"
                    onPress={() => {
                      setLiveListingsBrand("carscoza");
                      setLiveListingsOpen(true);
                    }}
                    style={({ pressed }) => [
                      webStyles.secondaryBtn,
                      { flexDirection: "row", gap: 8, flex: 1, minWidth: 140 },
                      pressed && { opacity: 0.85 },
                    ]}
                  >
                    <Text style={webStyles.secondaryBtnText}>Cars.co.za</Text>
                    <Ionicons
                      name="stats-chart-outline"
                      size={14}
                      color="#F5F5F5"
                    />
                  </Pressable>
                </View>
              </View>

            {/* Deal & Reconditioning */}
  <View style={webStyles.card} testID="web-vehicle-deal">
                <View style={webStyles.cardHeadRow}>
                  <View style={webStyles.cardHeadLeft}>
                    <Ionicons
                      name="checkmark-done-outline"
                      size={22}
                      color="#E5E5E5"
                    />
                    <Text style={webStyles.cardTitle}>
                      Deal & Reconditioning
                    </Text>
                  </View>
                </View>
                {isAdmin || isOwningDealer ? (
                  (() => {
                    const canEdit =
                      isAdmin ||
                      (isOwningDealer && !!(user?.is_manager ?? user?.is_pricing_agent));
                    return (
                      <DealOutcomeCard
                        dealDone={effectiveDealDone}
                        updating={dealSaving}
                        onSetDealOutcome={(val) =>
                          setDealOutcomeOptimistic(val)
                        }
                        canEdit={canEdit}
                        downloadingRecon={downloadingRecon}
                        onDownloadReconPdf={handleDownloadReconditioningPdf}
                        supplierAssignmentSummary={{
                          total:
                            sub?.reconditioning_items?.length || 0,
                          assigned: (
                            sub?.reconditioning_items || []
                          ).filter((r: any) => r?.supplier?.id).length,
                        }}
                        onAssignSuppliers={
                          canEdit
                            ? () => setAssignSuppliersOpen(true)
                            : undefined
                        }
                        colors={colors}
                      />
                    );
                  })()
                ) : (
                  <Text style={webStyles.cardBody}>
                    Deal tracking is not available in this view.
                  </Text>
                )}
              </View>

            {/* Valuation PDF */}
  <View
                style={webStyles.card}
                testID="web-vehicle-valuation-pdf"
              >
                <View style={webStyles.cardHeadRow}>
                  <View style={webStyles.cardHeadLeft}>
                    {/* PDF brand icon — built from nested Views so no
                        new assets or packages are needed. Dark rounded
                        frame with a red "PDF" pill top-left and a red
                        down-arrow bottom-right. */}
                    <View style={webStyles.pdfBadge}>
                      <View style={webStyles.pdfBadgePill}>
                        <Text style={webStyles.pdfBadgePillText}>PDF</Text>
                      </View>
                      <View style={webStyles.pdfBadgeArrow}>
                        <Ionicons
                          name="arrow-down"
                          size={10}
                          color="transparent"
                        />
                      </View>
                    </View>
                    <Ionicons
                      name="cloud-download-outline"
                      size={22}
                      color="#E5E5E5"
                      style={{ marginRight: 2 }}
                    />
                    <Text style={webStyles.cardTitle}>Valuation PDF</Text>
                  </View>
                </View>
                <Text style={webStyles.cardBody}>
                  Download the full valuation document with condition, tyre
                  estimate and any purchased reports.
                </Text>
                <Pressable
                  testID="web-vehicle-valuation-pdf-btn"
                  onPress={handleDownloadPdf}
                  disabled={downloadingPdf}
                  style={({ pressed }) => [
                    webStyles.pdfBtn,
                    downloadingPdf && webStyles.btnDisabled,
                    pressed && { backgroundColor: "#E5E5E5" },
                  ]}
                >
                  {downloadingPdf ? (
                    <ActivityIndicator size="small" color="#0C0C0C" />
                  ) : (
                    <>
                      <Ionicons
                        name="arrow-down-circle"
                        size={16}
                        color="#0C0C0C"
                      />
                      <Text style={webStyles.pdfBtnText}>
                        Download Valuation PDF
                      </Text>
                    </>
                  )}
                </Pressable>
                <Text style={webStyles.mutedLine}>
                  {sub.reference ? `${sub.reference} · ` : ""}
                  {sub.year ? `${sub.year} ` : ""}
                  {sub.make_name ? `${sub.make_name} ` : ""}
                  {sub.model_name || ""}
                  {typeof sub.mileage === "number"
                    ? ` · ${sub.mileage.toLocaleString("en-ZA")} km`
                    : ""}
                </Text>
              </View>

            {/* Advertising Blurb (conditional on deal-done + permission) */}
  <View style={webStyles.card} testID="web-vehicle-ad-blurb">
                <View style={webStyles.adBlurbRow}>
                  <View
                    style={webStyles.adBadge}
                    testID="web-vehicle-ad-blurb-badge"
                  >
                    <Ionicons
                      name="lock-closed-outline"
                      size={22}
                      color="#E5E5E5"
                    />
                    <View style={webStyles.adBadgePill}>
                      <Text style={webStyles.adBadgePillText}>AD</Text>
                    </View>
                    <View style={webStyles.adBadgeArrow}>
                      <Ionicons
                        name="arrow-up"
                        size={9}
                        color="transparent"
                        style={{ transform: [{ rotate: "45deg" }] }}
                      />
                    </View>
                  </View>
                  <View style={{ flex: 1, minWidth: 0 }}>
                    {effectiveDealDone === true &&
                    (isAdmin || isOwningDealer) ? (
                      <AdBlurbCard
                        blurb={(sub as any).ad_blurb}
                        loading={loadingAdBlurb}
                        onFetch={handleFetchAdBlurb}
                        colors={colors}
                        styles={styles}
                        collapsed={adBlurbCollapsed}
                        onToggleCollapsed={() =>
                          setAdBlurbCollapsed((v) => !v)
                        }
                      />
                    ) : (
                      <>
                        <Text style={webStyles.cardTitle}>
                          Advertising Blurb
                        </Text>
                        <Text
                          style={[webStyles.cardBody, { marginTop: 8 }]}
                        >
                          Mark the deal as Done to unlock AI-generated
                          advert copy for this vehicle.
                        </Text>
                      </>
                    )}
                  </View>
                </View>
              </View>
    </>
  );
}
