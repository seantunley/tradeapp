import { TouchableOpacity } from "@/src/components/HapticButtons";
import { View, Text } from "react-native";
import { TradeAppLoading } from "@/src/components/brand/TradeAppLoading";
import { Ionicons } from "@expo/vector-icons";
import { spacing } from "@/src/theme";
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
    coverOffers,
    effectiveDealDone,
    downloadingRecon,
    handleDownloadReconditioningPdf,
    loadingAdBlurb,
    handleFetchAdBlurb,
    adBlurbCollapsed,
    setAdBlurbCollapsed,
    downloadingPdf,
    handleDownloadPdf,
  } = view;
  return (
    <>
      {/* The outcome the submitting dealership recorded, read-only: this page is the admins' alone (#622), and the server
          takes an outcome and a supplier choice from that dealership only (#1499). */}
        {!isCoverMode && isAdmin ? (
          <DealOutcomeCard
            deal={sub.deal}
            covers={coverOffers}
            downloadingRecon={downloadingRecon}
            onDownloadReconPdf={handleDownloadReconditioningPdf}
            colors={colors}
          />
        ) : null}

        {/* ==================== ADVERTISING BLURB ====================
            Rendered ONLY when Deal Done is confirmed (Feb 2027 Change
            11 supersedes the earlier locked-state behavior — the card
            now hides entirely instead of dimming). */}
        {effectiveDealDone === true && isAdmin && !isCoverMode ? (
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
                  <Text style={styles.docBtnTitle}>Download Trust Report</Text>
                  <Text style={styles.docBtnSubtitle}>
                    {sub.status === "priced"
                      ? "Includes condition, tyre estimate & any purchased reports"
                      : "Vehicle details as entered (checks pending)"}
                  </Text>
                </View>
              </View>
              {downloadingPdf ? (
                <TradeAppLoading color={colors.text} />
              ) : (
                <Ionicons name="download-outline" size={22} color="#E31C24" />
              )}
            </TouchableOpacity>
          </View>
        ) : null}
    </>
  );
}
