
import { useAdminDashboardData, type CockpitNav } from "@/src/features/admin-dashboard/hooks/useAdminDashboardData";
import { useAdminSubmissionActions } from "@/src/features/admin-dashboard/hooks/useAdminSubmissionActions";
import { useAdminDashboardStats } from "@/src/features/admin-dashboard/hooks/useAdminDashboardStats";

/** State, data loading and handlers of the WebAdminDashboard screen, returned as one view model. */
export function useWebAdminDashboard(nav?: CockpitNav) {
  const s1 = useAdminDashboardData(nav);
  const s2 = { ...s1, ...useAdminSubmissionActions(s1) };
  const s3 = { ...s2, ...useAdminDashboardStats(s2) };
  return s3;
}

export type WebAdminDashboardVM = ReturnType<typeof useWebAdminDashboard>;
