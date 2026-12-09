import { TouchableOpacity } from "@/src/components/HapticButtons";
import { View, Text, ActivityIndicator, ScrollView, Image, TextInput, Modal, Pressable, Animated } from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { spacing, radius, fonts, BRAND } from "@/src/theme";
import { decodeLicenseDisk } from "@/src/utils/licenseDisk";
import { buildWhatsappUrl, buildDealerMessage } from "@/src/utils/whatsapp";
import FlatfileUploader from "@/src/components/admin/FlatfileUploader";
import DealersScreen from "@/src/features/admin-dealers/AdminDealersScreen";
import AdminRewardsScreen from "@/src/components/AdminRewardsScreen";
import AdminAdvertisingScreen from "@/src/components/AdminAdvertisingScreen";
import AdminPartnerApiScreen from "@/src/components/AdminPartnerApiScreen";
import AdminCatalogueScreen from "@/src/components/AdminCatalogueScreen";
import AdminAiScreen from "@/src/features/admin-ai/AdminAiScreen";
import AdminUsersScreen from "@/src/features/admin-users/AdminUsersScreen";
import AdminRatingScreen from "@/src/features/admin-rating/AdminRatingScreen";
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
import { useSessionOwnerPreview, useReadScope } from "@/src/redesign/useSessionLists";
import { useScreenPerformance } from "@/src/utils/useScreenPerformance";

/**
 * The admin cockpit's content area. Navigation lives in the admin shell's sidebar, which owns `view`; the
 * dashboard reports how many submissions are waiting so the sidebar can show it.
 */
export default function WebAdminDashboard({ nav, onIncomingCount }: { nav?: CockpitNav; onIncomingCount?: (count: number) => void }) {
  const { scope } = useReadScope();
  return <ScopedAdminDashboard key={scope} nav={nav} onIncomingCount={onIncomingCount} />;
}
function ScopedAdminDashboard({ nav, onIncomingCount }: { nav?: CockpitNav; onIncomingCount?: (count: number) => void }) {
  const screen = useWebAdminDashboard(nav);
  useScreenPerformance("vehicle", screen.view === "submissions" && !!screen.selected, !!screen.detailError);
  const { rewards: rewardsOn } = useFeatures();
  const preview = useSessionOwnerPreview(screen.view === "submissions" ? screen.selectedId : null);
  const identity = screen.detailError ? null : preview.snapshot?.value.submission;
  const { invalidate: invalidatePreview } = preview;
  useEffect(() => { if (screen.detailError) invalidatePreview(); }, [screen.detailError, invalidatePreview]);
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
          <DealersScreen />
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
      ) : view === "users" ? (
        <View style={{ flex: 1 }}>
          <AdminUsersScreen />
        </View>
      ) : (
      <View style={styles.body}>
        {/* Left: list */}
        <SubmissionsListPane screen={screen} />

        {/* Right: the open submission */}
        <View style={styles.rightPane}>
          {!selected ? (
            screen.detailLoading ? <View accessibilityLiveRegion="polite" style={{ padding: 24 }}><Text style={{ color: colors.text }}>{identity ? [identity.year_registered ?? identity.year_of_production, identity.make_name, identity.model_name].filter(Boolean).join(" ") || "Vehicle" : "Vehicle"}</Text><Text style={{ color: colors.text }}>Checking vehicle details…</Text></View> :
            screen.detailError ? <View style={{ padding: 24, gap: 12 }}><Text accessibilityLiveRegion="polite" style={{ color: colors.text }}>{screen.detailError}</Text><Pressable accessibilityRole="button" onPress={screen.loadSelected}><Text style={{ color: colors.text }}>Retry</Text></Pressable></View> :
            <EmptyState icon={Car} title="Select a submission" detail="Pick one from the list to see the car, its reports and the price panel." />
          ) : (
            <View style={{ flex: 1 }} key={selected.id}>
              {screen.detailError || screen.detailOptionalFailed ? <Text accessibilityLiveRegion="polite" style={{ padding: 12, color: colors.text }}>{screen.detailError ?? "Some optional vehicle details could not be loaded."}</Text> : null}
              <SubmissionDetail screen={screen} />
            </View>
          )}
        </View>
      </View>
      )}
      <PhotoCarousel
        submissionId={selected?.id}
        photos={carouselPhotos}
        initialIndex={carouselIdx ?? 0}
        visible={!!selected && carouselIdx !== null}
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

