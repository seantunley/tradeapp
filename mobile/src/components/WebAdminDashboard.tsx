import { TouchableOpacity } from "@/src/components/HapticButtons";
import { View, Text, ScrollView, Image, TextInput, Modal, Pressable, Animated } from "react-native";
import { TradeAppLoading } from "@/src/components/brand/TradeAppLoading";
import { Ionicons } from "@expo/vector-icons";
import { spacing, radius, fonts, BRAND } from "@/src/theme";
import { decodeLicenseDisk } from "@/src/utils/licenseDisk";
import { buildWhatsappUrl, buildDealerMessage } from "@/src/utils/whatsapp";
import FlatfileUploader from "@/src/components/admin/FlatfileUploader";
import AdminRewardsScreen from "@/src/components/AdminRewardsScreen";
import AdminAdvertisingScreen from "@/src/components/AdminAdvertisingScreen";
import AdminPartnerApiScreen from "@/src/components/AdminPartnerApiScreen";
import AdminCatalogueScreen from "@/src/components/AdminCatalogueScreen";
import AdminAiScreen from "@/src/features/admin-ai/AdminAiScreen";
import AdminUsersScreen from "@/src/features/admin-users/AdminUsersScreen";
import AdminRatingScreen from "@/src/features/admin-rating/AdminRatingScreen";
import AdminBillingScreen from "@/src/features/admin-billing/AdminBillingScreen";
import AdminNotificationsScreen from "@/src/features/admin-notifications/AdminNotificationsScreen";
import SecretsRegisterScreen from "@/src/features/admin-secrets/SecretsRegisterScreen";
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
import { SubmissionRightRail } from "@/src/features/admin-dashboard/sections/SubmissionRightRail";
import { SubmissionActions } from "@/src/features/admin-dashboard/sections/SubmissionActions";
import { SubmissionCoversAndPricing } from "@/src/features/admin-dashboard/sections/SubmissionCoversAndPricing";
import { SubmissionVendorReports } from "@/src/features/admin-dashboard/sections/SubmissionVendorReports";
import { SubmissionAiAnalysis } from "@/src/features/admin-dashboard/sections/SubmissionAiAnalysis";
import { SubmissionConditionAndPhotos } from "@/src/features/admin-dashboard/sections/SubmissionConditionAndPhotos";
import { SubmissionOverview } from "@/src/features/admin-dashboard/sections/SubmissionOverview";
import { SubmissionDetail } from "@/src/features/admin-dashboard/sections/SubmissionDetail";
import { EmptyState } from "@/src/features/admin-shell/ui";
import Car from "lucide-react-native/icons/car";
import { SubmissionsListPane } from "@/src/features/admin-dashboard/sections/SubmissionsListPane";
import { Overview } from "@/src/features/admin-overview/Overview";
import type { CockpitNav } from "@/src/features/admin-dashboard/hooks/useAdminDashboardData";
import { useEffect } from "react";
import { useFeatures } from "@/src/utils/features";

/**
 * The admin cockpit's content area. Navigation lives in the admin shell's sidebar, which owns `view`; the
 * dashboard reports how many submissions are waiting so the sidebar can show it.
 */
export default function WebAdminDashboard({ nav, onIncomingCount }: { nav?: CockpitNav; onIncomingCount?: (count: number) => void }) {
  const screen = useWebAdminDashboard(nav);
  const { rewards: rewardsOn } = useFeatures();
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
      {view === "home" || (view === "rewards" && !rewardsOn) ? ( // no Rewards view while the module is off (#440)
        <Overview screen={screen} />

      ) : view === "dealers" ? (
        <View style={{ flex: 1 }}>
          <AdminUsersScreen />
        </View>
      ) : view === "rating" ? (
        <View style={{ flex: 1 }}>
          <AdminRatingScreen />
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
      ) : view === "ai" ? (
        <View style={{ flex: 1 }}>
          <AdminAiScreen />
        </View>
      ) : view === "billing" ? (
        <View style={{ flex: 1 }}>
          <AdminBillingScreen />
        </View>
      ) : view === "notifications" ? (
        <View style={{ flex: 1 }}>
          <AdminNotificationsScreen />
        </View>
      ) : view === "secrets" ? (
        <View style={{ flex: 1 }}>
          <SecretsRegisterScreen />
        </View>
      ) : (
      <View style={styles.body}>
        {/* Left: list */}
        <SubmissionsListPane screen={screen} />

        {/* Right: the open submission */}
        <View style={styles.rightPane}>
          {screen.selectionLoading ? (
            <TradeAppLoading size="large" accessibilityLabel="Loading vehicle" style={{ flex: 1 }} />
          ) : !selected && screen.selectedId ? (
            <EmptyState icon={Car} title="Vehicle unavailable" detail="Choose another vehicle or reopen this one to try again." />
          ) : !selected ? (
            <EmptyState icon={Car} title="Select a submission" detail="Pick one from the list to see the car, its reports and the price panel." />
          ) : (
            <SubmissionDetail screen={screen} />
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

      <ConditionRatingInfoModal
        visible={conditionInfoOpen}
        onClose={() => setConditionInfoOpen(false)}
      />
    </View>
  );
}

