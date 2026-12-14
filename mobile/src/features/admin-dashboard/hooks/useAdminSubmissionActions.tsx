import { sastDate } from "@/src/utils/sast";
import { apiFetch } from "@/src/api";
import { useDialog } from "@/src/components/feedback/dialog";
import { authGeneration } from "@/src/context/authGeneration";
import { toast } from "@/src/components/feedback/toast";
import type { useAdminDashboardData } from "@/src/features/admin-dashboard/hooks/useAdminDashboardData";

/** AI analysis, tyre estimates, deleting and the CSV export. A car is valued at its TransUnion trade value (#331). */
export function useAdminSubmissionActions(prev: ReturnType<typeof useAdminDashboardData>) {
  const dlg = useDialog(); // closed with the screen and on a session change
  const {
    counts,
    publicPendingCount,
    setSelectedId,
    selected,
    setSelected,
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
      setSelected({ ...selected, market_analysis: data });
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
      setSelected({ ...selected, tyre_estimate: data });
    } catch (e: any) {
      toast.error("Couldn't estimate the tyres", e);
    } finally {
      setEstimatingTyres(false);
    }
  };
  const handleDelete = async () => {
    if (!selected) return;
    const generation = authGeneration(); // the delete goes out under this session or not at all
    if (!(await dlg.confirm({ title: "Delete submission?", message: `Delete ${selected.reference ?? "this vehicle"}? Cannot be undone.`,
      confirmLabel: "Delete", destructive: true }))) return;
    setDeleting(true);
    try {
      await apiFetch(`/api/admin/submissions/${selected.id}`, { method: "DELETE", generation });
      setSelectedId(null);
      setSelected(null);
      toast.success("Submission deleted", "It is in the trash for now and can be restored from Governance.");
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
        "Status",
        "Price",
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
        s.status,
        s.price ?? "",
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
  };
  const pendingCount = counts.incoming;
  const pricedCount = counts.priced;
  const archivedCount = counts.archived;
  // Combined "Incoming" figure — dealer submissions + public-lead
  // submissions that are still Pending. Drives both the lighthouse
  // pulse and the big number rendered on the tile so admins never
  // miss a fresh submission from either channel.
  const incomingTotal = pendingCount + publicPendingCount;

  return {
    handleAnalyse,
    handleTyreEstimate,
    handleDelete,
    exportCsv,
    pendingCount,
    pricedCount,
    archivedCount,
    incomingTotal,
  };
}
