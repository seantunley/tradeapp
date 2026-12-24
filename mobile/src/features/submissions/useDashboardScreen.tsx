
import { useSubmissionsData } from "@/src/features/submissions/hooks/useSubmissionsData";
import { useSubmissionRow } from "@/src/features/submissions/hooks/useSubmissionRow";
import { useSubmissionsGrid } from "@/src/features/submissions/hooks/useSubmissionsGrid";

/** State, data loading and handlers of the DashboardScreen screen, returned as one view model. */
export function useDashboardScreen() {
  const s1 = useSubmissionsData();
  return { ...s1, ...useSubmissionRow(s1), ...useSubmissionsGrid(s1) };
}

export type DashboardScreenVM = ReturnType<typeof useDashboardScreen>;
