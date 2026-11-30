import { TouchableOpacity } from "@/src/components/HapticButtons";
import { View, Text, ActivityIndicator, Image, Platform, Alert } from "react-native";
import { KeyboardAwareScrollView } from "react-native-keyboard-controller";
import { SafeAreaView } from "react-native-safe-area-context";
import { Ionicons } from "@expo/vector-icons";
import * as Linking from "expo-linking";
import { spacing } from "@/src/theme";
import type { DealInfo } from "@/src/types/vehicle";
import { PHOTO_ORDER } from "@/src/types/vehicle";
import { CoverOfferTermsButton } from "@/src/components/CoverOfferTerms";
import DetailRow from "@/src/components/vehicle/DetailRow";
import EditResubmitCard from "@/src/components/vehicle/EditResubmitCard";
import MarketAnalysisCard from "@/src/components/vehicle/MarketAnalysisCard";
import TuValuesCard from "@/src/components/vehicle/TuValuesCard";
import VinLinkedReportsCard from "@/src/components/vehicle/VinLinkedReportsCard";
import { DealOutcomeCard } from "@/src/components/vehicle/DealOutcomeCard";
import ConditionSection from "@/src/components/vehicle/ConditionSection";
import IdentityLicenseSection from "@/src/components/vehicle/IdentityLicenseSection";
import TyreEstimateCard from "@/src/components/vehicle/TyreEstimateCard";
import VehicleInsightsCard from "@/src/components/vehicle/VehicleInsightsCard";
import AdBlurbCard from "@/src/components/vehicle/AdBlurbCard";
import CoverOffersReceivedCard from "@/src/components/vehicle/CoverOffersReceivedCard";
import DealerOfferCard from "@/src/components/vehicle/DealerOfferCard";
import CoverPlacementBar from "@/src/components/vehicle/CoverPlacementBar";
import MileageIndicator from "@/src/components/vehicle/MileageIndicator";
import AssignSuppliersModal from "@/src/components/vehicle/modals/AssignSuppliersModal";
import { ConfirmReportModal, ViewReportModal } from "@/src/components/vehicle/modals/ReportModals";
import { PriceModal, DeclineModal } from "@/src/components/vehicle/modals/PriceDeclineModals";
import { apiFetch } from "@/src/api";
import { buildWhatsappUrl, buildDealerMessage } from "@/src/utils/whatsapp";
import PhotoCarousel from "@/src/components/PhotoCarousel";
import ConditionRatingInfoModal from "@/src/components/ConditionRatingInfoModal";
import BrandLogo from "@/src/components/BrandLogo";
import CheckLiveListingsCard from "@/src/components/vehicle/CheckLiveListingsCard";
import LiveListingsModal from "@/src/components/vehicle/modals/LiveListingsModal";
import { formatZAR, computeServiceGap, formatMonthsAgo, formatKm } from "@/src/utils/format";
import { resolvePhoto, confirmAsync } from "@/src/utils/vehicle-detail";
import type { VehicleDetailView } from "@/src/features/vehicle/useVehicleDetail";

/** Phone and narrow layout. */
export function VehicleDetailMobile({ view }: { view: VehicleDetailView }) {
  const {
    styles,
    isCoverMode,
    router,
    from,
    colors,
    sub,
    isAdmin,
    handleDelete,
    deleting,
    scrollRef,
    _isWideWeb,
    carouselPhotos,
    setCarouselIdx,
    setPriceHistoryOpen,
    priceHistoryOpen,
    id,
    averageRating,
    setConditionInfoOpen,
    isOpen,
    toggleSection,
    analysing,
    handleMarketAnalysis,
    isOwningDealer,
    estimatingTyres,
    handleTyreEstimate,
    tyreCollapsed,
    setTyreCollapsed,
    loading,
    loadingInsights,
    handleFetchInsights,
    insightsCollapsed,
    setInsightsCollapsed,
    setLiveListingsBrand,
    setLiveListingsOpen,
    user,
    dealOfferInput,
    setDealOfferInput,
    dealSaving,
    patchDeal,
    parseMoneyInput,
    formatMoneyString,
    fmtZar,
    dealerOfferHistoryOpen,
    setDealerOfferHistoryOpen,
    coverOffers,
    coverOffersOpen,
    setCoverOffersOpen,
    refreshMarketValues,
    marketValues,
    marketValuesLoading,
    isBimmerSupported,
    isMbSupported,
    isOutvinSupported,
    outvinReportLabel,
    isLandroverSupported,
    isPorscheSupported,
    isFerrariSupported,
    REPORT_CATALOG,
    orderedReportTypes,
    orderingReportType,
    cartrust,
    cartrustLoading,
    setViewingReport,
    canOrderReports,
    showNoManagerAlert,
    setConfirmReport,
    openCartrust,
    setPriceInput,
    setNotesInput,
    setChangeCommentInput,
    setPriceModal,
    setDeclineModal,
    declining,
    effectiveDealDone,
    setDealOutcomeOptimistic,
    downloadingRecon,
    handleDownloadReconditioningPdf,
    setAssignSuppliersOpen,
    loadingAdBlurb,
    handleFetchAdBlurb,
    adBlurbCollapsed,
    setAdBlurbCollapsed,
    handleEditResubmit,
    downloadingPdf,
    handleDownloadPdf,
    liveListingsOpen,
    liveListingsBrand,
    coverMeta,
    _winWidth,
    coverPriceInput,
    setCoverPriceInput,
    placingCover,
    decliningCover,
    setDecliningCover,
    setPlacingCover,
    loadCoverMeta,
    kbHeight,
    carouselIdx,
    conditionInfoOpen,
    priceModal,
    priceInput,
    notesInput,
    changeCommentInput,
    submittingPrice,
    handleOfferPrice,
    declineModal,
    declineNote,
    setDeclineNote,
    handleDeclineOffer,
    confirmReport,
    submitReportOrder,
    viewingReport,
    handleOpenReportPdf,
    assignSuppliersOpen,
    setSub,
  } = view;
  return (
    <SafeAreaView style={styles.safe} edges={["top"]}>
      <View style={styles.header}>
        <TouchableOpacity
          testID="detail-back-button"
          onPress={() => {
            // In cover-mode always route back to the Give Cover listing
            // (Cover given tab) — expo-router's `router.back()` on web
            // sometimes falls back to `/` when history is limited, which
            // felt like the app was "kicking" the pricing agent home.
            if (isCoverMode) {
              router.replace({ pathname: "/(app)/cover", params: { tab: "given" } });
              return;
            }
            // Aug 2026: callers now pass `?from=/(app)/submissions`
            // (or /history, /deal-outcomes) so the back button lands
            // on the exact list the user came from. This dodges the
            // tab-router quirk where `router.back()` on web-inside-a-
            // tab sometimes falls through to home.
            const fromParam = typeof from === "string" ? from : undefined;
            if (fromParam) {
              router.replace(fromParam as never);
              return;
            }
            // Legacy fallback for any old links / deep-links without
            // the `from` param — walk history if we have it, else
            // route to the dealer's submissions inbox.
            // @ts-ignore  — canGoBack is present at runtime on expo-router v3+
            const canGo = typeof router.canGoBack === "function" ? router.canGoBack() : true;
            if (canGo) {
              router.back();
            } else {
              router.replace("/(app)/submissions" as never);
            }
          }}
          style={styles.backBtn}
         accessibilityRole="button" accessibilityLabel="Back">
          <Ionicons name="chevron-back" size={24} color={colors.text} />
        </TouchableOpacity>
        <Text style={styles.headerTitle} numberOfLines={1}>
          {sub.reference ?? `${sub.year} ${sub.make_name}`}
        </Text>
        {isAdmin ? (
          <TouchableOpacity testID="delete-vehicle-button" onPress={handleDelete} disabled={deleting} style={styles.deleteBtn}>
            {deleting ? (
              <ActivityIndicator color={colors.danger} size="small" />
            ) : (
              <Ionicons name="trash-outline" size={22} color={colors.danger} />
            )}
          </TouchableOpacity>
        ) : (
          <BrandLogo size="xs" linkToHome />
        )}
      </View>

      <KeyboardAwareScrollView
        ref={scrollRef as any}
        contentContainerStyle={[
          styles.scroll,
          _isWideWeb && { maxWidth: 1600 },
          isCoverMode && { paddingBottom: 220 },
        ]}
        keyboardShouldPersistTaps="handled"
        // Keep the focused TextInput 24px above the keyboard so the
        // "My Offer" amount is visible while the dealer is typing.
        bottomOffset={24}
      >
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
                  source={{ uri: sub.submitter_cover_photo }}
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
                  source={{ uri: sub.submitter_profile_pic }}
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
              {sub.submitted_at ? ` · ${(sub.submitted_at || "").slice(0, 10)}` : ""}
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
              const stored = (sub as any).mm_code;
              let code: string | null = null;
              if (stored && String(stored).toUpperCase() !== "FREETEXT") {
                const t = String(stored).trim();
                if (t) code = t;
              }
              if (!code) {
                const tu = (sub as any).tu_values_mm_code;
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
              Registered {sub.year_registered ?? sub.year} · this variant was discontinued after {sub.variant_manufacture_range.max}. Kredo valuation reference uses year model {sub.year_of_production ?? sub.variant_manufacture_range.max}.
            </Text>
          </View>
        ) : null}
        <View style={styles.detailsList}>
          <DetailRow label="Year Registered" value={String(sub.year_registered ?? sub.year)} />
          <DetailRow label="Make" value={sub.make_name} />
          <DetailRow label="Model" value={sub.model_name} />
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
        {isCoverMode ? null : sub.status === "priced" ? (
          <View style={styles.fourbuyOfferCard} testID="fourbuy-offer-card">
            <View style={styles.priceBanner} testID="price-banner">
              <View style={{ flex: 1, minWidth: 0 }}>
                <Text style={styles.priceLabel}>TRADEAPP OFFER</Text>
                <Text style={styles.priceValue}>{formatZAR(sub.price)}</Text>
                {sub.price_notes ? <Text style={styles.priceNotes}>{sub.price_notes}</Text> : null}
                {/* Terms & Conditions of Offer — attached exclusively to
                    the TradeAPP Offer (admin → dealer purchase offer).
                    Dealer-to-dealer covers are governed by each dealer's
                    own terms and deliberately don't carry this button. */}
                <View style={{ marginTop: 8, alignItems: "flex-start" }}>
                  <CoverOfferTermsButton label="Terms & Conditions of Offer" compact />
                </View>
              </View>
              <Ionicons name="checkmark-circle" size={40} color={colors.text} />
            </View>

            {/* Nested TradeAPP Offer History — sits inside the same card
                as the TRADEAPP OFFER banner so the audit trail is
                visually tied to the current offer. Collapsible, closed
                by default. */}
            {sub.price_history && sub.price_history.length > 0 ? (
              <View style={styles.nestedHistory} testID="price-history">
                <TouchableOpacity
                  testID="price-history-toggle"
                  style={styles.nestedHistoryToggle}
                  onPress={() => setPriceHistoryOpen((v) => !v)}
                  accessibilityRole="button"
                  accessibilityLabel={
                    priceHistoryOpen ? "Collapse offer history" : "Expand offer history"
                  }
                >
                  <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
                    <Ionicons name="time-outline" size={14} color={colors.textSecondary} />
                    <Text style={styles.nestedHistoryTitle}>
                      TradeAPP Offer History ({sub.price_history.length})
                    </Text>
                  </View>
                  <Ionicons
                    name={priceHistoryOpen ? "chevron-up" : "chevron-down"}
                    size={16}
                    color={colors.textSecondary}
                  />
                </TouchableOpacity>
                {priceHistoryOpen ? (
                  <View style={styles.nestedHistoryBody}>
                    {sub.price_history
                      .slice()
                      .sort((a, b) => (a.at < b.at ? 1 : -1))
                      .map((h, idx) => (
                        <View
                          key={h.id}
                          style={[
                            styles.priceHistoryRow,
                            idx === sub.price_history!.length - 1 && { borderBottomWidth: 0 },
                          ]}
                        >
                          <View style={styles.priceHistoryDot} />
                          <View style={{ flex: 1 }}>
                            <View style={styles.priceHistoryHeader}>
                              <Text style={styles.priceHistoryAction}>
                                {h.action === "update" ? "PRICE UPDATED" : "INITIAL OFFER"}
                              </Text>
                              <Text style={styles.priceHistoryDate}>
                                {new Date(h.at).toLocaleString()}
                              </Text>
                            </View>
                            <View style={styles.priceHistoryPriceRow}>
                              {h.previous_price != null ? (
                                <>
                                  <Text style={styles.priceHistoryOld}>
                                    {formatZAR(h.previous_price)}
                                  </Text>
                                  <Ionicons name="arrow-forward" size={14} color={colors.textSecondary} />
                                </>
                              ) : null}
                              <Text style={styles.priceHistoryNew}>{formatZAR(h.new_price)}</Text>
                              {h.previous_price != null ? (
                                <Text
                                  style={[
                                    styles.priceHistoryDelta,
                                    {
                                      color:
                                        h.new_price > (h.previous_price || 0)
                                          ? colors.success
                                          : h.new_price < (h.previous_price || 0)
                                          ? colors.danger
                                          : colors.textSecondary,
                                    },
                                  ]}
                                >
                                  {h.new_price > (h.previous_price || 0) ? "+" : ""}
                                  {formatZAR(h.new_price - (h.previous_price || 0))}
                                </Text>
                              ) : null}
                            </View>
                            <Text style={styles.priceHistoryComment}>{h.comment}</Text>
                            <Text style={styles.priceHistoryAdmin}>by {h.admin_name}</Text>
                          </View>
                        </View>
                      ))}
                  </View>
                ) : null}
              </View>
            ) : null}
          </View>
        ) : sub.status === "declined" ? (
          <View style={styles.declinedBanner} testID="declined-banner">
            <View style={styles.declinedIconWrap}>
              <Ionicons name="close-circle-outline" size={40} color={colors.text} />
            </View>
            <View style={{ flex: 1 }}>
              <Text style={styles.declinedLabel}>NO OFFER MADE</Text>
              <Text style={styles.declinedBody}>
                We unfortunately are not able to make an offer on this vehicle.
              </Text>
              {sub.declined_at ? (
                <Text style={styles.declinedMeta}>
                  {new Date(sub.declined_at).toLocaleString()}
                </Text>
              ) : null}
            </View>
          </View>
        ) : null}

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
                const fwStatus = sub.factory_warranty_status
                  || (sub.factory_warranty === true ? "active" : sub.factory_warranty === false ? "expired" : null);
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

        {/* AI Market Analysis — collapsed by default. See MarketAnalysisCard. */}
        <MarketAnalysisCard
          analysis={sub.market_analysis}
          open={isOpen("ai")}
          onToggle={() => toggleSection("ai")}
          analysing={analysing}
          onAnalyse={handleMarketAnalysis}
          colors={colors}
          styles={styles}
        />

        {/* Compare Live Listings — Feb 2027 Change 13 superseded the
            inline collapsible section with the compact
            CheckLiveListingsCard tile row below, in the ordered block
            right above My Offer. The two inline brand cards
            (ComparableListingsCard + WeBuyCarsListingsCard) now live
            inside LiveListingsModal and are triggered from that card. */}

        {/* Tyre Replacement Estimate + Vehicle Insights.
            Aug 2026: opened to owning dealers too (previously admin-only).
            Cover-mode dealers see them; other dealers viewing a
            broadcast (pricing-agent workspace) don't. */}
        {(isAdmin || isOwningDealer) && !isCoverMode ? (
          <>
            <TyreEstimateCard
              tyreEstimate={sub.tyre_estimate}
              estimating={estimatingTyres}
              onEstimate={handleTyreEstimate}
              colors={colors}
              styles={styles}
              collapsed={tyreCollapsed}
              onToggleCollapsed={() => setTyreCollapsed(v => !v)}
            />
            <VehicleInsightsCard
              insights={(sub as any).vehicle_insights}
              loading={loadingInsights}
              onFetch={handleFetchInsights}
              colors={colors}
              styles={styles}
              collapsed={insightsCollapsed}
              onToggleCollapsed={() => setInsightsCollapsed(v => !v)}
            />
          </>
        ) : null}

        {/* ============================================================
            Feb 2027 reorder: the following five sections are rendered
            as a single ordered block so dealers hit "My Offer" first
            (the primary action) and never have to scroll past
            analysis cards to record their price. Order is spec'd:
              1) My Offer         — enlarged, high-contrast card
              2) Market Values    — Kredo trade / retail / new-list
              3) VIN-Linked Rep.  — on-demand vendor reports
              4) Advertising Blurb — gated behind Deal Done
              5) Deal Outcome     — two-button toggle (Deal Done / No Deal)
            `effectiveDealDone` combines the server-persisted
            `sub.deal.done` with the optimistic override set by the
            Deal toggle so the Advertising Blurb lock reacts in the
            same frame as the toggle tap. =========================== */}
        {(() => { return null; })()}

        {/* ---------- 0. Check Live Listings (Feb 2027 Change 13) ----------
            Compact tile row with two brand buttons (AutoTrader +
            WeBuyCars) that open the LiveListingsModal. Replaces the
            old inline "Compare Live Listings" collapsible section
            which was retired alongside this change. */}
        <CheckLiveListingsCard
          onOpen={(b) => {
            setLiveListingsBrand(b);
            setLiveListingsOpen(true);
          }}
          colors={colors}
        />

        {/* ---------- 1. My Offer ---------- */}
        {!isCoverMode && (isAdmin || isOwningDealer) ? (
          (() => {
            const deal = (sub as any).deal as DealInfo | null | undefined;
            const canEditOffer =
              !isAdmin && isOwningDealer && !!((user as any)?.is_manager ?? (user as any)?.is_pricing_agent);
            return (
              <DealerOfferCard
                deal={deal}
                isAdmin={isAdmin}
                canEditOffer={canEditOffer}
                dealOfferInput={dealOfferInput}
                onOfferInputChange={setDealOfferInput}
                dealSaving={dealSaving}
                onSaveOffer={(parsed) => patchDeal({ dealer_offer_zar: parsed })}
                parseMoneyInput={parseMoneyInput}
                formatMoneyString={formatMoneyString}
                fmtZar={fmtZar}
                dealerOfferHistoryOpen={dealerOfferHistoryOpen}
                onToggleHistory={() => setDealerOfferHistoryOpen((v) => !v)}
                colors={colors}
                styles={styles}
              />
            );
          })()
        ) : null}

        {/* ---------- 1b. Trade Covers (new Feb 2027) ----------
            Read-only list of binding cover offers placed on this
            submission by other dealers. Rendered directly under My
            Offer so the dealer sees competing numbers right next to
            their own. Only shown when at least one cover exists —
            the component itself returns null when the list is empty
            or when the viewer is in cover-placement mode. */}
        <CoverOffersReceivedCard
          sub={sub}
          coverOffers={coverOffers}
          isCoverMode={isCoverMode}
          open={coverOffersOpen}
          onToggle={() => setCoverOffersOpen((v) => !v)}
          colors={colors}
          styles={styles}
        />

        {/* ---------- 2. Market Values ----------
            Kredo Vehicle Values — TU 4-row unified card (Feb 2026).
            Native path reads from `sub.market_values` (via the lock-
            after-first-ok endpoint `/api/submissions/{id}/market-values/
            refresh`) and hands it to the shared TuValuesCard component.
            The component applies the unified lock rule
            (`state === "ok" && vin && plate`) and renders the Refresh /
            lock-pill / status-note slots. Backend endpoint untouched. */}
        <TuValuesCard
          testIdPrefix="market-values"
          vin={(sub as any)?.vin}
          licenseNumber={(sub as any)?.license_number}
          onRefresh={refreshMarketValues}
          state={
            marketValues?.status === "ok"
              ? "ok"
              : marketValues?.status === "error"
              ? "error"
              : marketValuesLoading
              ? "loading"
              : marketValues
              ? "loading"
              : "idle"
          }
          error={marketValues?.error}
          snapshot={{
            mmCode: marketValues?.mm_code ?? null,
            newListPriceZar:
              typeof marketValues?.new_list_price_zar === "number"
                ? marketValues.new_list_price_zar
                : null,
            tradeZar:
              typeof marketValues?.trade_price_zar === "number"
                ? marketValues.trade_price_zar
                : null,
            retailZar:
              typeof marketValues?.retail_price_zar === "number"
                ? marketValues.retail_price_zar
                : null,
            fetchedAt: marketValues?.fetched_at ?? null,
          }}
        />

        {/* ---------- 3. VIN-Linked Reports ---------- */}
        <VinLinkedReportsCard
          sub={sub}
          isAdmin={isAdmin}
          isCoverMode={isCoverMode}
          isBimmerSupported={isBimmerSupported}
          isMbSupported={isMbSupported}
          isOutvinSupported={isOutvinSupported}
          outvinReportLabel={outvinReportLabel}
          isLandroverSupported={isLandroverSupported}
          isPorscheSupported={isPorscheSupported}
          isFerrariSupported={isFerrariSupported}
          reportCatalog={REPORT_CATALOG}
          orderedReportTypes={orderedReportTypes}
          orderingReportType={orderingReportType}
          cartrust={cartrust}
          cartrustLoading={cartrustLoading}
          open={isOpen("reports")}
          onToggle={() => toggleSection("reports")}
          onViewReport={(order) => setViewingReport(order)}
          onConfirmOrder={(choice) => {
            if (!canOrderReports) {
              showNoManagerAlert();
              return;
            }
            setConfirmReport(choice as any);
          }}
          onOpenCartrust={() => {
            if (!canOrderReports) {
              showNoManagerAlert();
              return;
            }
            openCartrust();
          }}
          canOrderReports={canOrderReports}
          onScanLicenseDisk={() => router.push({
            pathname: "/(app)/scan",
            params: { returnPath: "attachDisk", submissionId: sub.id },
          } as any)}
          colors={colors}
          styles={styles}
        />

        {/* ---------- 4. Advertising Blurb — moved below Deal Outcome
            in the Feb 2027 refresh. See the new slot after
            DealOutcomeCard; the card now renders ONLY when
            effectiveDealDone === true (no locked state). ---------- */}

        {/* VIN-Linked Reports was previously rendered here; moved below
            Market Values as part of the Feb 2027 reorder. */}

        {/* CarTrust PDF ordering is now rendered inline in the "Order a
            VIN-Linked Report" section above — the standalone card was
            removed at the user's request. */}

        {/* Kredo VIN accident / claim history is also now rendered
            inline in the unified "Order a VIN-Linked Report" section
            above so ordering, cost display (R100), pending/delivered
            pill and the View modal are visually consistent with every
            other VIN-linked report. The standalone panel that lived
            here previously has been retired. */}

        {/* Dealer info for admin */}
        {isAdmin && sub.dealer_name ? (
          // Submitted By is rendered near the top of the page (right after
          // the reference badge). Keeping this placeholder here so the
          // component tree remains stable during future edits.
          null
        ) : null}

        {/* Admin pricing actions — moved from the floating footer down to
            the bottom of the scroll content per user request, so admins
            scroll through the full submission before making an offer. */}

        {/* Market Values was previously rendered here; moved above as
            part of the Feb 2027 reorder (My Offer → Market Values →
            VIN-Linked Report → Advertising Blurb → Deal). */}

        {/* NOTE: BMW factory options used to have its own admin-only card
            here. It has been moved into "Order a VIN-Linked Report" below
            so any dealer with a BMW-group vehicle can purchase the R10
            factory-options lookup like any other VIN report. The result
            still gets cached on `submission.bimmer_spec` so the valuation
            PDF continues to include it. */}

        {isAdmin ? (
          <>
            <Text style={styles.sectionTitle}>Admin Pricing</Text>
            <View style={styles.adminActionBox} testID="admin-pricing-inline">
              {sub.status === "priced" && sub.price != null ? (
                <View style={styles.adminCurrentPrice}>
                  <Text style={styles.adminCurrentPriceLabel}>CURRENT OFFER</Text>
                  <Text style={styles.adminCurrentPriceValue}>{formatZAR(sub.price)}</Text>
                </View>
              ) : null}
              <TouchableOpacity
                testID="offer-price-button"
                style={styles.priceBtn}
                onPress={() => {
                  setPriceInput(sub.price ? formatMoneyString(String(sub.price)) : "");
                  setNotesInput(sub.price_notes || "");
                  setChangeCommentInput("");
                  setPriceModal(true);
                }}
              >
                <Ionicons name="pricetag" size={18} color={colors.onPrimary} />
                <Text style={styles.priceBtnText}>
                  {sub.status === "priced" ? "Update Price" : "Offer Price"}
                </Text>
              </TouchableOpacity>
              {sub.status !== "priced" ? (
                <TouchableOpacity
                  testID="decline-offer-button"
                  style={styles.declineBtn}
                  onPress={() => setDeclineModal(true)}
                  disabled={declining}
                >
                  {declining ? (
                    <ActivityIndicator color={colors.text} />
                  ) : (
                    <>
                      <Ionicons name="close-circle-outline" size={18} color={colors.text} />
                      <Text style={styles.declineBtnText}>
                        {sub.status === "declined" ? "Declined" : "Cannot Offer"}
                      </Text>
                    </>
                  )}
                </TouchableOpacity>
              ) : null}
            </View>
          </>
        ) : null}

        {/* ==================== DEALER OFFER CARD ====================
            Moved to the top of the ordered block (Feb 2027 reorder) —
            see the `My Offer → Market Values → VIN-Linked Report →
            Advertising Blurb → Deal` block above. */}

        {/* ==================== DEAL OUTCOME ====================
            Dealer picks Deal Done / No Deal (mutually exclusive, both
            toggleable — tap the active one again to clear back to
            pending). Deal Done unlocks the Reconditioning Sheet PDF,
            the Assign Suppliers pill (managerial), and the
            Advertising Blurb card above. Hidden in cover-mode. The
            previous "Transfer to Stock" affordance was retired with
            the Stock module in Feb 2027 — the backend `/api/stock/*`
            routes are untouched but no longer called from the app. */}
        {!isCoverMode && (isAdmin || isOwningDealer) ? (
          (() => {
            const canEdit = isAdmin || (isOwningDealer && !!((user as any)?.is_manager ?? (user as any)?.is_pricing_agent));
            return (
              <DealOutcomeCard
                dealDone={effectiveDealDone}
                updating={dealSaving}
                onSetDealOutcome={(val) => setDealOutcomeOptimistic(val)}
                canEdit={canEdit}
                downloadingRecon={downloadingRecon}
                onDownloadReconPdf={handleDownloadReconditioningPdf}
                supplierAssignmentSummary={{
                  total: (sub as any)?.reconditioning_items?.length || 0,
                  assigned: ((sub as any)?.reconditioning_items || []).filter(
                    (r: any) => r?.supplier?.id,
                  ).length,
                }}
                onAssignSuppliers={canEdit ? () => setAssignSuppliersOpen(true) : undefined}
                colors={colors}
              />
            );
          })()
        ) : null}

        {/* ==================== ADVERTISING BLURB ====================
            Rendered ONLY when Deal Done is confirmed (Feb 2027 Change
            11 supersedes the earlier locked-state behavior — the card
            now hides entirely instead of dimming). Reacts live via
            `effectiveDealDone` so toggling Deal Done on/off snaps the
            card in and out in the same render cycle. Any server-side
            blurb previously generated is preserved; this only toggles
            visibility client-side. */}
        {effectiveDealDone === true && (isAdmin || isOwningDealer) && !isCoverMode ? (
          <AdBlurbCard
            blurb={(sub as any).ad_blurb}
            loading={loadingAdBlurb}
            onFetch={handleFetchAdBlurb}
            colors={colors}
            styles={styles}
            collapsed={adBlurbCollapsed}
            onToggleCollapsed={() => setAdBlurbCollapsed(v => !v)}
          />
        ) : null}

        {/* ==================== EDIT & RE-SUBMIT ====================
            Dealers can retract a priced valuation within RESUBMIT_WINDOW_DAYS
            of `priced_at` and re-submit with edited details. Lives inside
            the vehicle detail screen (not the submissions list) so it
            doesn't cramp the card grid, and so we can render a
            state-aware warning when the vehicle has a deal outcome
            already set. */}
        {!isCoverMode && isOwningDealer && !isAdmin && sub ? (
          <EditResubmitCard sub={sub} onResubmit={handleEditResubmit} />
        ) : null}

        {/* Download Valuation PDF — moved to the very bottom of the
            scroll content in the Feb 2027 Vehicle Detail refresh so the
            dealer sees their primary actions (My Offer, Trade Covers,
            Deal) above the fold. Still hidden in cover mode because
            the PDF exposes the TradeAPP admin offer to network
            dealers. */}
        {!isCoverMode ? (
          <View style={styles.reportsSection}>
            <TouchableOpacity
              testID="download-valuation-pdf"
              style={[styles.docBtn, downloadingPdf && styles.docBtnDisabled]}
              onPress={handleDownloadPdf}
              disabled={downloadingPdf}
            >
              <View style={styles.docBtnLeft}>
                <View style={styles.pdfBadge}>
                  <Text style={styles.pdfBadgeText}>PDF</Text>
                </View>
                <View style={{ marginLeft: spacing.sm, flex: 1 }}>
                  <Text style={styles.docBtnTitle}>Download Valuation PDF</Text>
                  <Text style={styles.docBtnSubtitle}>
                    {sub.status === "priced"
                      ? "Includes offer, condition, tyre estimate & any purchased reports"
                      : "Snapshot of your submission — offer will be added once TradeAPP prices the vehicle"}
                  </Text>
                </View>
              </View>
              {downloadingPdf ? (
                <ActivityIndicator color={colors.text} />
              ) : (
                <Ionicons name="download-outline" size={22} color="#E31C24" />
              )}
            </TouchableOpacity>
          </View>
        ) : null}

      </KeyboardAwareScrollView>

      {/* Live-listings modal — mounted once at the screen root so the
          two brand sub-views keep their picker state across modal
          close/open cycles. */}
      <LiveListingsModal
        visible={liveListingsOpen}
        brand={liveListingsBrand}
        onBrandChange={setLiveListingsBrand}
        onClose={() => setLiveListingsOpen(false)}
        colors={colors}
        make={sub.make_name}
        model={sub.model_name}
        derivative={sub.derivative_name}
        fuelType={sub.fuel_type}
        transmission={sub.transmission}
        year={sub.year_of_production ?? sub.year}
        yearFrom={sub.variant_manufacture_range?.min ?? null}
        yearTo={sub.variant_manufacture_range?.max ?? null}
      />

      {/* Floating footer removed — pricing is now inline at the bottom
          of the scroll content. */}

      {/* Cover-placement bottom bar — see CoverPlacementBar.
          Hidden on desktop web (≥1024) because the Cover Price card
          is now rendered inline inside the right column of the
          desktop web layout. Native and narrow web (<1024px) keep
          the bottom sticky bar unchanged. */}
      {isCoverMode && coverMeta && !(Platform.OS === "web" && _winWidth >= 1024) ? (
        <CoverPlacementBar
          coverMeta={coverMeta}
          coverPriceInput={coverPriceInput}
          onCoverPriceChange={setCoverPriceInput}
          formatMoneyString={formatMoneyString}
          placingCover={placingCover}
          decliningCover={decliningCover}
          onDecline={async () => {
            const proceed = await confirmAsync(
              "Decline this cover?",
              "You won't see this submission on your Available list again. You can restore it later from the Declined silo.",
              "Decline",
            );
            if (!proceed) return;
            setDecliningCover(true);
            try {
              await apiFetch(`/api/cover/submissions/${sub!.id}/decline`, {
                method: "POST",
              });
              router.replace("/(app)/cover?tab=available" as never);
            } catch (e: any) {
              Alert.alert("Decline", e?.message || "Could not decline this cover.");
            } finally {
              setDecliningCover(false);
            }
          }}
          onSubmitCover={async () => {
            const n = parseInt(coverPriceInput.replace(/[^0-9]/g, ""), 10);
            if (!n || n <= 0) {
              Alert.alert("Enter a valid amount", "Please enter your cover price in Rand.");
              return;
            }
            const cost = coverMeta.cover_cost_zar;
            const isUpdate = !!coverMeta.my_cover;
            const proceed = await confirmAsync(
              isUpdate ? "Confirm cover update" : "Confirm binding cover",
              isUpdate
                ? `Update your binding cover to R${n.toLocaleString()}. This update is free — the R${cost} cover fee was charged on the initial placement. Cover remains binding subject to physical inspection.`
                : `Cover of R${n.toLocaleString()}. You'll be billed R${cost} to your next invoice. Cover is binding subject to physical inspection and confirmation that all submission details are accurate.`,
              "Confirm",
            );
            if (!proceed) return;
            setPlacingCover(true);
            try {
              await apiFetch(`/api/submissions/${sub!.id}/covers`, {
                method: "POST",
                body: JSON.stringify({ price_zar: n }),
              });
              setCoverPriceInput("");
              if (isUpdate) {
                await loadCoverMeta();
                Alert.alert(
                  "Cover updated",
                  `Your binding cover is now R${n.toLocaleString()}. No additional charge for updates.`,
                );
              } else {
                router.replace({
                  pathname: "/(app)/cover",
                  params: { tab: "given" },
                });
              }
            } catch (e: any) {
              Alert.alert("Cover", e?.message || "Could not save cover.");
            } finally {
              setPlacingCover(false);
            }
          }}
          kbHeight={kbHeight}
          colors={colors}
          styles={styles}
        />
      ) : null}

      {/* Fullscreen photo carousel */}
      <PhotoCarousel
        photos={carouselPhotos}
        initialIndex={carouselIdx ?? 0}
        visible={carouselIdx !== null}
        onClose={() => setCarouselIdx(null)}
      />

      {/* Condition rating breakdown modal */}
      <ConditionRatingInfoModal
        visible={conditionInfoOpen}
        onClose={() => setConditionInfoOpen(false)}
      />

      {/* Admin price / update-price modal */}
      <PriceModal
        visible={priceModal}
        sub={sub}
        priceInput={priceInput}
        notesInput={notesInput}
        changeCommentInput={changeCommentInput}
        submitting={submittingPrice}
        onPriceInputChange={setPriceInput}
        onNotesInputChange={setNotesInput}
        onChangeCommentInputChange={setChangeCommentInput}
        onClose={() => setPriceModal(false)}
        onSubmit={handleOfferPrice}
        formatZAR={formatZAR}
        formatMoneyString={formatMoneyString}
        colors={colors}
        styles={styles}
      />

      {/* Admin decline modal */}
      <DeclineModal
        visible={declineModal}
        sub={sub}
        declineNote={declineNote}
        declining={declining}
        onNoteChange={setDeclineNote}
        onCancel={() => { setDeclineModal(false); setDeclineNote(""); }}
        onConfirm={handleDeclineOffer}
        colors={colors}
        styles={styles}
      />

      {/* Report order confirmation modal */}
      <ConfirmReportModal
        visible={confirmReport !== null}
        report={confirmReport}
        vin={sub?.vin}
        ordering={!!orderingReportType}
        onCancel={() => setConfirmReport(null)}
        onConfirm={submitReportOrder}
        colors={colors}
        styles={styles}
      />

      {/* Report result viewer modal */}
      <ViewReportModal
        report={viewingReport}
        onClose={() => setViewingReport(null)}
        onOpenPdf={handleOpenReportPdf}
        colors={colors}
        styles={styles}
      />

      {/* Assign Suppliers modal — managerial users assigning suppliers
          to reconditioning line items. Refreshes `sub` on any change so
          the pill button's assigned/total counter updates instantly and
          the recon PDF picks up the new supplier snapshot. */}
      <AssignSuppliersModal
        visible={assignSuppliersOpen}
        onClose={() => setAssignSuppliersOpen(false)}
        submissionId={sub?.id || ""}
        reconItems={((sub as any)?.reconditioning_items || []).map(
          (r: any, i: number) => ({
            index: i,
            category: r?.category,
            label: r?.label,
            amount_zar: r?.amount_zar,
            supplier: r?.supplier || null,
          }),
        )}
        colors={colors}
        onAssignmentsChanged={async () => {
          try {
            const fresh = await apiFetch(`/api/submissions/${sub!.id}`);
            setSub(fresh.submission ?? fresh);
          } catch {
            /* non-fatal */
          }
        }}
      />
    </SafeAreaView>
  );
}
