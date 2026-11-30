import { Platform, Alert } from "react-native";
import CoverPlacementBar from "@/src/components/vehicle/CoverPlacementBar";
import AssignSuppliersModal from "@/src/components/vehicle/modals/AssignSuppliersModal";
import { ConfirmReportModal, ViewReportModal } from "@/src/components/vehicle/modals/ReportModals";
import { PriceModal, DeclineModal } from "@/src/components/vehicle/modals/PriceDeclineModals";
import { apiFetch } from "@/src/api";
import PhotoCarousel from "@/src/components/PhotoCarousel";
import ConditionRatingInfoModal from "@/src/components/ConditionRatingInfoModal";
import LiveListingsModal from "@/src/components/vehicle/modals/LiveListingsModal";
import { formatZAR } from "@/src/utils/format";
import { confirmAsync } from "@/src/utils/vehicle-detail";
import type { VehicleDetailView } from "@/src/features/vehicle/useVehicleDetail";
import { formatMoneyString } from "@/src/features/vehicle/vehicleTypes";

/** Cover placement bar and the screen's modals (phone). */
export function MobileOverlays({ view }: { view: VehicleDetailView }) {
  const {
    styles,
    isCoverMode,
    router,
    colors,
    sub,
    carouselPhotos,
    setCarouselIdx,
    setConditionInfoOpen,
    setLiveListingsBrand,
    setLiveListingsOpen,
    orderingReportType,
    setViewingReport,
    setConfirmReport,
    setPriceInput,
    setNotesInput,
    setChangeCommentInput,
    setPriceModal,
    setDeclineModal,
    declining,
    setAssignSuppliersOpen,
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
    <>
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
    </>
  );
}
