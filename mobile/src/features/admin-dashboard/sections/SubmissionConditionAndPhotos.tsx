import { TouchableOpacity } from "@/src/components/HapticButtons";
import { View, Text, Image } from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { fonts } from "@/src/theme";
import { computeServiceGap, formatMonthsAgo, formatKm } from "@/src/utils/format";
import { resolvePhoto } from "@/src/utils/vehicle-detail";
import { PHOTO_ORDER } from "@/src/features/admin-dashboard/helpers";
import { HeroPill, DetailRow } from "@/src/features/admin-dashboard/DetailCells";
import type { WebAdminDashboardVM } from "@/src/features/admin-dashboard/useWebAdminDashboard";

/** `part="history"`: service history, warranty, reconditioning and identity. `part="photos"`: photos and the condition score. */
export function SubmissionConditionAndPhotos({ screen, part }: { screen: WebAdminDashboardVM; part: "history" | "photos" }) {
  const {
    styles,
    colors,
    selected,
    carouselPhotos,
    setCarouselIdx,
    averageRating,
    setConditionInfoOpen,
  } = screen;
  if (!selected) return null; // rendered only once a submission is selected
  if (part === "history") {
    return (
      <>
      {/* --- end !unseen: Condition + Damage + Paint --- */}

              {/* Service history — hidden when the submission is flagged as unseen. */}
              {!selected.unseen && selected.service_history ? (
                <>
                  <Text style={styles.groupTitle}>Service history</Text>
                  <View style={styles.detailsList}>
                    <DetailRow label="History" value={selected.service_history} />
                    <DetailRow
                      label="Last Service"
                      value={
                        selected.last_service_date && selected.last_service_date !== "TBC"
                          ? selected.last_service_date
                          : "TBC"
                      }
                    />
                    <DetailRow
                      label="Service Mileage"
                      value={
                        selected.last_service_mileage
                          ? `${selected.last_service_mileage.toLocaleString()} km`
                          : "TBC"
                      }
                    />
                    {(() => {
                      // Derived "gap since last service" — mirrors the dealer
                      // valuation view. Amber >12m or >15,000 km; red >24m or
                      // >30,000 km.
                      const gap = computeServiceGap(
                        selected.last_service_date,
                        selected.last_service_mileage,
                        selected.mileage,
                      );
                      if (gap.monthsAgo == null && gap.kmSince == null) return null;
                      const timeColour =
                        gap.monthsAgo != null && gap.monthsAgo >= 24
                          ? colors.danger
                          : gap.monthsAgo != null && gap.monthsAgo >= 12
                          ? colors.warning
                          : colors.success;
                      const kmColour =
                        gap.kmSince != null && gap.kmSince >= 30000
                          ? colors.danger
                          : gap.kmSince != null && gap.kmSince >= 15000
                          ? colors.warning
                          : colors.success;
                      return (
                        <>
                          <DetailRow
                            label="Time Since Service"
                            value={gap.monthsAgo != null ? formatMonthsAgo(gap.monthsAgo) : "—"}
                            color={timeColour}
                          />
                          <DetailRow
                            label="Mileage Since Service"
                            value={gap.kmSince != null ? formatKm(gap.kmSince) : "—"}
                            color={kmColour}
                            last
                          />
                        </>
                      );
                    })()}
                  </View>
                </>
              ) : null}

              {/* Warranty & Maintenance Plan — dealer answer at valuation. */}
              {!selected.unseen && (selected.factory_warranty_status || selected.maintenance_plan_status || selected.factory_warranty !== undefined) ? (
                <>
                  <Text style={styles.groupTitle}>Warranty and maintenance plan</Text>
                  <View style={styles.detailsList}>
                    {(() => {
                      const fwStatus = selected.factory_warranty_status
                        || (selected.factory_warranty === true ? "active" : selected.factory_warranty === false ? "expired" : null);
                      const label = (v: string | null | undefined) =>
                        v === "active" ? "Active" : v === "expired" ? "Expired" : "Not answered";
                      const colour = (v: string | null | undefined) =>
                        v === "active" ? colors.success : v === "expired" ? colors.danger : colors.textSecondary;
                      return (
                        <>
                          <DetailRow
                            label="Factory Warranty"
                            value={label(fwStatus)}
                            color={colour(fwStatus)}
                          />
                          <DetailRow
                            label="Maintenance Plan"
                            value={label(selected.maintenance_plan_status)}
                            color={colour(selected.maintenance_plan_status)}
                            last
                          />
                        </>
                      );
                    })()}
                  </View>
                </>
              ) : null}

              {/* Reconditioning */}
              {!selected.unseen && selected.reconditioning_items && selected.reconditioning_items.length > 0 ? (
                <>
                  <Text style={styles.groupTitle}>Reconditioning estimate</Text>
                  <View style={styles.detailsList}>
                    {selected.reconditioning_items.map((r: any, i) => {
                      const photos: string[] = Array.isArray(r?.photos) && r.photos.length > 0
                        ? r.photos.filter((x: any) => typeof x === "string" && x)
                        : r?.photo
                          ? [r.photo]
                          : [];
                      const heading = r?.category || r?.label || "Reconditioning";
                      return (
                        <View key={i} style={styles.adminReconCard}>
                          <View style={styles.adminReconHeadRow}>
                            <Text style={[styles.detailRowLabel, { flex: 1 }]}>{heading}</Text>
                            <Text style={[styles.detailRowValue, { fontFamily: fonts.mono }]}>
                              R {r.amount_zar.toLocaleString()}
                            </Text>
                          </View>
                          {photos.length > 0 ? (
                            <View style={styles.adminReconPhotoStrip}>
                              {photos.map((uri, pIdx) => (
                                <TouchableOpacity
                                  key={pIdx}
                                  onPress={() => {
                                    const idx = carouselPhotos.findIndex((c) => c.uri === uri);
                                    if (idx >= 0) setCarouselIdx(idx);
                                  }}
                                  style={styles.reconThumbWrap}
                                  testID={`admin-recon-thumb-${i}-${pIdx}`}
                                >
                                  <Image source={{ uri }} style={{ width: "100%", height: "100%" }} resizeMode="cover" />
                                </TouchableOpacity>
                              ))}
                            </View>
                          ) : null}
                        </View>
                      );
                    })}
                    <View style={styles.reconTotalRow}>
                      <Text style={styles.detailRowLabel}>Total</Text>
                      <Text style={styles.reconTotal}>
                        R{" "}
                        {(selected.reconditioning_total_zar ??
                          selected.reconditioning_items.reduce(
                            (s, x) => s + (x.amount_zar || 0),
                            0
                          )
                        ).toLocaleString()}
                      </Text>
                    </View>
                  </View>
                </>
              ) : null}

              {/* Identity */}
              <Text style={styles.groupTitle}>Identity</Text>
              <View style={styles.detailsList}>
                <DetailRow label="VIN" value={selected.vin || null} mono />
                <DetailRow label="Engine number" value={selected.engine_number || null} mono last />
              </View>

      </>
    );
  }
  return (
    <>
              {/* Photos */}
              <Text style={styles.groupTitle}>Photos <Text style={styles.groupHint}>Select one to enlarge</Text></Text>
              <View style={styles.photoRow}>
                {PHOTO_ORDER.map((p) => {
                  const uri = resolvePhoto(selected.photos, p.key, p.fallback);
                  return uri ? (
                    <TouchableOpacity
                      key={p.key}
                      style={styles.photo}
                      testID={`admin-photo-${p.key}`}
                      onPress={() => {
                        const idx = carouselPhotos.findIndex((c) => c.uri === uri);
                        if (idx >= 0) setCarouselIdx(idx);
                      }}
                    >
                      <Image source={{ uri }} style={{ width: "100%", height: "100%" }} resizeMode="cover" />
                      <View style={styles.photoBadge}>
                        <Text style={styles.photoBadgeText}>{p.label}</Text>
                        <Ionicons name="expand-outline" size={12} color="#fff" />
                      </View>
                    </TouchableOpacity>
                  ) : (
                    <View key={p.key} style={[styles.photo, styles.photoPlaceholder]}>
                      <Ionicons name="image-outline" size={20} color={colors.textDisabled} />
                      <Text style={styles.photoLabelDim}>{p.label}</Text>
                    </View>
                  );
                })}
              </View>

              {/* Overall condition hero — under Photos, tap to open the guide. */}
              {averageRating !== null ? (
                <TouchableOpacity
                  testID="admin-avg-rating-hero"
                  activeOpacity={0.9}
                  onPress={() => setConditionInfoOpen(true)}
                  style={styles.heroBox}
                >
                  <View style={{ flex: 1 }}>
                    <View style={styles.heroTopRow}>
                      <Text style={styles.heroLabel}>Overall condition</Text>
                      <View style={styles.heroInfoBtn}>
                        <Ionicons name="information-circle-outline" size={16} color={colors.textSecondary} />
                        <Text style={styles.heroInfoText}>Guide</Text>
                      </View>
                    </View>
                    <View style={styles.heroRow}>
                      <Text style={styles.heroValue}>{averageRating.toFixed(1)}</Text>
                      <Text style={styles.heroOutOf}>/ 10</Text>
                    </View>
                    <View style={styles.heroBar}>
                      <View style={[styles.heroBarFill, { width: `${(averageRating / 10) * 100}%` }]} />
                    </View>
                  </View>
                  <View style={styles.heroBreakdown}>
                    {typeof selected.mechanical_condition === "number" ? (
                      <>
                        <HeroPill label="Mech" value={selected.mechanical_condition} />
                        <HeroPill label="Cosm" value={selected.cosmetic_condition} />
                        <HeroPill label="Int" value={selected.interior_condition} />
                        <HeroPill label="Gen" value={selected.history_condition} />
                      </>
                    ) : (
                      <>
                        <HeroPill label="Ext" value={selected.exterior_condition} />
                        <HeroPill label="Int" value={selected.interior_condition} />
                        <HeroPill label="Tyres" value={selected.tyre_condition} />
                      </>
                    )}
                  </View>
                </TouchableOpacity>
              ) : null}

              {/* Dealer */}
              {/* SUBMITTED BY block moved to the very top of the detail scroll,
                  right below the dealer branding banner, so the admin can see
                  contact info + WhatsApp before scrolling. */}

              {/* Pricing — initial-offer input for un-priced submissions,
                  OR a current-price readout + "Update Price" button once
                  the vehicle has been priced. Update flow enforces a
                  mandatory rationale comment (logged to price_history).
                  MOVED to the very bottom of the detail scroll — see the
                  PRICE OFFER block near </ScrollView>. */}
    </>
  );
}
