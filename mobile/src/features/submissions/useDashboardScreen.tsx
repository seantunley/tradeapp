
import { useSubmissionsData } from "@/src/features/submissions/hooks/useSubmissionsData";
import { useSubmissionRow } from "@/src/features/submissions/hooks/useSubmissionRow";
import { useSubmissionsGridAndDesk } from "@/src/features/submissions/hooks/useSubmissionsGridAndDesk";

/** State, data loading and handlers of the DashboardScreen screen, returned as one view model. */
export function useDashboardScreen() {
  const s1 = useSubmissionsData();
  const s2 = { ...s1, ...useSubmissionRow(s1) };
  const s3 = { ...s2, ...useSubmissionsGridAndDesk(s2) };
  return s3;
}

export type DashboardScreenVM = ReturnType<typeof useDashboardScreen>;
