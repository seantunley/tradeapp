import { TouchableOpacity } from "@/src/components/HapticButtons";
import { View, Text, Image } from "react-native";
import DetailRow from "@/src/components/vehicle/DetailRow";
import ConditionSection from "@/src/components/vehicle/ConditionSection";
import IdentityLicenseSection from "@/src/components/vehicle/IdentityLicenseSection";
import { computeServiceGap, formatMonthsAgo, formatKm } from "@/src/utils/format";
import type { VehicleDetailView } from "@/src/features/vehicle/useVehicleDetail";
import { serviceRows } from "@/src/redesign/vehicle/model";

/** Condition, reconditioning, service history and warranty (phone). */
export function MobileConditionAndHistory({ view }: { view: VehicleDetailView }) {
  const {
    styles,
    colors,
    sub,
    carouselPhotos,
    setCarouselIdx,
    averageRating,
    setConditionInfoOpen,
  } = view;
  return (
    <>
      {/* Cover Offers Received was previously rendered here; moved
            to directly under My Offer (above Market Values) in the
            Feb 2027 Vehicle Detail refresh. */}

        {/* Deal Tracking has been moved to the very bottom of the scroll
            content — see below, after Market Values. */}

        {/* TradeAPP Offer History is now nested INSIDE the TradeAPP Offer
            card above — see `fourbuyOfferCard`. This standalone slot
            is intentionally left blank so the layout below stays
            unchanged. */}

        {/* Download Valuation PDF was previously rendered here; moved
            to the very bottom of the scroll content (after Edit &
            Re-submit) in the Feb 2027 Vehicle Detail refresh. */}

        {/* Identity + License disk — see IdentityLicenseSection */}
        <IdentityLicenseSection sub={sub} colors={colors} styles={styles} />

        {/* Condition breakdown + Overall condition hero + Subject-to-View — see ConditionSection */}
        <ConditionSection
          sub={sub}
          averageRating={averageRating}
          onOpenRatingGuide={() => setConditionInfoOpen(true)}
          colors={colors}
          styles={styles}
        />

        {/* Reconditioning */}
        {!sub.unseen && sub.reconditioning_items && sub.reconditioning_items.length > 0 ? (
          <>
            <Text style={styles.sectionTitle}>Reconditioning Estimate</Text>
            <View style={styles.detailsList}>
              {sub.reconditioning_items.map((r, i) => {
                // Support both new multi-photo and legacy single-photo shapes.
                const photos: string[] = Array.isArray(r.photos) && r.photos.length > 0
                  ? (r.photos as string[])
                  : r.photo
                    ? [r.photo]
                    : [];
                const heading = r.category || r.label || "Reconditioning";
                return (
                  <View key={i} style={styles.reconCardRow}>
                    <View style={styles.reconHeadRow}>
                      <Text style={styles.reconLabel}>{heading}</Text>
                      <Text style={styles.reconAmount}>R {r.amount_zar.toLocaleString()}</Text>
                    </View>
                    {photos.length > 0 ? (
                      <View style={styles.reconPhotoStripDetail}>
                        {photos.map((uri, pIdx) => (
                          <TouchableOpacity
                            key={pIdx}
                            onPress={() => {
                              const idx = carouselPhotos.findIndex((c) => c.uri === uri);
                              if (idx >= 0) setCarouselIdx(idx);
                            }}
                            style={styles.reconThumbWrap}
                            testID={`recon-thumb-${i}-${pIdx}`}
                          >
                            <Image source={{ uri }} style={styles.reconThumb} />
                          </TouchableOpacity>
                        ))}
                      </View>
                    ) : null}
                  </View>
                );
              })}
              <View style={styles.reconTotalRow}>
                <Text style={styles.reconTotalLabel}>TOTAL</Text>
                <Text style={styles.reconTotalValue}>
                  R {(sub.reconditioning_total_zar ?? sub.reconditioning_items.reduce((s, x) => s + (x.amount_zar || 0), 0)).toLocaleString()}
                </Text>
              </View>
            </View>
          </>
        ) : null}

        {/* Service history — hidden when the submission is flagged as
            "unseen" (dealer didn't inspect the vehicle). */}
        {!sub.unseen && sub.service_history ? (
          <>
            <Text style={styles.sectionTitle}>Service History</Text>
            <View style={styles.detailsList}>
              <DetailRow label="History" value={sub.service_history} />
              {serviceRows(sub).map(([label, value]) => <DetailRow key={label} label={label} value={value} />)}
              <DetailRow
                label="Last Service"
                value={sub.last_service_date && sub.last_service_date !== "TBC" ? sub.last_service_date : "TBC"}
              />
              <DetailRow
                label="Service Mileage"
                value={sub.last_service_mileage ? `${sub.last_service_mileage.toLocaleString()} km` : "TBC"}
              />
              {(() => {
                // Derived "gap since last service" — helps admins pricing older/
                // deferred maintenance quickly. Time & mileage overdue trigger
                // colour-coded warnings (amber >12m or >15,000 km; red >24m or
                // >30,000 km).
                const gap = computeServiceGap(
                  sub.last_service_date,
                  sub.last_service_mileage,
                  sub.mileage,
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
                      valueColor={timeColour}
                    />
                    <DetailRow
                      label="Mileage Since Service"
                      value={gap.kmSince != null ? formatKm(gap.kmSince) : "—"}
                      valueColor={kmColour}
                      last
                    />
                  </>
                );
              })()}
            </View>
          </>
        ) : null}

        {/* Warranty, Maintenance Plan & Service Plan — dealer answer at valuation stage */}
        {!sub.unseen && (sub.factory_warranty_status || sub.maintenance_plan_status || sub.service_plan_status || sub.factory_warranty !== undefined) ? (
          <>
            <Text style={styles.sectionTitle}>Warranty, Maintenance &amp; Service Plan</Text>
            <View style={styles.detailsList}>
              {(() => {
                // Beside an empty status the older yes/no answer means nothing was answered (#1613).
                const fwStatus = sub.factory_warranty_status !== undefined ? sub.factory_warranty_status
                  : (sub.factory_warranty === true ? "active" : sub.factory_warranty === false ? "expired" : null);
                const label = (v: string | null | undefined) =>
                  v === "active" ? "Active" : v === "expired" ? "Expired" : "Not answered";
                const colour = (v: string | null | undefined) =>
                  v === "active" ? colors.success : v === "expired" ? colors.danger : colors.textSecondary;
                return (
                  <>
                    <DetailRow
                      label="Factory Warranty"
                      value={label(fwStatus)}
                      valueColor={colour(fwStatus)}
                    />
                    <DetailRow
                      label="Maintenance Plan"
                      value={label(sub.maintenance_plan_status)}
                      valueColor={colour(sub.maintenance_plan_status)}
                    />
                    <DetailRow
                      label="Service Plan"
                      value={label(sub.service_plan_status)}
                      valueColor={colour(sub.service_plan_status)}
                      last
                    />
                  </>
                );
              })()}
            </View>
          </>
        ) : null}
    </>
  );
}
