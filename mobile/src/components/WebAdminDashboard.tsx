import { View } from "react-native";
import { TradeAppLoading } from "@/src/components/brand/TradeAppLoading";
import { useWebAdminDashboard } from "@/src/features/admin-dashboard/useWebAdminDashboard";
import { Button, EmptyState, useAdminUi } from "@/src/features/admin-shell/ui";
import Car from "lucide-react-native/icons/car";
import { SubmissionsQueue } from "@/src/features/admin-dashboard/sections/SubmissionsQueue";
import { Overview } from "@/src/features/admin-overview/Overview";
import type { CockpitNav } from "@/src/features/admin-dashboard/hooks/useAdminDashboardData";
import { useEffect } from "react";
import { useFeatures } from "@/src/utils/features";
import { deferScreen } from "@/src/features/admin-shell/deferScreen";

// Load each admin panel only when selected. Keep the overview and queue on the initial path.
const AdminRewardsScreen = deferScreen(() => import("@/src/components/AdminRewardsScreen").then(module => module.default));
const AdminAdvertisingScreen = deferScreen(() => import("@/src/components/AdminAdvertisingScreen").then(module => module.default));
const AdminPartnerApiScreen = deferScreen(() => import("@/src/components/AdminPartnerApiScreen").then(module => module.default));
const AdminCatalogueScreen = deferScreen(() => import("@/src/components/AdminCatalogueScreen").then(module => module.default));
const AdminAiScreen = deferScreen(() => import("@/src/features/admin-ai/AdminAiScreen").then(module => module.default));
const AdminAvaScreen = deferScreen(() => import("@/src/features/admin-ava/AdminAvaScreen").then(module => module.default));
const AdminUsersScreen = deferScreen(() => import("@/src/features/admin-users/AdminUsersScreen").then(module => module.default));
const AdminRatingScreen = deferScreen(() => import("@/src/features/admin-rating/AdminRatingScreen").then(module => module.default));
const AdminBillingScreen = deferScreen(() => import("@/src/features/admin-billing/AdminBillingScreen").then(module => module.default));
const AdminNotificationsScreen = deferScreen(() => import("@/src/features/admin-notifications/AdminNotificationsScreen").then(module => module.default));
const SecretsRegisterScreen = deferScreen(() => import("@/src/features/admin-secrets/SecretsRegisterScreen").then(module => module.default));
const CarPage = deferScreen(() => import("@/src/features/admin-dashboard/sections/car/CarPage").then(module => module.CarPage));
const ReconReview = deferScreen(() => import("@/src/features/admin-recon/ReconReview").then(module => module.default));

/**
 * The admin cockpit's content area. Navigation lives in the admin shell's sidebar, which owns `view`; the
 * dashboard reports how many cars need attention so the sidebar can show it (#1126).
 */
export default function WebAdminDashboard({ nav, onAttentionCount }: { nav?: CockpitNav; onAttentionCount?: (count: number) => void }) {
  const screen = useWebAdminDashboard(nav);
  const { c } = useAdminUi();
  const { rewards: rewardsOn } = useFeatures();
  const { attentionCount } = screen;
  useEffect(() => {
    onAttentionCount?.(attentionCount);
  }, [attentionCount, onAttentionCount]);
  const { view, selected, selectedId, setSelectedId } = screen;
  const pane = { flex: 1, backgroundColor: c.bg };
  return (
    <View style={pane}>
      {view === "home" || (view === "rewards" && !rewardsOn) ? ( // no Rewards view while the module is off (#440)
        <Overview screen={screen} />

      ) : view === "recon-review" ? (
        <ReconReview />
      ) : view === "dealers" ? (
        <View style={{ flex: 1 }}>
          <AdminUsersScreen address={nav?.setPerson ? { person: nav.person ?? null, open: nav.setPerson } : undefined} />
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
      ) : view === "ava" ? (
        <AdminAvaScreen />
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
      ) : selectedId ? (
        // An open car takes the whole page (#1126); its breadcrumb returns to the list.
        <View style={pane}>
          {screen.selectionLoading ? (
            <TradeAppLoading size="large" accessibilityLabel="Loading vehicle" style={{ flex: 1 }} />
          ) : !selected ? (
            <EmptyState icon={Car} title="Vehicle unavailable" detail="Go back to the list, or reopen this car to try again."
              action={<Button label="Back to submissions" onPress={() => setSelectedId(null)} />} />
          ) : (
            <CarPage screen={screen} />
          )}
        </View>
      ) : (
        <SubmissionsQueue screen={screen} />
      )}
    </View>
  );
}
