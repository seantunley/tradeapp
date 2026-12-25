import { sastDate } from "@/src/utils/sast";
import { apiFetch } from "@/src/api";
import { useDialog } from "@/src/components/feedback/dialog";
import { authGeneration } from "@/src/context/authGeneration";
import { toast } from "@/src/components/feedback/toast";
import type { useAdminDashboardData } from "@/src/features/admin-dashboard/hooks/useAdminDashboardData";
import { QUEUE_TABS, QUEUE_WINDOW, currentTrade, outcomeBadge } from "@/src/features/admin-dashboard/queue";

/** AI analysis, tyre estimates, deleting and the CSV export. A car is valued at its TransUnion trade value (#331). */
export function useAdminSubmissionActions(prev: ReturnType<typeof useAdminDashboardData>) {
  const dlg = useDialog(); // closed with the screen and on a session change
  const {
    counts,
    countsTruncated,
    setSelectedId,
    selected,
    patchSelected,
    setAnalysing,
    setEstimatingTyres,
    setDeleting,
    loadList,
    exportRows,
  } = prev;
  const handleAnalyse = async () => {
    if (!selected) return;
    setAnalysing(true);
    try {
      const data = await apiFetch(`/api/submissions/${selected.id}/market-analysis`, {
        method: "POST",
      });
      patchSelected(selected.id, { market_analysis: data });
    } catch (e: any) {
      toast.error("Couldn't run the market analysis", e);
    } finally {
      setAnalysing(false);
    }
  };
  const handleTyreEstimate = async () => {
    if (!selected) return;
    setEstimatingTyres(true);
    try {
      const data = await apiFetch(`/api/submissions/${selected.id}/tyre-estimate`, {
        method: "POST",
      });
      patchSelected(selected.id, { tyre_estimate: data });
    } catch (e: any) {
      toast.error("Couldn't estimate the tyres", e);
    } finally {
      setEstimatingTyres(false);
    }
  };
  const handleDelete = async () => {
    if (!selected) return;
    const generation = authGeneration(); // the delete goes out under this session or not at all
    if (!(await dlg.confirm({ title: "Delete submission?", message: `${selected.reference ?? "This vehicle"} moves to the trash. It can be restored from Audit and logs.`,
      confirmLabel: "Delete", destructive: true }))) return;
    setDeleting(true);
    try {
      await apiFetch(`/api/admin/submissions/${selected.id}`, { method: "DELETE", generation });
      setSelectedId((open) => (open === selected.id ? null : open)); // a car opened since then stays open
      toast.success("Submission deleted", "It is in the trash and can be restored from Audit and logs.");
      loadList();
    } catch (e: any) {
      toast.error("Couldn't delete the submission", e);
    } finally {
      setDeleting(false);
    }
  };
  const exportCsv = async () => {
    const generation = authGeneration();
    let filtered;
    try {
      filtered = await exportRows(generation);
      if (generation !== authGeneration()) return;
    } catch (e) {
      if (generation === authGeneration()) toast.error("Couldn't export the submissions", e);
      return;
    }
    const rows = [
      [
        "Reference",
        "State",
        "Outcome",
        "TransUnion trade",
        "Covers",
        "Highest cover",
        "Year",
        "Make",
        "Model",
        "Derivative",
        "Mileage",
        "Colour",
        "Condition",
        "Dealer",
        "Company",
        "Submitted",
      ],
      ...filtered.map((s) => [
        s.reference ?? "",
        QUEUE_TABS.find((t) => t.value === s.state)?.label ?? "",
        outcomeBadge(s).label,
        currentTrade(s) ?? "",
        s.cover_count ?? 0,
        s.top_cover_zar ?? s.highest_cover_zar ?? "",
        s.year,
        s.make_name,
        s.model_name,
        s.derivative_name,
        s.mileage,
        s.colour,
        s.condition,
        s.dealer_name ?? "",
        s.company_name ?? "",
        s.created_at,
      ]),
    ];
    const csv = rows
      .map((r) => r.map((cell) => {
        const value = String(cell ?? "");
        const safe = typeof cell === "string" && /^\s*[=+\-@\t\r]/.test(value) ? "'" + value : value;
        return `"${safe.replace(/"/g, '""')}"`;
      }).join(","))
      .join("\n");
    // @ts-ignore - web-only
    const blob = new Blob([csv], { type: "text/csv" });
    // @ts-ignore
    const url = URL.createObjectURL(blob);
    // @ts-ignore
    const a = document.createElement("a");
    a.href = url;
    a.download = `tradeapp-submissions-${sastDate(new Date())}.csv`;
    a.click();
    // @ts-ignore
    URL.revokeObjectURL(url);
    // The export reads the same window as the counts (#1126 review): say so when older cars were left out.
    if (countsTruncated) toast.info("CSV saved", `It covers ${QUEUE_WINDOW} only.`);
  };
  // The sidebar's badge on Submissions: cars that need the admin (#1126), never a pricing queue (#331).
  const attentionCount = counts.attention;

  return {
    handleAnalyse,
    handleTyreEstimate,
    handleDelete,
    exportCsv,
    attentionCount,
  };
}
