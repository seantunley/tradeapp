import type { MtdStats } from "@/src/features/admin-dashboard/cockpitTypes";
import { useCallback, useState } from "react";
import { useLoadOnOpen } from "@/src/hooks/useLoadOnOpen";
import { apiFetch } from "@/src/api";
import type { useAdminDashboardData } from "@/src/features/admin-dashboard/hooks/useAdminDashboardData";
import type { useAdminSubmissionActions } from "@/src/features/admin-dashboard/hooks/useAdminSubmissionActions";

/** The Overview's month-to-date figures, read when the Overview opens and on Refresh. */
export function useAdminDashboardStats(prev: ReturnType<typeof useAdminDashboardData> & ReturnType<typeof useAdminSubmissionActions>) {
  const { view } = prev;
  const [mtd, setMtd] = useState<MtdStats | null>(null);
  const [mtdRefreshing, setMtdLoading] = useState(false);
  const mtdRequest = useCallback(
    async () => (view === "home" ? ((await apiFetch("/api/admin/stats/home-mtd")) as MtdStats) : undefined), [view]);
  const [mtdError, setMtdError] = useState(false);
  const applyMtd = useCallback((d: MtdStats | undefined) => {
    if (d) { setMtd(d); setMtdError(false); }
  }, []);
  const mtdOpening = useLoadOnOpen(mtdRequest, { apply: applyMtd, fail: () => setMtdError(true) });
  const loadMtd = useCallback(async () => {
    setMtdLoading(true);
    try {
      applyMtd((await apiFetch("/api/admin/stats/home-mtd")) as MtdStats);
    } catch {
      setMtdError(true);
    } finally {
      setMtdLoading(false);
    }
  }, [applyMtd]);
  const mtdLoading = mtdRefreshing || (mtdOpening && view === "home");

  return { mtd, mtdError, mtdLoading, loadMtd };
}
