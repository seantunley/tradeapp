import { TouchableOpacity } from "@/src/components/HapticButtons";
import { View, Text, ActivityIndicator } from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { spacing } from "@/src/theme";
import EditResubmitCard from "@/src/components/vehicle/EditResubmitCard";
import { DealOutcomeCard } from "@/src/components/vehicle/DealOutcomeCard";
import AdBlurbCard from "@/src/components/vehicle/AdBlurbCard";
import type { VehicleDetailView } from "@/src/features/vehicle/useVehicleDetail";

/** Deal outcome, advert blurb, edit and resubmit, and the valuation PDF (phone). */
export function MobileDealAndActions({ view }: { view: VehicleDetailView }) {
  const {
    styles,
    isCoverMode,
    colors,
    sub,
    isAdmin,
    isOwningDealer,
    user,
    dealSaving,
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
  } = view;
  return (
    <>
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
    </>
  );
}
