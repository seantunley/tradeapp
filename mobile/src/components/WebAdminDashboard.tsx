import { TouchableOpacity } from "@/src/components/HapticButtons";
import { View, Text, ActivityIndicator, ScrollView, Image, TextInput, Modal, Pressable, Animated } from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { spacing, radius, fonts, BRAND } from "@/src/theme";
import { decodeLicenseDisk } from "@/src/utils/licenseDisk";
import { buildWhatsappUrl, buildDealerMessage } from "@/src/utils/whatsapp";
import AdminBillingCockpit from "@/src/components/AdminBillingCockpit";
import FlatfileUploader from "@/src/components/admin/FlatfileUploader";
import DealersScreen from "@/app/(app)/dealers";
import AdminRewardsScreen from "@/src/components/AdminRewardsScreen";
import AdminAdvertisingScreen from "@/src/components/AdminAdvertisingScreen";
import AdminPartnerApiScreen from "@/src/components/AdminPartnerApiScreen";
import AdminCatalogueScreen from "@/src/components/AdminCatalogueScreen";
import VinHistoryCompareModal from "@/src/components/VinHistoryCompareModal";
import PhotoCarousel from "@/src/components/PhotoCarousel";
import ConditionRatingInfoModal from "@/src/components/ConditionRatingInfoModal";
import ComparableListingsCard from "@/src/components/ComparableListingsCard";
import WeBuyCarsListingsCard from "@/src/components/WeBuyCarsListingsCard";
import { TuValuesCard } from "@/src/components/vehicle/TuValuesCard";
import { computeServiceGap, formatMonthsAgo, formatKm, formatMoneyInput } from "@/src/utils/format";
import { resolvePhoto } from "@/src/utils/vehicle-detail";
import { type Bucket, type CockpitView } from "@/src/features/admin-dashboard/types";
import { _resolveSubMmCode, PHOTO_ORDER, fmtZar, formatReportName } from "@/src/features/admin-dashboard/helpers";
import { HeroPill, DetailRow } from "@/src/features/admin-dashboard/DetailCells";
import { useWebAdminDashboard } from "@/src/features/admin-dashboard/useWebAdminDashboard";
import { PriceUpdateModal } from "@/src/features/admin-dashboard/sections/PriceUpdateModal";
import { SubmissionRightRail } from "@/src/features/admin-dashboard/sections/SubmissionRightRail";
import { SubmissionActions } from "@/src/features/admin-dashboard/sections/SubmissionActions";
import { SubmissionCoversAndPricing } from "@/src/features/admin-dashboard/sections/SubmissionCoversAndPricing";
import { SubmissionVendorReports } from "@/src/features/admin-dashboard/sections/SubmissionVendorReports";
import { SubmissionAiAnalysis } from "@/src/features/admin-dashboard/sections/SubmissionAiAnalysis";
import { SubmissionConditionAndPhotos } from "@/src/features/admin-dashboard/sections/SubmissionConditionAndPhotos";
import { SubmissionOverview } from "@/src/features/admin-dashboard/sections/SubmissionOverview";
import { SubmissionsListPane } from "@/src/features/admin-dashboard/sections/SubmissionsListPane";
import { CockpitHome } from "@/src/features/admin-dashboard/sections/CockpitHome";
import type { CockpitNav } from "@/src/features/admin-dashboard/hooks/useAdminDashboardData";
import { useEffect } from "react";

/**
 * The admin cockpit's content area. Navigation lives in the admin shell's sidebar, which owns `view`; the
 * dashboard reports how many submissions are waiting so the sidebar can show it.
 */
export default function WebAdminDashboard({ nav, onIncomingCount }: { nav?: CockpitNav; onIncomingCount?: (count: number) => void }) {
  const screen = useWebAdminDashboard(nav);
  const { incomingTotal } = screen;
  useEffect(() => {
    onIncomingCount?.(incomingTotal);
  }, [incomingTotal, onIncomingCount]);
  const {
    styles,
    view,
    colors,
    selected,
    isWideGrid,
    vinMatches,
    setVinCompareOpen,
    carouselPhotos,
    setCarouselIdx,
    setConditionInfoOpen,
    carouselIdx,
    vinCompareOpen,
    conditionInfoOpen,
  } = screen;
  return (
    <View style={styles.root}>
      {view === "home" ? (
        <CockpitHome screen={screen} />

      ) : view === "billing" ? (
        <View style={{ flex: 1 }}>
          {/* Admin billing = the new deposits / invoices / payments
              cockpit (Aug 2026). The historical BillingScreen still
              renders inside the dealer app for read-only usage stats. */}
          <AdminBillingCockpit />
        </View>
      ) : view === "dealers" ? (
        <View style={{ flex: 1 }}>
          <DealersScreen />
        </View>
      ) : view === "rewards" ? (
        <View style={{ flex: 1 }}>
          <AdminRewardsScreen />
        </View>
      ) : view === "ads" ? (
        <View style={{ flex: 1 }}>
          <AdminAdvertisingScreen />
        </View>
      ) : view === "catalogue" ? (
        <View style={{ flex: 1 }}>
          <AdminCatalogueScreen />
        </View>
      ) : view === "partner-api" ? (
        <View style={{ flex: 1 }}>
          <AdminPartnerApiScreen />
        </View>
      ) : (
      <View style={styles.body}>
        {/* Left: list */}
        <SubmissionsListPane screen={screen} />

        {/* Right: detail */}
        <View style={styles.rightPane}>
          {!selected ? (
            <View style={styles.detailEmpty}>
              <Ionicons name="car-outline" size={64} color={colors.textDisabled} />
              <Text style={styles.detailEmptyText}>Select a submission on the left</Text>
            </View>
          ) : (
            <ScrollView contentContainerStyle={styles.detailScroll}>
              {/* Batch B.5: 65/35 wrapper — on wide web the content splits
                  into a left column + sticky right rail. On narrow web +
                  native the wrapper collapses (undefined style) and the
                  layout falls back to the original single-column flow. */}
              <View style={isWideGrid ? styles.subDetailGrid : undefined}>
              <View style={isWideGrid ? styles.subDetailLeftCol : undefined}>
              <SubmissionOverview screen={screen} />
              <SubmissionConditionAndPhotos screen={screen} />

              <SubmissionAiAnalysis screen={screen} />

              <SubmissionVendorReports screen={screen} />

              <SubmissionCoversAndPricing screen={screen} />

              <SubmissionActions screen={screen} />
              </View>{/* /subDetailLeftCol */}

              {/* ================= RIGHT RAIL (wide web only) ================= */}
              {isWideGrid ? (
                <SubmissionRightRail screen={screen} />
              ) : null}

              </View>{/* /subDetailGrid */}
            </ScrollView>
          )}
        </View>
      </View>
      )}
      <PhotoCarousel
        photos={carouselPhotos}
        initialIndex={carouselIdx ?? 0}
        visible={carouselIdx !== null}
        onClose={() => setCarouselIdx(null)}
      />

      {/* VIN history compare — read-only side-by-side of the current
          submission and any previous submission that shares the VIN. */}
      <VinHistoryCompareModal
        visible={vinCompareOpen}
        onClose={() => setVinCompareOpen(false)}
        current={selected as any}
        matches={vinMatches}
      />

      {/* Update-Price modal — REQUIRES a rationale comment so every
          price change is properly audit-logged in price_history. */}
      <PriceUpdateModal screen={screen} />

      <ConditionRatingInfoModal
        visible={conditionInfoOpen}
        onClose={() => setConditionInfoOpen(false)}
      />
    </View>
  );
}

