import { sastDay } from "@/src/utils/sast";
import { modelName } from "@/src/utils/carName";
import { TouchableOpacity } from "@/src/components/HapticButtons";
import { View, Text, Image } from "react-native";
import { Ionicons } from "@expo/vector-icons";
import * as Linking from "expo-linking";
import { PHOTO_ORDER } from "@/src/types/vehicle";
import DetailRow from "@/src/components/vehicle/DetailRow";
import MileageIndicator from "@/src/components/vehicle/MileageIndicator";
import { buildWhatsappUrl, buildDealerMessage } from "@/src/utils/whatsapp";
import { photoUri, resolvePhoto } from "@/src/utils/vehicle-detail";
import type { VehicleDetailView } from "@/src/features/vehicle/useVehicleDetail";

/** Banners, title, vehicle details and photos (phone). */
export function MobileHeroAndDetails({ view }: { view: VehicleDetailView }) {
  const {
    styles,
    colors,
    sub,
    isAdmin,
    carouselPhotos,
    setCarouselIdx,
  } = view;
  return (
    <>
      {/* Dealer branding banner — WhatsApp Business-style header with
            cover photo + circular profile pic + submitter name + the
            dealership they belong to. Shown in EVERY viewer mode
            (owner, admin AND pricing agent) so the network can see who
            they're pricing the vehicle for. */}
        {sub.submitter_cover_photo || sub.submitter_profile_pic || sub.submitted_by_name ? (
          <View style={styles.dealerBanner} testID="dealer-banner">
            <View style={styles.dealerBannerCoverClip}>
              {sub.submitter_cover_photo ? (
                <Image
                  source={{ uri: photoUri(sub.submitter_cover_photo) }}
                  style={styles.dealerBannerCover}
                  resizeMode="cover"
                />
              ) : (
                <View style={styles.dealerBannerCoverEmpty}>
                  <Ionicons name="business-outline" size={22} color={colors.textDisabled} />
                </View>
              )}
            </View>
            <View style={styles.dealerBannerAvatarWrap}>
              {sub.submitter_profile_pic ? (
                <Image
                  source={{ uri: photoUri(sub.submitter_profile_pic) }}
                  style={styles.dealerBannerAvatar}
                />
              ) : (
                <View style={styles.dealerBannerAvatarFallback}>
                  <Ionicons name="person" size={22} color={colors.primary} />
                </View>
              )}
            </View>
            <View style={styles.dealerBannerBody}>
              {sub.submitted_by_name ? (
                <Text style={styles.dealerBannerName} numberOfLines={1}>
                  {sub.submitted_by_name}
                  {sub.submitted_by_job_title ? (
                    <Text style={styles.dealerBannerJob}> · {sub.submitted_by_job_title}</Text>
                  ) : null}
                </Text>
              ) : null}
              {sub.company_name ? (
                <Text style={styles.dealerBannerCompany} numberOfLines={1}>
                  <Ionicons name="briefcase-outline" size={12} color={colors.textSecondary} />
                  {" "}{sub.company_name}
                </Text>
              ) : null}
            </View>
          </View>
        ) : null}

        {/* Unseen banner — loud red warning shown to both dealers and admins
            immediately at the top of the vehicle detail so the "Cover Price"
            below is never mistaken for an inspection-backed number. */}
        {sub.unseen ? (
          <View style={styles.unseenBanner} testID="unseen-banner">
            <Ionicons name="eye-off-outline" size={16} color={colors.textSecondary} />
            <View style={{ flex: 1 }}>
              <Text style={styles.unseenBannerTitle}>Subject to View — Less to Spend</Text>
              <Text style={styles.unseenBannerHint}>
                Desktop valuation. TradeAPP has NOT physically inspected the vehicle. Final cover will adjust at inspection.
              </Text>
            </View>
          </View>
        ) : null}

        {/* Reference badge */}
        {sub.reference ? (
          <View style={styles.refBadge}>
            <Text style={styles.refBadgeLabel}>REFERENCE</Text>
            <Text style={styles.refBadgeValue}>{sub.reference}</Text>
          </View>
        ) : null}

        {/* Submitted-by chip — shows which team member captured this
            valuation. All users of a dealership can see this. */}
        {sub.submitted_by_name ? (
          <View style={styles.submittedByChip} testID="submitted-by-chip">
            <Ionicons name="person-circle-outline" size={16} color={colors.textSecondary} />
            <Text style={styles.submittedByText}>
              Submitted by <Text style={styles.submittedByBold}>{sub.submitted_by_name}</Text>
              {sub.submitted_by_job_title ? ` · ${sub.submitted_by_job_title}` : ""}
              {sub.submitted_at ? ` · ${sastDay(sub.submitted_at)}` : ""}
            </Text>
          </View>
        ) : null}

        {/* Submitted By — admin view of the dealer contact card with
            direct WhatsApp button. Kept at the TOP of the page so admins
            can reach out immediately when reviewing a submission. */}
        {isAdmin && sub.dealer_name ? (
          <>
            <Text style={styles.sectionTitle}>Submitted By</Text>
            <View style={styles.dealerBox}>
              <Text style={styles.dealerName}>{sub.dealer_name}</Text>
              <Text style={styles.dealerCompany}>{sub.company_name}</Text>
              <Text style={styles.dealerEmail}>{sub.dealer_email}</Text>
              {sub.dealer_phone ? (
                <Text style={styles.dealerEmail}>{sub.dealer_phone}</Text>
              ) : null}
              {sub.dealer_phone ? (
                <TouchableOpacity
                  testID="whatsapp-dealer-button"
                  style={styles.whatsappBtn}
                  onPress={() => {
                    const url = buildWhatsappUrl(
                      sub.dealer_phone!,
                      buildDealerMessage({
                        dealerFirstName: sub.dealer_first_name,
                        reference: sub.reference,
                        year: sub.year,
                        make: sub.make_name,
                        model: sub.model_name,
                        derivative: sub.derivative_name,
                        price: sub.price,
                        priceNotes: sub.price_notes,
                      })
                    );
                    Linking.openURL(url);
                  }}
                >
                  <Ionicons name="logo-whatsapp" size={18} color="#25D366" />
                  <Text style={styles.whatsappBtnText}>Contact on WhatsApp</Text>
                </TouchableOpacity>
              ) : null}
            </View>
          </>
        ) : null}

        {/* Hero title — MAKE + DERIVATIVE. The derivative already
            embeds the model name so the model line would be redundant.
            Rendered as a bold hero block with a coloured left accent so
            it stands out as THE identity of the submission. */}
        <View style={styles.titleBox} testID="vehicle-hero-title">
          <View style={styles.titleAccent} />
          <View style={{ flex: 1, minWidth: 0 }}>
            <Text style={styles.brand} testID="vehicle-hero-make">{sub.make_name}</Text>
            {sub.derivative_name ? (
              <Text style={styles.derivative} numberOfLines={2} testID="vehicle-hero-derivative">
                {sub.derivative_name}
              </Text>
            ) : null}
            {sub.year ? (
              <Text style={styles.titleYear}>
                {sub.year}
                {typeof sub.mileage === "number" ? (
                  <Text style={styles.titleYearSep}>  ·  </Text>
                ) : null}
                {typeof sub.mileage === "number"
                  ? `${sub.mileage.toLocaleString("en-ZA")} km`
                  : ""}
              </Text>
            ) : null}
            {(() => {
              // Native hero M&M chip. Same priority as the web-desktop
              // chip (stored → TU fallback, "FREETEXT" sentinel ignored).
              // Chip is omitted entirely when no code resolves.
              const stored = sub.mm_code;
              let code: string | null = null;
              if (stored && String(stored).toUpperCase() !== "FREETEXT") {
                const t = String(stored).trim();
                if (t) code = t;
              }
              if (!code) {
                const tu = sub.tu_values_mm_code;
                if (tu) {
                  const t = String(tu).trim();
                  if (t) code = t;
                }
              }
              if (!code) return null;
              return (
                <View style={styles.heroMmChip} testID="vehicle-hero-mm-chip">
                  <Ionicons name="pricetag-outline" size={14} color={colors.text} />
                  <Text style={styles.heroMmChipText}>MM {code}</Text>
                </View>
              );
            })()}
          </View>
        </View>

        {/* Vehicle Details — vertical spec list, easy to scan top-to-bottom */}
        <Text style={styles.sectionTitle}>Vehicle Details</Text>
        {sub.registered_after_discontinued && sub.variant_manufacture_range ? (
          <View style={styles.discontinuedBanner} testID="discontinued-banner">
            <Ionicons name="alert-circle" size={16} color={colors.warning} />
            <Text style={styles.discontinuedBannerText}>
              Registered {sub.year_registered ?? sub.year} · this variant was discontinued after {sub.variant_manufacture_range.max}. Market values use year model {sub.year_of_production ?? sub.variant_manufacture_range.max}.
            </Text>
          </View>
        ) : null}
        <View style={styles.detailsList}>
          <DetailRow label="Year Registered" value={String(sub.year_registered ?? sub.year)} />
          <DetailRow label="Make" value={sub.make_name} />
          <DetailRow label="Model" value={modelName(sub.model_name, sub.derivative_name, sub.make_name)} />
          <DetailRow label="Derivative" value={sub.derivative_name} />
          <DetailRow
            label="Mileage"
            value={
              typeof sub.mileage === "number" && Number.isFinite(sub.mileage)
                ? `${sub.mileage.toLocaleString()} km`
                : "—"
            }
          />
          <DetailRow label="Transmission" value={sub.transmission ?? "—"} />
          <DetailRow label="Fuel Type" value={sub.fuel_type ?? "—"} />
          <DetailRow label="Colour" value={sub.colour} />
          {sub.variant_manufacture_range && sub.variant_manufacture_range.min && sub.variant_manufacture_range.max ? (
            <DetailRow
              label="Model Year Run"
              value={
                sub.variant_manufacture_range.min === sub.variant_manufacture_range.max
                  ? String(sub.variant_manufacture_range.min)
                  : `${sub.variant_manufacture_range.min} – ${sub.variant_manufacture_range.max}`
              }
            />
          ) : null}
          <DetailRow
            label="Year of Production"
            value={String(sub.year_of_production ?? sub.year)}
            last
          />
        </View>

        {/* Mileage indicator — km-per-year band (very low → very high) computed
            from the model year (Jan 1) to the submission date. */}
        {sub.year && sub.mileage != null ? (
          <MileageIndicator
            year={sub.year}
            mileageKm={sub.mileage}
            submittedAt={sub.created_at}
            colors={colors}
          />
        ) : null}

        {/* Photos */}
        <Text style={styles.sectionTitle}>Photos</Text>
        <View style={styles.photoGrid}>
          {PHOTO_ORDER.map((p, i) => {
            const uri = resolvePhoto(sub.photos || {}, p.key, p.fallback);
            return (
              <TouchableOpacity
                key={p.key}
                testID={`detail-photo-${p.key}`}
                style={styles.photoSlot}
                onPress={() => {
                  if (!uri) return;
                  // Find the actual index in the filtered carouselPhotos list.
                  const idx = carouselPhotos.findIndex((c) => c.uri === uri);
                  if (idx >= 0) setCarouselIdx(idx);
                }}
                activeOpacity={uri ? 0.7 : 1}
              >
                {uri ? (
                  <>
                    <Image source={{ uri }} style={styles.photoImg} />
                    <View style={styles.photoOverlay}>
                      <Text style={styles.photoLabel}>{p.label.toUpperCase()}</Text>
                      <Ionicons name="expand-outline" size={14} color="#fff" />
                    </View>
                  </>
                ) : (
                  <>
                    <Ionicons name="image-outline" size={20} color={colors.textDisabled} />
                    <Text style={styles.photoLabelDim}>{p.label.toUpperCase()}</Text>
                  </>
                )}
              </TouchableOpacity>
            );
          })}
        </View>

        {/* Status banner — hidden in cover-mode so pricing agents aren't
            anchored by any TradeAPP offer/price state. */}
    </>
  );
}
