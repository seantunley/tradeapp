import { modelName } from "@/src/utils/carName";
import { TouchableOpacity } from "@/src/components/HapticButtons";
import { View, Text, Image, Animated } from "react-native";
import { TradeAppLoading } from "@/src/components/brand/TradeAppLoading";
import { Ionicons } from "@expo/vector-icons";
import { buildWhatsappUrl, buildDealerMessage } from "@/src/utils/whatsapp";
import { DetailRow } from "@/src/features/admin-dashboard/DetailCells";
import type { WebAdminDashboardVM } from "@/src/features/admin-dashboard/useWebAdminDashboard";

/**
 * The submission's warnings (unseen vehicle, earlier valuations of the same VIN) with `part="notices"`, or its
 * vehicle details and condition ratings with `part="details"`. The header (car, dealer, actions) is SubmissionHeader.
 */
export function SubmissionOverview({ screen, part }: { screen: WebAdminDashboardVM; part: "notices" | "details" }) {
  const {
    styles,
    colors,
    selected,
    handleDelete,
    deleting,
    vinMatches,
    vinPulseScale,
    vinPulseOpacity,
    setVinCompareOpen,
  } = screen;
  if (!selected) return null; // rendered only once a submission is selected
  if (part === "notices") {
    return (
      <>
              {selected.unseen ? (
                <View style={styles.detailUnseenBanner} testID="admin-unseen-banner">
                  <Ionicons name="eye-off" size={20} color={colors.danger} />
                  <View style={{ flex: 1 }}>
                    <Text style={styles.detailUnseenTitle}>
                      Vehicle not seen in person: subject to viewing
                    </Text>
                    <Text style={styles.detailUnseenHint}>
                      Desktop valuation. The dealer has not inspected the car, so price it cautiously.
                    </Text>
                  </View>
                </View>
              ) : null}
              {/* VIN-match compare CTA — pulsing red banner directly
                  below the hero row so the admin can't miss it when
                  the same VIN has been valued before. Auto-hidden if
                  there are no prior matches. */}
              {vinMatches.length > 0 ? (
                <Animated.View
                  style={[
                    styles.vinCompareBanner,
                    { transform: [{ scale: vinPulseScale }], opacity: vinPulseOpacity },
                  ]}
                >
                  <TouchableOpacity
                    testID="vin-compare-open-chip"
                    style={styles.vinCompareBannerInner}
                    onPress={() => setVinCompareOpen(true)}
                    accessibilityRole="button"
                    accessibilityLabel={`Compare with ${vinMatches.length} previous submission${vinMatches.length === 1 ? "" : "s"}`}
                  >
                    <View style={styles.vinCompareBannerDot} />
                    <Ionicons name="git-compare" size={18} color="#fff" />
                    <View style={{ flex: 1 }}>
                      <Text style={styles.vinCompareBannerTitle}>
                        This VIN has been valued before
                      </Text>
                      <Text style={styles.vinCompareBannerSub}>
                        {vinMatches.length} prior valuation{vinMatches.length === 1 ? "" : "s"}, select to compare side by side
                      </Text>
                    </View>
                    <Ionicons name="chevron-forward" size={20} color="#fff" />
                  </TouchableOpacity>
                </Animated.View>
              ) : null}

      </>
    );
  }
  return (
    <>
              {/* Vehicle Details — vertical spec list, easy to scan top-to-bottom */}
              <Text style={styles.groupTitle}>Vehicle details</Text>
              <View style={styles.detailsList}>
                <DetailRow label="Year registered" value={String(selected.year_registered ?? selected.year)} />
                <DetailRow label="Make" value={selected.make_name} />
                <DetailRow label="Model" value={modelName(selected.model_name, selected.derivative_name, selected.make_name)} />
                <DetailRow label="Derivative" value={selected.derivative_name} />
                <DetailRow label="Mileage" value={typeof selected.mileage === "number" ? `${selected.mileage.toLocaleString("en-ZA")} km` : null} />
                <DetailRow label="Transmission" value={selected.transmission} />
                <DetailRow label="Fuel type" value={selected.fuel_type} />
                <DetailRow label="Colour" value={selected.colour} />
                <DetailRow label="Rim size" value={selected.rim_size ? `${selected.rim_size}″` : null} />
                {selected.variant_manufacture_range && selected.variant_manufacture_range.min && selected.variant_manufacture_range.max ? (
                  <DetailRow
                    label="Model years"
                    value={
                      selected.variant_manufacture_range.min === selected.variant_manufacture_range.max
                        ? String(selected.variant_manufacture_range.min)
                        : `${selected.variant_manufacture_range.min} – ${selected.variant_manufacture_range.max}`
                    }
                  />
                ) : null}
                <DetailRow label="Year of production" value={String(selected.year_of_production ?? selected.year)} last />
              </View>

              {/* Condition detail — 4 pillars for new submissions, legacy 3 fallback.
                  HIDDEN when the submission is flagged as `unseen` — no
                  physical inspection was performed, so ratings are
                  meaningless. The red banner at the top of the pane
                  already tells the admin to price cautiously. */}
              {!selected.unseen ? (
              <>
              <Text style={styles.groupTitle}>Condition</Text>
              <View style={styles.detailsList}>
                {typeof selected.mechanical_condition === "number" ? (
                  <>
                    <DetailRow label="Mechanical" value={`${selected.mechanical_condition} / 10`} />
                    <DetailRow label="Cosmetic" value={`${selected.cosmetic_condition} / 10`} />
                    <DetailRow label="Interior" value={`${selected.interior_condition} / 10`} />
                    <DetailRow label="General" value={`${selected.history_condition} / 10`} />
                  </>
                ) : (
                  <>
                    <DetailRow label="Exterior" value={selected.exterior_condition ? `${selected.exterior_condition} / 10` : "—"} />
                    <DetailRow label="Interior" value={selected.interior_condition ? `${selected.interior_condition} / 10` : "—"} />
                    <DetailRow label="Tyres" value={selected.tyre_condition ? `${selected.tyre_condition} / 10` : "—"} />
                  </>
                )}
                <DetailRow
                  label="Previous accident damage"
                  value={selected.accident_damage ? "Yes" : "None"}
                  color={selected.accident_damage ? colors.danger : colors.text}
                />
                {selected.accident_damage && selected.accident_damage_types && selected.accident_damage_types.length > 0 ? (
                  <DetailRow
                    label="Damage types"
                    value={selected.accident_damage_types.join(", ")}
                    color={colors.danger}
                  />
                ) : null}
                <DetailRow
                  label="Paint evidence"
                  value={selected.paint_evidence ? "Yes" : "No"}
                  color={selected.paint_evidence ? colors.danger : colors.text}
                  last={!(selected.paint_evidence && selected.paint_quality)}
                />
                {selected.paint_evidence && selected.paint_quality ? (
                  <DetailRow label="Paint repair quality" value={selected.paint_quality} last />
                ) : null}
              </View>
              </>
              ) : null}
    </>
  );
}
