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
import { formatMoneyString } from "@/src/features/vehicle/vehicleTypes";
import { DesktopVinReports } from "@/src/features/vehicle/desktop/DesktopVinReports";
import { DesktopDealCards } from "@/src/features/vehicle/desktop/DesktopDealCards";
import { DesktopOfferCard } from "@/src/features/vehicle/desktop/DesktopOfferCard";
import { DesktopCoverPanel } from "@/src/features/vehicle/desktop/DesktopCoverPanel";
import { DesktopReconAndHistory } from "@/src/features/vehicle/desktop/DesktopReconAndHistory";
import { DesktopLicenceDisc } from "@/src/features/vehicle/desktop/DesktopLicenceDisc";
import { DesktopVehicleDetails } from "@/src/features/vehicle/desktop/DesktopVehicleDetails";
import { DesktopPhotos } from "@/src/features/vehicle/desktop/DesktopPhotos";

/** Desktop web layout (1024 px and wider). */
export function VehicleDetailDesktop({ view }: { view: VehicleDetailView }) {
  const {
    sub,
    isCoverMode,
    router,
    from,
    colors,
    carouselPhotos,
    setCarouselIdx,
    setConditionInfoOpen,
    styles,
    fetchTuValues,
    tuValues,
    setLiveListingsBrand,
    setLiveListingsOpen,
    setAssignSuppliersOpen,
    orderingReportType,
    setViewingReport,
    setConfirmReport,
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
            <DesktopPhotos view={view} />

            {/* Vehicle Details (full-width inside the left column) */}
  <DesktopVehicleDetails view={view} />
            <DesktopLicenceDisc view={view} />

            {/* Reconditioning Estimate (conditional) */}
              <DesktopReconAndHistory view={view} />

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
            <DesktopCoverPanel view={view} />

            {/* Covers Received — owning-dealer view only. Reads from
                the existing `coverOffers` state (loaded via
                `loadCoverOffers` → GET /api/submissions/{id}/covers).
                Zero new API calls. Hidden in cover-mode because the
                viewer is a covering dealer, not the owner. */}
            <DesktopOfferCard view={view} />

            {/* Check Live Listings */}
  <DesktopDealCards view={view} />
            </View>
          </View>

          {/* Full-width VIN-Linked Reports — moved out of the left column
              per Rev B so the three live-priced report rows span the
              full page width below the 2-col grid. All handlers +
              testIDs preserved from the original left-column card. */}
          <DesktopVinReports view={view} />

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
