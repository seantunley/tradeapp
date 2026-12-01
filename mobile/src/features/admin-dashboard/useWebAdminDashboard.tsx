
import { useAdminDashboardData, type CockpitNav } from "@/src/features/admin-dashboard/hooks/useAdminDashboardData";
import { useAdminPricingActions } from "@/src/features/admin-dashboard/hooks/useAdminPricingActions";
import { useAdminDashboardStats } from "@/src/features/admin-dashboard/hooks/useAdminDashboardStats";

/** State, data loading and handlers of the WebAdminDashboard screen, returned as one view model. */
export function useWebAdminDashboard(nav?: CockpitNav) {
  const s1 = useAdminDashboardData(nav);
  const s2 = { ...s1, ...useAdminPricingActions(s1) };
  const s3 = { ...s2, ...useAdminDashboardStats(s2) };
  return s3;
}

export type WebAdminDashboardVM = ReturnType<typeof useWebAdminDashboard>;
