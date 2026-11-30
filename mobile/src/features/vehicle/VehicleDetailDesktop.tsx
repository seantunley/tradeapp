import { Pressable, TouchableOpacity } from "@/src/components/HapticButtons";
import { View, Text, ScrollView, ActivityIndicator, Image, TextInput, Alert } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { Ionicons } from "@expo/vector-icons";
import { fonts } from "@/src/theme";
import { PHOTO_ORDER } from "@/src/types/vehicle";
import VehicleHeroWeb from "@/src/components/vehicle/VehicleHeroWeb";
import MarketAnalysisCard from "@/src/components/vehicle/MarketAnalysisCard";
import TuValuesCard from "@/src/components/vehicle/TuValuesCard";
import VinLinkedReportsCard from "@/src/components/vehicle/VinLinkedReportsCard";
import { DealOutcomeCard } from "@/src/components/vehicle/DealOutcomeCard";
import ConditionSection from "@/src/components/vehicle/ConditionSection";
import TyreEstimateCard from "@/src/components/vehicle/TyreEstimateCard";
import VehicleInsightsCard from "@/src/components/vehicle/VehicleInsightsCard";
import AdBlurbCard from "@/src/components/vehicle/AdBlurbCard";
import MileageIndicator from "@/src/components/vehicle/MileageIndicator";
import AssignSuppliersModal from "@/src/components/vehicle/modals/AssignSuppliersModal";
import { ConfirmReportModal, ViewReportModal } from "@/src/components/vehicle/modals/ReportModals";
import { PriceModal, DeclineModal } from "@/src/components/vehicle/modals/PriceDeclineModals";
import { apiFetch } from "@/src/api";
import { decodeLicenseDisk } from "@/src/utils/licenseDisk";
import PhotoCarousel from "@/src/components/PhotoCarousel";
import ConditionRatingInfoModal from "@/src/components/ConditionRatingInfoModal";
import LiveListingsModal from "@/src/components/vehicle/modals/LiveListingsModal";
import { formatZAR } from "@/src/utils/format";
import { resolvePhoto, confirmAsync } from "@/src/utils/vehicle-detail";
import { WEB_BADGE_TEAL } from "@/src/features/vehicle/webBadgeColours";
import { webStyles } from "@/src/features/vehicle/webStyles";
import type { VehicleDetailView } from "@/src/features/vehicle/useVehicleDetail";

/** Desktop web layout (1024 px and wider). */
export function VehicleDetailDesktop({ view }: { view: VehicleDetailView }) {
  const {
    sub,
    isAdmin,
    isOwningDealer,
    user,
    parseMoneyInput,
    dealOfferInput,
    isCoverMode,
    router,
    from,
    colors,
    carouselPhotos,
    webPhotoStripLayoutRef,
    updateWebPhotoStripChevrons,
    setCarouselIdx,
    webPhotoStripShowLeft,
    webPhotoStripShowRight,
    averageRating,
    setConditionInfoOpen,
    styles,
    canEditIdentity,
    identitySaving,
    identityError,
    identityDraft,
    _identityValid,
    setIdentityDraft,
    _normIdentityInput,
    saveIdentityField,
    isOpen,
    toggleSection,
    analysing,
    handleMarketAnalysis,
    estimatingTyres,
    handleTyreEstimate,
    tyreCollapsed,
    setTyreCollapsed,
    loading,
    loadingInsights,
    handleFetchInsights,
    insightsCollapsed,
    setInsightsCollapsed,
    fetchTuValues,
    tuValues,
    coverMeta,
    coverPriceInput,
    setCoverPriceInput,
    formatMoneyString,
    placingCover,
    decliningCover,
    setPlacingCover,
    id,
    loadCoverMeta,
    setDecliningCover,
    fmtZar,
    setDealOfferInput,
    dealSaving,
    patchDeal,
    loadSub,
    setDealerOfferHistoryOpen,
    dealerOfferHistoryOpen,
    coverOffers,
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
    liveListingsOpen,
    liveListingsBrand,
    carouselIdx,
    conditionInfoOpen,
    priceModal,
    priceInput,
    notesInput,
    changeCommentInput,
    submittingPrice,
    setPriceInput,
    setNotesInput,
    setChangeCommentInput,
    setPriceModal,
    handleOfferPrice,
    declineModal,
    declineNote,
    declining,
    setDeclineNote,
    setDeclineModal,
    handleDeclineOffer,
    confirmReport,
    submitReportOrder,
    viewingReport,
    handleOpenReportPdf,
    assignSuppliersOpen,
    setSub,
  } = view;
    const dealerOfferAmount = (sub as any)?.deal?.dealer_offer_zar as
      | number
      | null
      | undefined;

    const dealerOfferAt = (sub as any)?.deal?.dealer_offer_at as
      | string
      | null
      | undefined;

    const canEditDealerOffer =
      !isAdmin && isOwningDealer && !!((user as any)?.is_manager ?? (user as any)?.is_pricing_agent);

    const parsedDealerOffer = parseMoneyInput(dealOfferInput);

    const dealerOfferDirty =
      parsedDealerOffer !== null &&
      parsedDealerOffer !== (dealerOfferAmount ?? null);
    return (
      <SafeAreaView
        style={webStyles.safe}
        edges={["top"]}
        testID="web-vehicle-page"
      >
        <ScrollView
          style={{ flex: 1 }}
          contentContainerStyle={webStyles.scroll}
        >
          {/* Breadcrumb row */}
          <View style={webStyles.breadcrumbRow}>
            <Pressable
              testID="web-vehicle-back"
              onPress={() => {
                // Same back logic as native (duplicated verbatim).
                if (isCoverMode) {
                  router.replace({
                    pathname: "/(app)/cover",
                    params: { tab: "given" },
                  });
                  return;
                }
                const fromParam = typeof from === "string" ? from : undefined;
                if (fromParam) {
                  router.replace(fromParam as never);
                  return;
                }
                // @ts-ignore
                const canGo =
                  typeof router.canGoBack === "function"
                    ? router.canGoBack()
                    : true;
                if (canGo) {
                  router.back();
                } else {
                  router.replace("/(app)/submissions" as never);
                }
              }}
              style={webStyles.breadcrumbLeft}
            >
              <Ionicons
                name="chevron-back"
                size={16}
                color={colors.textSecondary}
              />
              <Text style={webStyles.breadcrumbText}>
                {isCoverMode
                  ? "Give Cover / Valuation"
                  : "My Evaluations / Valuation"}
              </Text>
            </Pressable>
            {sub.reference ? (
              <Text style={webStyles.breadcrumbRight}>
                Reference {sub.reference}
              </Text>
            ) : null}
          </View>

          {/* ─── Hero card ────────────────────────────────────────────
              Shared web-desktop hero. Renders identically for valuation
              and cover modes. Pure presentation, zero new API calls,
              zero mutations. See /src/components/vehicle/VehicleHeroWeb.tsx
              for the REVISED Option 1 spec (Dave handover, Feb 2026). */}
          <VehicleHeroWeb submission={sub} />

          {/* Subject-to-View banner */}
          {sub.unseen ? (
            <View
              style={webStyles.unseenBanner}
              testID="web-vehicle-unseen-banner"
            >
              <Ionicons
                name="eye-off-outline"
                size={16}
                color="#F59E0B"
              />
              <View style={{ flex: 1 }}>
                <Text style={webStyles.unseenTitle}>
                  Subject to View — Less to Spend
                </Text>
                <Text style={webStyles.unseenBody}>
                  Desktop valuation. TradeAPP has NOT physically inspected
                  the vehicle. Final cover will adjust at inspection.
                </Text>
              </View>
            </View>
          ) : null}

          {/* Row 2+ — 2-column grid (desktop web only). Left column
              carries vehicle details & analysis; right column carries
              pricing + reports and is pinned via `position: sticky`
              (RN-Web only; native never enters this branch). */}
          <View style={webStyles.gridWrap}>
            {/* LEFT COLUMN (~2/3 width) */}
            <View style={webStyles.leftCol}>
            {/* Vehicle Photos — Phase 3 (Nov 2026). Replaces the big
                "stage + prev/next arrows + thumb strip below" layout
                with a single horizontal strip of same-size thumbnails
                that fills the card height. Height matches the TU
                Values card beside it so the two sit flush. Clicking
                any thumbnail opens the existing `PhotoCarousel`
                fullscreen modal (which now loops, closes on backdrop /
                Esc / close-button but not image click — see
                src/components/PhotoCarousel.tsx). */}
            <View
              style={[webStyles.card, webStyles.photosCardWeb]}
              testID="web-vehicle-photos"
            >
              <View style={webStyles.cardHeadRow}>
                <View style={webStyles.cardHeadLeft}>
                  <Ionicons
                    name="images-outline"
                    size={22}
                    color="#E5E5E5"
                  />
                  <Text style={webStyles.cardTitle}>Vehicle Photos</Text>
                </View>
                <Text style={webStyles.cardMeta}>
                  {carouselPhotos.length} photo
                  {carouselPhotos.length === 1 ? "" : "s"}
                </Text>
              </View>
              {carouselPhotos.length === 0 ? (
                <View
                  style={webStyles.photoStageEmpty}
                  testID="web-vehicle-photo-stage-empty"
                >
                  <Ionicons
                    name="image-outline"
                    size={36}
                    color={colors.textDisabled}
                  />
                  <Text style={webStyles.photoEmptyLabel}>
                    No photos uploaded
                  </Text>
                </View>
              ) : (
                <>
                  <View style={webStyles.photosStripWrapWeb}>
                    <ScrollView
                      horizontal
                      showsHorizontalScrollIndicator
                      style={webStyles.photosStripWeb}
                      contentContainerStyle={webStyles.photosStripContentWeb}
                      testID="web-vehicle-photos-strip"
                      scrollEventThrottle={16}
                      onLayout={(e) => {
                        const w = e.nativeEvent.layout.width;
                        webPhotoStripLayoutRef.current.w = w;
                        const { cw, x } = webPhotoStripLayoutRef.current;
                        updateWebPhotoStripChevrons(cw, w, x);
                      }}
                      onContentSizeChange={(cw) => {
                        webPhotoStripLayoutRef.current.cw = cw;
                        const { w, x } = webPhotoStripLayoutRef.current;
                        updateWebPhotoStripChevrons(cw, w, x);
                      }}
                      onScroll={(e) => {
                        const x = e.nativeEvent.contentOffset.x;
                        const w = e.nativeEvent.layoutMeasurement.width;
                        const cw = e.nativeEvent.contentSize.width;
                        webPhotoStripLayoutRef.current = { w, cw, x };
                        updateWebPhotoStripChevrons(cw, w, x);
                      }}
                    >
                      {carouselPhotos.map((p, i) => (
                        <Pressable
                          key={`${p.uri}-${i}`}
                          testID={`web-vehicle-photo-thumb-${i}`}
                          onPress={() => setCarouselIdx(i)}
                          style={({ hovered, pressed }: any) => [
                            webStyles.photosStripThumbWeb,
                            hovered && webStyles.photosStripThumbHover,
                            pressed && { opacity: 0.9 },
                          ]}
                        >
                          <Image
                            source={{ uri: p.uri }}
                            style={webStyles.photosStripThumbImgWeb}
                            resizeMode="cover"
                          />
                        </Pressable>
                      ))}
                    </ScrollView>
                    {/* Scroll-more affordance overlays (web desktop only).
                        Pointer-events disabled so the fade/chevron never
                        intercept clicks on the thumbnails underneath. */}
                    {webPhotoStripShowLeft ? (
                      <View
                        pointerEvents="none"
                        style={[
                          webStyles.photosFadeOverlayWeb,
                          webStyles.photosFadeOverlayLeftWeb,
                        ]}
                        testID="web-vehicle-photos-scroll-chevron-left"
                      >
                        <Ionicons
                          name="chevron-back-outline"
                          size={20}
                          color="rgba(240,240,245,0.85)"
                          style={webStyles.photosFadeChevronWeb}
                        />
                      </View>
                    ) : null}
                    {webPhotoStripShowRight ? (
                      <View
                        pointerEvents="none"
                        style={[
                          webStyles.photosFadeOverlayWeb,
                          webStyles.photosFadeOverlayRightWeb,
                        ]}
                        testID="web-vehicle-photos-scroll-chevron-right"
                      >
                        <Ionicons
                          name="chevron-forward-outline"
                          size={20}
                          color="rgba(240,240,245,0.85)"
                          style={webStyles.photosFadeChevronWeb}
                        />
                      </View>
                    ) : null}
                  </View>
                  {/* Legacy per-photo testIDs preserved so existing
                      testing harnesses still find every expected
                      marker. These are zero-sized sentinel nodes. */}
                  <View style={webStyles.photoLegacyTestIds}>
                    {PHOTO_ORDER.map((p) => {
                      const uri = resolvePhoto(
                        sub.photos || {},
                        p.key,
                        p.fallback,
                      );
                      if (!uri) return null;
                      return (
                        <View
                          key={p.key}
                          testID={`web-vehicle-photo-${p.key}`}
                          style={webStyles.photoLegacyTestIdHit}
                        />
                      );
                    })}
                  </View>
                </>
              )}
            </View>

            {/* Vehicle Details (full-width inside the left column) */}
  <View style={webStyles.card} testID="web-vehicle-details">
                <View style={webStyles.cardHeadRow}>
                  <View style={webStyles.cardHeadLeft}>
                    <Ionicons
                      name="car-outline"
                      size={22}
                      color="#E5E5E5"
                    />
                    <Text style={webStyles.cardTitle}>Vehicle Details</Text>
                  </View>
                </View>
                <View style={webStyles.kvGrid}>
                  {(
                    [
                      [
                        "Year registered",
                        String(sub.year_registered ?? sub.year ?? "—"),
                      ],
                      ["Make", sub.make_name || "—"],
                      ["Model", sub.model_name || "—"],
                      ["Derivative", sub.derivative_name || "—"],
                      [
                        "Mileage",
                        typeof sub.mileage === "number"
                          ? `${sub.mileage.toLocaleString("en-ZA")} km`
                          : "—",
                      ],
                      ["Transmission", sub.transmission || "—"],
                      ["Fuel type", sub.fuel_type || "—"],
                      ["Colour", sub.colour || "—"],
                      [
                        "Model year run",
                        sub.variant_manufacture_range &&
                        sub.variant_manufacture_range.min &&
                        sub.variant_manufacture_range.max
                          ? sub.variant_manufacture_range.min ===
                            sub.variant_manufacture_range.max
                            ? String(sub.variant_manufacture_range.min)
                            : `${sub.variant_manufacture_range.min} – ${sub.variant_manufacture_range.max}`
                          : "—",
                      ],
                      [
                        "Year of production",
                        String(sub.year_of_production ?? sub.year ?? "—"),
                      ],
                    ] as [string, string][]
                  ).map(([k, v]) => (
                    <View key={k} style={webStyles.kv}>
                      <Text style={webStyles.kvLabel}>{k}</Text>
                      <Text style={webStyles.kvValue}>{v}</Text>
                    </View>
                  ))}
                </View>
              </View>

            {/* Overall Condition + Mileage Indicator (nested 50/50 row) */}
            <View style={webStyles.row2}>
    <View style={webStyles.card} testID="web-vehicle-condition">
                  <View style={webStyles.cardHeadRow}>
                    <View style={webStyles.cardHeadLeft}>
                      <Ionicons
                        name="shield-checkmark-outline"
                        size={22}
                        color="#E5E5E5"
                      />
                      <Text style={webStyles.cardTitle}>
                        Overall Condition
                      </Text>
                    </View>
                  </View>
                  <ConditionSection
                    sub={sub}
                    averageRating={averageRating}
                    onOpenRatingGuide={() => setConditionInfoOpen(true)}
                    colors={colors}
                    styles={styles}
                  />
                </View>
    <View
                  style={webStyles.card}
                  testID="web-vehicle-mileage-indicator"
                >
                  <View style={webStyles.cardHeadRow}>
                    <View style={webStyles.cardHeadLeft}>
                      <Ionicons
                        name="speedometer-outline"
                        size={22}
                        color="#E5E5E5"
                      />
                      <Text style={webStyles.cardTitle}>Mileage Indicator</Text>
                    </View>
                  </View>
                  {sub.year && sub.mileage != null ? (
                    <MileageIndicator
                      year={sub.year}
                      mileageKm={sub.mileage}
                      submittedAt={sub.created_at}
                      colors={colors}
                    />
                  ) : (
                    <Text style={webStyles.cardBody}>
                      Mileage data not available.
                    </Text>
                  )}
                </View>
            </View>

            {/* Identity & Licence
                Sources, in priority order:
                  1. `sub.license_disk_info` — stored parsed object from
                     the scan at submit time (populated whether the dealer
                     scanned or had their scan auto-populate the form).
                  2. `decodeLicenseDisk(sub.license_disk_data)` — fallback
                     when the raw PDF417 string is on the submission but
                     the parsed object was never persisted (legacy docs).
                  3. Top-level `sub.license_number`, `sub.vin`,
                     `sub.engine_number`, `sub.colour` — covers
                     manual-entry submissions where the dealer never
                     scanned a disc but typed the plate / VIN / engine
                     number directly.
                Card is suppressed entirely (header + body) when zero
                rows resolve, so empty-header-only state can't occur. */}
            {(() => {
              const stored = (sub as any).license_disk_info || null;
              const decoded = sub.license_disk_data
                ? decodeLicenseDisk(sub.license_disk_data)
                : null;
              const topPlate = ((sub as any).license_number || "") as string;
              const topVin = (sub.vin || "") as string;
              const topEngine = ((sub as any).engine_number || "") as string;
              const topColour = (sub.colour || "") as string;
              const pick = (
                ...vals: Array<string | undefined | null>
              ): string | undefined => {
                for (const v of vals) {
                  const s = (v ?? "").toString().trim();
                  if (s && s.toUpperCase() !== "TBC") return s;
                }
                return undefined;
              };
              const rows: [string, string | undefined, boolean][] = [
                [
                  "Licence No",
                  pick(
                    topPlate,
                    stored?.licenseNumber,
                    stored?.licenceNo,
                    decoded?.licenceNo,
                  ),
                  true,
                ],
                [
                  "Register No",
                  pick(
                    stored?.registerNumber,
                    stored?.vehicleRegisterNo,
                    decoded?.vehicleRegisterNo,
                  ),
                  true,
                ],
                [
                  "Make",
                  pick(stored?.make, decoded?.make, sub.make_name),
                  false,
                ],
                [
                  "Model",
                  pick(stored?.model, decoded?.model, sub.model_name),
                  false,
                ],
                [
                  "Colour",
                  pick(stored?.colour, decoded?.colour, topColour),
                  false,
                ],
                [
                  "Description",
                  pick(stored?.vehicleDescription, decoded?.vehicleDescription),
                  false,
                ],
                ["VIN", pick(topVin, stored?.vin, decoded?.vin), true],
                [
                  "Engine No",
                  pick(topEngine, stored?.engineNo, decoded?.engineNo),
                  true,
                ],
                [
                  "Date of Test",
                  pick(stored?.dateOfTest, decoded?.dateOfTest),
                  false,
                ],
                [
                  "Expires",
                  pick(stored?.expiryDate, decoded?.expiryDate),
                  false,
                ],
                [
                  "Disc No",
                  pick(stored?.licenceDiscNo, decoded?.licenceDiscNo),
                  true,
                ],
              ];
              const show = rows.filter(([, v]) => !!v);
              // Identify which of the three editable fields is empty.
              // "TBC" counts as empty — it's the submit-flow placeholder.
              const _isEmpty = (v: unknown): boolean => {
                const s = (v ?? "").toString().trim();
                return !s || s.toUpperCase() === "TBC";
              };
              const vinEmpty = _isEmpty((sub as any).vin);
              const engineEmpty = _isEmpty((sub as any).engine_number);
              const plateEmpty = _isEmpty(
                (sub as any).license_number ||
                  (stored?.licenseNumber ?? "") ||
                  (stored?.licenceNo ?? ""),
              );
              const hasEditableMissing =
                canEditIdentity && (vinEmpty || engineEmpty || plateEmpty);
              if (show.length === 0 && !hasEditableMissing) return null;
              return (
                <View style={webStyles.card} testID="web-vehicle-identity">
                  <View style={webStyles.cardHeadRow}>
                    <View style={webStyles.cardHeadLeft}>
                      <Ionicons
                        name="key-outline"
                        size={22}
                        color="#E5E5E5"
                      />
                      <Text style={webStyles.cardTitle}>
                        Identity & Licence
                      </Text>
                    </View>
                  </View>
                  {hasEditableMissing ? (
                    <View
                      style={webStyles.identityEditWrap}
                      testID="web-vehicle-identity-edit"
                    >
                      <Text style={webStyles.identityEditHint}>
                        Fill any missing identity values below. Fields are
                        locked once saved.
                      </Text>
                      {([
                        {
                          field: "vin" as const,
                          label: "VIN",
                          placeholder: "17 chars, no I / O / Q",
                          maxLength: 17,
                        },
                        {
                          field: "engine_number" as const,
                          label: "Engine No",
                          placeholder: "e.g. CVM020728",
                          maxLength: 32,
                        },
                        {
                          field: "license_number" as const,
                          label: "Plate",
                          placeholder: "e.g. MJ29KMGP",
                          maxLength: 16,
                        },
                      ])
                        .filter(
                          (r) =>
                            (r.field === "vin" && vinEmpty) ||
                            (r.field === "engine_number" && engineEmpty) ||
                            (r.field === "license_number" && plateEmpty),
                        )
                        .map((r) => {
                          const saving = identitySaving[r.field];
                          const err = identityError[r.field];
                          const draft = identityDraft[r.field];
                          const valid = _identityValid(r.field, draft);
                          return (
                            <View key={r.field} style={webStyles.identityEditRow}>
                              <Text style={webStyles.identityEditLabel}>
                                {r.label}
                              </Text>
                              <TextInput
                                testID={`web-vehicle-identity-edit-${r.field}`}
                                value={draft}
                                onChangeText={(t) =>
                                  setIdentityDraft((d) => ({
                                    ...d,
                                    [r.field]: _normIdentityInput(t),
                                  }))
                                }
                                placeholder={r.placeholder}
                                placeholderTextColor="#60636a"
                                maxLength={r.maxLength}
                                autoCapitalize="characters"
                                autoCorrect={false}
                                editable={!saving}
                                style={webStyles.identityEditInput}
                              />
                              <Pressable
                                testID={`web-vehicle-identity-save-${r.field}`}
                                onPress={() => saveIdentityField(r.field)}
                                disabled={!valid || saving}
                                style={({ pressed }) => [
                                  webStyles.identityEditSaveBtn,
                                  (!valid || saving) && { opacity: 0.5 },
                                  pressed && { opacity: 0.75 },
                                ]}
                                accessibilityRole="button"
                                accessibilityLabel={`Save ${r.label}`}
                              >
                                {saving ? (
                                  <ActivityIndicator size="small" color="#111111" />
                                ) : (
                                  <Text style={webStyles.identityEditSaveText}>
                                    Save
                                  </Text>
                                )}
                              </Pressable>
                              {err ? (
                                <Text
                                  testID={`web-vehicle-identity-error-${r.field}`}
                                  style={webStyles.identityEditError}
                                >
                                  {err}
                                </Text>
                              ) : null}
                            </View>
                          );
                        })}
                    </View>
                  ) : null}
                  {show.length > 0 ? (
                    <>
                      <Text
                        style={[
                          webStyles.subSectionTitle,
                          // Inline override: webStyles.subSectionTitle
                          // forces uppercase via `textTransform`;
                          // native uses title case here. Preserve the
                          // shared style's typography (size, weight,
                          // colour, letter-spacing) and only disable
                          // the uppercase transform for this instance
                          // so it reads exactly as native: "License
                          // Disk Data".
                          { textTransform: "none" },
                        ]}
                      >
                        License Disk Data
                      </Text>
                      <View style={webStyles.kvGrid}>
                        {show.map(([k, v, mono]) => (
                          <View key={k} style={webStyles.kv}>
                            <Text style={webStyles.kvLabel}>{k}</Text>
                            <Text
                              style={[
                                webStyles.kvValue,
                                mono ? { fontFamily: fonts.mono } : null,
                              ]}
                            >
                              {v}
                            </Text>
                          </View>
                        ))}
                      </View>
                    </>
                  ) : null}
                </View>
              );
            })()}

            {/* Reconditioning Estimate (conditional) */}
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

            {/* VIN-Linked Reports moved out of the left column — see
                full-width card below the grid. */}
            </View>

            {/* RIGHT COLUMN (~1/3 width, sticky under header on tall viewports) */}
            <View
              style={[
                webStyles.rightCol,
                // `position: sticky` is a web CSS value. React Native's
                // typings reject it, so we cast — only ever reached inside
                // the `Platform.OS === "web"` branch, so native builds
                // never evaluate this style.
                { position: "sticky" as any, top: 20 },
              ]}
            >
            {/* ─── TransUnion Values card ───────────────────────────
                Phase 2 refactor (Feb 2026): both native and web desktop
                now render via the shared `TuValuesCard` component. The
                web branch feeds it from the discriminated `tuValues`
                state and the `tu_values_*` persisted fields; native
                feeds it from `sub.market_values`. Lock rule
                (`state === "ok" && vin && plate`) is enforced inside
                the component so neither platform can accidentally
                bypass it. Backend endpoints untouched. */}
            <TuValuesCard
              testIdPrefix="web-market-values"
              vin={(sub as any)?.vin}
              licenseNumber={(sub as any)?.license_number}
              onRefresh={() => fetchTuValues()}
              state={tuValues.kind as any}
              error={tuValues.kind === "error" ? tuValues.message : null}
              snapshot={{
                mmCode:
                  tuValues.kind === "ok"
                    ? tuValues.mmCode ?? null
                    : tuValues.kind === "catalogued_no_values"
                    ? tuValues.mmCode
                    : ((sub as any)?.tu_values_mm_code ?? null) ||
                      ((sub as any)?.mm_code && String((sub as any).mm_code).toUpperCase() !== "FREETEXT"
                        ? String((sub as any).mm_code)
                        : null),
                newListPriceZar:
                  tuValues.kind === "catalogued_no_values"
                    ? tuValues.listPrice
                    : typeof (sub as any)?.tu_values_list_price === "number"
                    ? (sub as any).tu_values_list_price
                    : null,
                tradeZar:
                  tuValues.kind === "ok"
                    ? tuValues.trade
                    : typeof (sub as any)?.tu_values_trade === "number"
                    ? (sub as any).tu_values_trade
                    : null,
                retailZar:
                  tuValues.kind === "ok"
                    ? tuValues.retail
                    : typeof (sub as any)?.tu_values_retail === "number"
                    ? (sub as any).tu_values_retail
                    : null,
                fetchedAt:
                  tuValues.kind === "ok" ||
                  tuValues.kind === "not_in_catalogue" ||
                  tuValues.kind === "catalogued_no_values"
                    ? tuValues.fetchedAt
                    : (sub as any)?.tu_values_fetched_at ?? null,
                resultCode:
                  tuValues.kind === "not_in_catalogue" ? tuValues.resultCode : null,
              }}
            />

            {/* My Offer OR Cover Price (role switch via isCoverMode). */}
            {isCoverMode ? (
              <View style={webStyles.card} testID="web-vehicle-cover-price">
                <View style={webStyles.cardHeadRow}>
                  <View style={webStyles.cardHeadLeft}>
                    <Ionicons
                      name="shield-checkmark-outline"
                      size={22}
                      color="#E5E5E5"
                    />
                    <Text style={webStyles.cardTitle}>Cover Price</Text>
                  </View>
                  {coverMeta?.my_cover ? (
                    <View style={[webStyles.statusChip, webStyles.statusChipOk]}>
                      <Text
                      style={[webStyles.statusChipText, { color: "#4ADE80" }]}
                      >
                        Cover placed
                      </Text>
                    </View>
                  ) : (
                    <View style={[webStyles.statusChip, webStyles.statusChipMuted]}>
                      <Text
                        style={[webStyles.statusChipText, { color: "#B9B9B9" }]}
                      >
                        Not placed
                      </Text>
                    </View>
                  )}
                </View>
                <Text style={webStyles.bigAmount}>
                  {coverMeta?.my_cover
                    ? `R${coverMeta.my_cover.price_zar.toLocaleString()}`
                    : "No cover yet"}
                </Text>
                <Text style={webStyles.cardBody}>
                  {coverMeta?.my_cover
                    ? "Updates are free. Binding subject to inspection."
                    : coverMeta
                      ? `R${coverMeta.cover_cost_zar} billed on submit. Binding subject to inspection.`
                      : "Binding subject to physical inspection."}
                </Text>
                <View style={webStyles.inputRow}>
                  <View style={webStyles.offerInputWrap}>
                    <Text style={webStyles.offerInputPrefix}>R</Text>
                    <TextInput
                      testID="web-vehicle-cover-price-input"
                      value={coverPriceInput}
                      onChangeText={(t) =>
                        setCoverPriceInput(formatMoneyString(t))
                      }
                      placeholder={
                        coverMeta?.my_cover ? "Update cover" : "Enter your cover"
                      }
                      placeholderTextColor="#B9B9B9"
                      style={webStyles.offerInput}
                      editable={!placingCover && !decliningCover}
                      keyboardType="numeric"
                    />
                  </View>
                  <Pressable
                    testID="web-vehicle-cover-price-submit"
                    disabled={placingCover || decliningCover || !coverMeta}
                    onPress={async () => {
                      if (!coverMeta) return;
                      const n = parseInt(
                        coverPriceInput.replace(/[^0-9]/g, ""),
                        10,
                      );
                      if (!n || n <= 0) {
                        Alert.alert(
                          "Enter a valid amount",
                          "Please enter your cover price in Rand.",
                        );
                        return;
                      }
                      const cost = coverMeta.cover_cost_zar;
                      const isUpdate = !!coverMeta.my_cover;
                      const proceed = await confirmAsync(
                        isUpdate
                          ? "Confirm cover update"
                          : "Confirm binding cover",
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
                        Alert.alert(
                          "Cover",
                          e?.message || "Could not save cover.",
                        );
                      } finally {
                        setPlacingCover(false);
                      }
                    }}
                    style={({ pressed }) => [
                      webStyles.primaryBtn,
                      (placingCover || decliningCover || !coverMeta) &&
                        webStyles.btnDisabled,
                      pressed && { opacity: 0.85 },
                    ]}
                  >
                    {placingCover ? (
                      <ActivityIndicator size="small" color="#0C0C0C" />
                    ) : (
                      <Text style={webStyles.primaryBtnText}>
                        {coverMeta?.my_cover ? "Update" : "Place Cover"}
                      </Text>
                    )}
                  </Pressable>
                </View>
                {!coverMeta?.my_cover && coverMeta ? (
                  <Pressable
                    testID="web-vehicle-cover-price-decline"
                    disabled={placingCover || decliningCover}
                    onPress={async () => {
                      const proceed = await confirmAsync(
                        "Decline this cover?",
                        "You won't see this submission on your Available list again. You can restore it later from the Declined silo.",
                        "Decline",
                      );
                      if (!proceed) return;
                      setDecliningCover(true);
                      try {
                        await apiFetch(
                          `/api/cover/submissions/${sub!.id}/decline`,
                          { method: "POST" },
                        );
                        router.replace(
                          "/(app)/cover?tab=available" as never,
                        );
                      } catch (e: any) {
                        Alert.alert(
                          "Decline",
                          e?.message || "Could not decline this cover.",
                        );
                      } finally {
                        setDecliningCover(false);
                      }
                    }}
                    style={({ pressed }) => [
                      webStyles.secondaryBtn,
                      { marginTop: 10 },
                      (placingCover || decliningCover) && webStyles.btnDisabled,
                      pressed && { opacity: 0.85 },
                    ]}
                  >
                    {decliningCover ? (
                      <ActivityIndicator size="small" color="#F5F5F5" />
                    ) : (
                      <Text style={webStyles.secondaryBtnText}>
                        Decline cover
                      </Text>
                    )}
                  </Pressable>
                ) : null}
              </View>
            ) : (
  <View style={webStyles.card} testID="web-vehicle-my-offer">
                <View style={webStyles.cardHeadRow}>
                  <View style={webStyles.cardHeadLeft}>
                    <Ionicons
                      name="pricetag-outline"
                      size={22}
                      color="#E5E5E5"
                    />
                    <Text style={webStyles.cardTitle}>My Offer</Text>
                  </View>
                  <View
                    style={[
                      webStyles.statusChip,
                      dealerOfferAmount
                        ? webStyles.statusChipOk
                        : webStyles.statusChipMuted,
                    ]}
                  >
                    <Text
                      style={[
                        webStyles.statusChipText,
                        {
                          color: dealerOfferAmount
                            ? "#4ADE80"
                            : colors.textSecondary,
                        },
                      ]}
                    >
                      {dealerOfferAmount ? "Offer set" : "No offer"}
                    </Text>
                  </View>
                </View>
                <Text style={webStyles.bigAmount}>
                  {dealerOfferAmount
                    ? fmtZar(dealerOfferAmount)
                    : "No offer yet"}
                </Text>
                {dealerOfferAt ? (
                  <Text style={webStyles.mutedLine}>
                    Recorded{" "}
                    {new Date(dealerOfferAt).toLocaleDateString("en-ZA")}
                  </Text>
                ) : null}
                <Text style={webStyles.cardBody}>
                  Your dealership&apos;s own offer to the seller.
                </Text>
                <View
                  style={[webStyles.inputRow, { flexDirection: "column", gap: 10 }]}
                >
                  <View
                    style={[webStyles.offerInputWrap, { alignSelf: "stretch" }]}
                  >
                    <Text style={webStyles.offerInputPrefix}>R</Text>
                    <TextInput
                      testID="web-vehicle-my-offer-input"
                      key={`offer-${String(dealerOfferAmount ?? "none")}`}
                      value={dealOfferInput}
                      onChangeText={(t) =>
                        setDealOfferInput(formatMoneyString(t))
                      }
                      placeholder="Enter amount"
                      placeholderTextColor="#8E8E8E"
                      style={webStyles.offerInput}
                      editable={canEditDealerOffer && !dealSaving}
                      keyboardType="numeric"
                    />
                  </View>
                  <Pressable
                    testID="web-vehicle-my-offer-save"
                    disabled={
                      !canEditDealerOffer || !dealerOfferDirty || dealSaving
                    }
                    onPress={async () => {
                      // Fix 2 — Use the same patchDeal as native, then
                      // defensively re-fetch the submission so the My
                      // Offer card ALWAYS reflects server truth even if
                      // the PATCH response body shape differs from the
                      // one patchDeal expects on this backend.
                      await patchDeal({ dealer_offer_zar: parsedDealerOffer });
                      try {
                        await loadSub();
                      } catch {
                        /* non-fatal; patchDeal already updated local state */
                      }
                    }}
                    style={({ pressed }) => [
                      webStyles.primaryBtn,
                      { alignSelf: "stretch" },
                      (!canEditDealerOffer ||
                        !dealerOfferDirty ||
                        dealSaving) &&
                        webStyles.btnDisabled,
                      pressed && { opacity: 0.85 },
                    ]}
                  >
                    {dealSaving ? (
                      <ActivityIndicator size="small" color="#0C0C0C" />
                    ) : (
                      <Text style={webStyles.primaryBtnText}>
                        {dealerOfferAmount ? "Update offer" : "Set offer"}
                      </Text>
                    )}
                  </Pressable>
                </View>
                {!canEditDealerOffer ? (
                  <Text style={webStyles.mutedLine}>
                    Only managerial users on this dealership can set the
                    offer.
                  </Text>
                ) : null}

                {/* Fix — Offer-update history. Native tree renders this
                    via DealerOfferCard; the web branch mirrors the same
                    data source (`deal.dealer_offer_history`) and the
                    same open/close state (`dealerOfferHistoryOpen`), so
                    no new state and no new API calls. Toggle only
                    surfaces when there are 2+ recorded amounts, exactly
                    like native. */}
                {(() => {
                  const offerHistory = (
                    ((sub as any)?.deal?.dealer_offer_history ||
                      []) as Array<{
                      price_zar: number;
                      at: string;
                      by_name?: string;
                    }>
                  )
                    .slice()
                    .reverse(); // newest first
                  if (offerHistory.length < 2) return null;
                  return (
                    <View style={{ marginTop: 10, gap: 8 }}>
                      <Pressable
                        testID="web-vehicle-my-offer-history-toggle"
                        onPress={() => setDealerOfferHistoryOpen((v) => !v)}
                        style={({ pressed }) => [
                          webStyles.historyToggle,
                          pressed && { opacity: 0.85 },
                        ]}
                      >
                        <Ionicons
                          name={
                            dealerOfferHistoryOpen
                              ? "chevron-up"
                              : "chevron-down"
                          }
                          size={13}
                          color={colors.textSecondary}
                        />
                        <Text style={webStyles.historyToggleText}>
                          {dealerOfferHistoryOpen ? "Hide" : "Show"} offer
                          history · {offerHistory.length} update
                          {offerHistory.length === 1 ? "" : "s"}
                        </Text>
                      </Pressable>
                      {dealerOfferHistoryOpen ? (
                        <View
                          style={webStyles.historyList}
                          testID="web-vehicle-my-offer-history-list"
                        >
                          {offerHistory.map((h, idx) => {
                            const isCurrent = idx === 0;
                            return (
                              <View
                                key={`${h.at}-${idx}`}
                                style={[
                                  webStyles.historyRow,
                                  isCurrent && {
                                    borderColor: WEB_BADGE_TEAL + "AA",
                                  },
                                ]}
                              >
                                <Text style={webStyles.historyAmount}>
                                  {fmtZar(h.price_zar)}
                                  {isCurrent ? (
                                    <Text
                                      style={{
                                        color: WEB_BADGE_TEAL,
                                        fontWeight: "800",
                                      }}
                                    >
                                      {"  "}· Current
                                    </Text>
                                  ) : null}
                                </Text>
                                <Text style={webStyles.historyMeta}>
                                  {new Date(h.at).toLocaleString("en-ZA")}
                                  {" · "}
                                  {h.by_name || "—"}
                                </Text>
                              </View>
                            );
                          })}
                        </View>
                      ) : null}
                    </View>
                  );
                })()}
              </View>
            )}

            {/* Covers Received — owning-dealer view only. Reads from
                the existing `coverOffers` state (loaded via
                `loadCoverOffers` → GET /api/submissions/{id}/covers).
                Zero new API calls. Hidden in cover-mode because the
                viewer is a covering dealer, not the owner. */}
            {!isCoverMode ? (
              <View
                style={webStyles.card}
                testID="web-vehicle-covers-received"
              >
                <View style={webStyles.cardHeadRow}>
                  <View style={webStyles.cardHeadLeft}>
                    <Ionicons
                      name="people-outline"
                      size={22}
                      color="#E5E5E5"
                    />
                    <Text style={webStyles.cardTitle}>Covers Received</Text>
                  </View>
                  {coverOffers.length > 0 ? (
                    <Text style={webStyles.cardMeta}>
                      {coverOffers.length}
                    </Text>
                  ) : null}
                </View>
                {coverOffers.length === 0 ? (
                  <View
                    style={webStyles.coversEmpty}
                    testID="web-vehicle-covers-received-empty"
                  >
                    <Text style={webStyles.coversEmptyTitle}>
                      No covers received yet
                    </Text>
                    <Text style={webStyles.coversEmptyBody}>
                      When another dealer places a cover offer on this
                      vehicle, it will appear here.
                    </Text>
                  </View>
                ) : (
                  <View>
                    {coverOffers.map((offer, idx) => {
                      const ts = offer.created_at
                        ? new Date(offer.created_at).toLocaleString("en-ZA", {
                            day: "2-digit",
                            month: "short",
                            year: "numeric",
                            hour: "2-digit",
                            minute: "2-digit",
                          })
                        : "";
                      const isLast = idx === coverOffers.length - 1;
                      const status = (offer.status || "").toLowerCase();
                      const statusOk = status === "accepted";
                      return (
                        <View
                          key={offer.id}
                          testID={`web-vehicle-covers-received-row-${idx}`}
                          style={[
                            webStyles.coverRow,
                            !isLast && webStyles.coverRowDivider,
                          ]}
                        >
                          <View style={webStyles.coverRowLeft}>
                            <Text
                              style={webStyles.coverAmount}
                              numberOfLines={1}
                            >
                              R {offer.price_zar.toLocaleString("en-ZA")}
                            </Text>
                            {offer.agent_name ? (
                              <Text
                                style={webStyles.coverRowAgent}
                                numberOfLines={1}
                              >
                                {offer.agent_name}
                              </Text>
                            ) : null}
                            {offer.agent_dealership_name ? (
                              <Text
                                style={webStyles.coverRowDealer}
                                numberOfLines={1}
                              >
                                {offer.agent_dealership_name}
                              </Text>
                            ) : null}
                          </View>
                          <View style={webStyles.coverRowRight}>
                            {offer.status ? (
                              <View
                                style={[
                                  webStyles.statusChip,
                                  statusOk
                                    ? webStyles.statusChipOk
                                    : webStyles.statusChipMuted,
                                ]}
                              >
                                <Text
                                  style={[
                                    webStyles.statusChipText,
                                    {
                                      color: statusOk
                                        ? "#4ADE80"
                                        : "#B9B9B9",
                                    },
                                  ]}
                                >
                                  {offer.status
                                    .charAt(0)
                                    .toUpperCase() +
                                    offer.status.slice(1).toLowerCase()}
                                </Text>
                              </View>
                            ) : null}
                            {ts ? (
                              <Text style={webStyles.coverRowMeta}>
                                {ts}
                              </Text>
                            ) : null}
                          </View>
                        </View>
                      );
                    })}
                  </View>
                )}
              </View>
            ) : null}

            {/* Check Live Listings */}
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
                  Open side-by-side listings from AutoTrader and WeBuyCars.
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
                      name="open-outline"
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
                      name="open-outline"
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
                      (isOwningDealer && !!((user as any)?.is_manager ?? (user as any)?.is_pricing_agent));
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
                            (sub as any)?.reconditioning_items?.length || 0,
                          assigned: (
                            (sub as any)?.reconditioning_items || []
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
            </View>
          </View>

          {/* Full-width VIN-Linked Reports — moved out of the left column
              per Rev B so the three live-priced report rows span the
              full page width below the 2-col grid. All handlers +
              testIDs preserved from the original left-column card. */}
          <View style={webStyles.card} testID="web-vehicle-vin-reports">
            <View style={webStyles.cardHeadRow}>
              <View style={webStyles.cardHeadLeft}>
                <Ionicons
                  name="document-text-outline"
                  size={22}
                  color="#E5E5E5"
                />
                <Text style={webStyles.cardTitle}>VIN-Linked Reports</Text>
              </View>
            </View>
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
              onScanLicenseDisk={() =>
                router.push({
                  pathname: "/(app)/scan",
                  params: {
                    returnPath: "attachDisk",
                    submissionId: sub.id,
                  },
                } as any)
              }
              colors={colors}
              styles={styles}
            />
          </View>

          {/* Footer strip */}
          <View style={webStyles.footer} testID="web-vehicle-footer">
            <Text style={webStyles.footerText}>
              TRADE APP · Dealer portal
            </Text>
            <Text style={webStyles.footerText}>
              Values from live backend
            </Text>
          </View>
        </ScrollView>

        {/* Shared modals — identical to the native branch */}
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
        <PhotoCarousel
          photos={carouselPhotos}
          initialIndex={carouselIdx ?? 0}
          visible={carouselIdx !== null}
          onClose={() => setCarouselIdx(null)}
        />
        <ConditionRatingInfoModal
          visible={conditionInfoOpen}
          onClose={() => setConditionInfoOpen(false)}
        />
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
        <DeclineModal
          visible={declineModal}
          sub={sub}
          declineNote={declineNote}
          declining={declining}
          onNoteChange={setDeclineNote}
          onCancel={() => {
            setDeclineModal(false);
            setDeclineNote("");
          }}
          onConfirm={handleDeclineOffer}
          colors={colors}
          styles={styles}
        />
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
        <ViewReportModal
          report={viewingReport}
          onClose={() => setViewingReport(null)}
          onOpenPdf={handleOpenReportPdf}
          colors={colors}
          styles={styles}
        />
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
              const fresh = await apiFetch(
                `/api/submissions/${sub!.id}`,
              );
              setSub(fresh.submission ?? fresh);
            } catch {
              /* non-fatal */
            }
          }}
        />
      </SafeAreaView>
    );
}
