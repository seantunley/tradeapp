import { TouchableOpacity } from "@/src/components/HapticButtons";
import { View, Text, ActivityIndicator, Image, Animated } from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { buildWhatsappUrl, buildDealerMessage } from "@/src/utils/whatsapp";
import { DetailRow } from "@/src/features/admin-dashboard/DetailCells";
import type { WebAdminDashboardVM } from "@/src/features/admin-dashboard/useWebAdminDashboard";

/** Submitter, dealer, header, VIN matches, details and condition ratings. */
export function SubmissionOverview({ screen }: { screen: WebAdminDashboardVM }) {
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
  return (
    <>
      {/* Dealer branding banner — cover photo + circular
                  profile pic + submitter name + dealership. Rendered
                  above the unseen banner so it's the first thing the
                  admin sees when pricing a vehicle. */}
              {selected.submitter_cover_photo || selected.submitter_profile_pic || selected.submitted_by_name ? (
                <View style={styles.adminDealerBanner} testID="admin-dealer-banner">
                  <View style={styles.adminDealerBannerCover}>
                    {selected.submitter_cover_photo ? (
                      <Image
                        source={{ uri: selected.submitter_cover_photo }}
                        style={{ width: "100%", height: "100%" }}
                        resizeMode="cover"
                      />
                    ) : (
                      <View style={styles.adminDealerBannerCoverEmpty}>
                        <Ionicons name="business-outline" size={22} color={colors.textDisabled} />
                      </View>
                    )}
                  </View>
                  <View style={styles.adminDealerAvatarWrap}>
                    {selected.submitter_profile_pic ? (
                      <Image
                        source={{ uri: selected.submitter_profile_pic }}
                        style={styles.adminDealerAvatar}
                      />
                    ) : (
                      <View style={styles.adminDealerAvatarFallback}>
                        <Ionicons name="person" size={20} color={colors.primary} />
                      </View>
                    )}
                  </View>
                  <View style={styles.adminDealerBody}>
                    {selected.submitted_by_name ? (
                      <Text style={styles.adminDealerName} numberOfLines={1}>
                        {selected.submitted_by_name}
                        {selected.submitted_by_job_title ? (
                          <Text style={styles.adminDealerJob}> · {selected.submitted_by_job_title}</Text>
                        ) : null}
                      </Text>
                    ) : null}
                    {selected.company_name ? (
                      <View style={styles.adminDealerCompanyRow}>
                        <Ionicons name="briefcase-outline" size={11} color={colors.textSecondary} />
                        <Text style={styles.adminDealerCompany} numberOfLines={1}>
                          {selected.company_name}
                        </Text>
                      </View>
                    ) : null}
                  </View>
                </View>
              ) : null}

              {/* Dealer — moved up here (right below the cover) so the
                  admin sees who submitted the vehicle and can WhatsApp
                  the dealer BEFORE they scroll through details. */}
              <View style={styles.dealerBox}>
                <Text style={styles.boxTitle}>SUBMITTED BY</Text>
                <View style={styles.dealerRow}>
                  <View style={{ flex: 1 }}>
                    <Text style={styles.dealerName}>{selected.dealer_name}</Text>
                    <Text style={styles.dealerMeta}>{selected.company_name}</Text>
                    <Text style={styles.dealerMeta}>{selected.dealer_email}</Text>
                    {selected.dealer_phone ? (
                      <Text style={styles.dealerMeta}>{selected.dealer_phone}</Text>
                    ) : null}
                  </View>
                  {selected.dealer_phone ? (
                    <TouchableOpacity
                      testID="admin-whatsapp-button"
                      style={styles.whatsappBtn}
                      onPress={() => {
                        const url = buildWhatsappUrl(
                          selected.dealer_phone!,
                          buildDealerMessage({
                            dealerFirstName: selected.dealer_first_name,
                            reference: selected.reference,
                            year: selected.year,
                            make: selected.make_name,
                            model: selected.model_name,
                            derivative: selected.derivative_name,
                            price: selected.price,
                            priceNotes: selected.price_notes,
                          })
                        );
                        // @ts-ignore web-only
                        window.open(url, "_blank");
                      }}
                    >
                      <Ionicons name="logo-whatsapp" size={18} color="#25D366" />
                      <Text style={styles.whatsappBtnText}>WhatsApp</Text>
                    </TouchableOpacity>
                  ) : null}
                </View>
              </View>

              {selected.unseen ? (
                <View style={styles.detailUnseenBanner} testID="admin-unseen-banner">
                  <Ionicons name="eye-off" size={20} color={colors.danger} />
                  <View style={{ flex: 1 }}>
                    <Text style={styles.detailUnseenTitle}>
                      Vehicle Unseen — Subject to View & Less to Spend
                    </Text>
                    <Text style={styles.detailUnseenHint}>
                      Desktop valuation. Dealer has NOT physically inspected the vehicle. Price this cautiously.
                    </Text>
                  </View>
                </View>
              ) : null}
              <View style={styles.detailHeader}>
                <View style={styles.adminHeroTitle}>
                  <View style={styles.adminHeroAccent} />
                  <View style={{ flex: 1, minWidth: 0 }}>
                    <Text style={styles.detailRef}>{selected.reference ?? "—"}</Text>
                    {/* Hero title — MAKE + DERIVATIVE (model line dropped
                        because the derivative already embeds the model). */}
                    <Text style={styles.adminHeroBrand} numberOfLines={1}>
                      {selected.make_name}
                    </Text>
                    <Text style={styles.adminHeroDerivative} numberOfLines={2}>
                      {selected.derivative_name}
                    </Text>
                    <Text style={styles.adminHeroMeta}>
                      {selected.year}
                      {typeof selected.mileage === "number"
                        ? `  ·  ${selected.mileage.toLocaleString("en-ZA")} km`
                        : ""}
                    </Text>
                    {/* Inline "Submitted by" pill removed — the full
                        SUBMITTED BY card with WhatsApp now sits above,
                        immediately below the dealer branding banner. */}
                  </View>
                </View>
                <TouchableOpacity
                  testID="admin-delete-button"
                  style={styles.deleteBtn}
                  onPress={handleDelete}
                  disabled={deleting}
                >
                  {deleting ? (
                    <ActivityIndicator size="small" color={colors.danger} />
                  ) : (
                    <>
                      <Ionicons name="trash-outline" size={16} color={colors.danger} />
                      <Text style={styles.deleteBtnText}>Delete</Text>
                    </>
                  )}
                </TouchableOpacity>
              </View>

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
                        Previous submission found on this VIN
                      </Text>
                      <Text style={styles.vinCompareBannerSub}>
                        {vinMatches.length} prior valuation{vinMatches.length === 1 ? "" : "s"} · Tap to compare side-by-side
                      </Text>
                    </View>
                    <Ionicons name="chevron-forward" size={20} color="#fff" />
                  </TouchableOpacity>
                </Animated.View>
              ) : null}

              {/* Vehicle Details — vertical spec list, easy to scan top-to-bottom */}
              <Text style={styles.groupTitle}>Vehicle Details</Text>
              <View style={styles.detailsList}>
                <DetailRow label="Year Registered" value={String(selected.year_registered ?? selected.year)} />
                <DetailRow label="Make" value={selected.make_name} />
                <DetailRow label="Model" value={selected.model_name} />
                <DetailRow label="Derivative" value={selected.derivative_name} />
                <DetailRow label="Mileage" value={`${selected.mileage.toLocaleString()} km`} />
                <DetailRow label="Transmission" value={selected.transmission ?? "—"} />
                <DetailRow label="Fuel Type" value={selected.fuel_type ?? "—"} />
                <DetailRow label="Colour" value={selected.colour} />
                <DetailRow label="Rim Size" value={selected.rim_size ? `${selected.rim_size}″` : "—"} />
                {selected.variant_manufacture_range && selected.variant_manufacture_range.min && selected.variant_manufacture_range.max ? (
                  <DetailRow
                    label="Model Year Run"
                    value={
                      selected.variant_manufacture_range.min === selected.variant_manufacture_range.max
                        ? String(selected.variant_manufacture_range.min)
                        : `${selected.variant_manufacture_range.min} – ${selected.variant_manufacture_range.max}`
                    }
                  />
                ) : null}
                <DetailRow label="Year of Production" value={String(selected.year_of_production ?? selected.year)} last />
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
                    <DetailRow label="Mechanical Health" value={`${selected.mechanical_condition} / 10`} />
                    <DetailRow label="Cosmetic Appearance" value={`${selected.cosmetic_condition} / 10`} />
                    <DetailRow label="Interior Condition" value={`${selected.interior_condition} / 10`} />
                    <DetailRow label="General Condition" value={`${selected.history_condition} / 10`} />
                  </>
                ) : (
                  <>
                    <DetailRow label="Exterior" value={selected.exterior_condition ? `${selected.exterior_condition} / 10` : "—"} />
                    <DetailRow label="Interior" value={selected.interior_condition ? `${selected.interior_condition} / 10` : "—"} />
                    <DetailRow label="Tyres" value={selected.tyre_condition ? `${selected.tyre_condition} / 10` : "—"} />
                  </>
                )}
                <DetailRow
                  label="Previous Accident Damage"
                  value={selected.accident_damage ? "Yes" : "None"}
                  color={selected.accident_damage ? colors.danger : colors.text}
                />
                {selected.accident_damage && selected.accident_damage_types && selected.accident_damage_types.length > 0 ? (
                  <DetailRow
                    label="Damage Types"
                    value={selected.accident_damage_types.join(", ")}
                    color={colors.danger}
                  />
                ) : null}
                <DetailRow
                  label="Paint Evidence"
                  value={selected.paint_evidence ? "Yes" : "No"}
                  color={selected.paint_evidence ? colors.danger : colors.text}
                  last={!(selected.paint_evidence && selected.paint_quality)}
                />
                {selected.paint_evidence && selected.paint_quality ? (
                  <DetailRow label="Paint Repair Quality" value={selected.paint_quality} last />
                ) : null}
              </View>
              </>
              ) : null}
    </>
  );
}
