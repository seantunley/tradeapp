import { apiFetch } from "@/src/api";
import { useDialog } from "@/src/components/feedback/dialog";
import { authGeneration } from "@/src/context/authGeneration";
import { toast } from "@/src/components/feedback/toast";
import { formatMoneyInput, parseRand } from "@/src/utils/format";
import type { useAdminDashboardData } from "@/src/features/admin-dashboard/hooks/useAdminDashboardData";

/** Pricing, updating and declining offers, AI analysis, tyre estimates and deleting. */
export function useAdminPricingActions(prev: ReturnType<typeof useAdminDashboardData>) {
  const dlg = useDialog(); // closed with the screen and on a session change
  const {
    counts,
    publicPendingCount,
    setSelectedId,
    selected,
    setSelected,
    priceInput,
    notesInput,
    setPriceSubmitting,
    setPriceUpdateOpen,
    priceUpdateInput,
    setPriceUpdateInput,
    priceUpdateComment,
    setPriceUpdateComment,
    priceUpdateNotes,
    setPriceUpdateNotes,
    setAnalysing,
    setEstimatingTyres,
    setDeleting,
    loadList,
    loadSelected,
    filtered,
  } = prev;
  const handlePrice = async () => {
    if (!selected) return;
    const price = parseRand(priceInput) ?? NaN;
    if (isNaN(price) || price <= 0) {
      toast.warning("Enter a valid price", "The price must be a number above R0.");
      return;
    }
    setPriceSubmitting(true);
    try {
      await apiFetch(`/api/admin/submissions/${selected.id}/price`, {
        method: "POST",
        body: JSON.stringify({ price, notes: notesInput.trim() || null }),
      });
      toast.success("Price sent", `R${Number(price).toLocaleString("en-ZA")} is now the offer on ${selected.reference || "this vehicle"}.`);
      await loadList();
      await loadSelected();
    } catch (e: any) {
      toast.error("Couldn't save the price", e);
    } finally {
      setPriceSubmitting(false);
    }
  };
  // Open the "Update Price" modal. Seeds it with the current price and
  // notes so the admin only has to change what actually differs. The
  // comment field starts empty and is mandatory — enforced both here
  // and on the backend.
  const openPriceUpdate = () => {
    if (!selected) return;
    setPriceUpdateInput(
      selected.price != null
        ? formatMoneyInput(String(selected.price))
        : "",
    );
    setPriceUpdateNotes(selected.price_notes || "");
    setPriceUpdateComment("");
    setPriceUpdateOpen(true);
  };
  const handlePriceUpdate = async () => {
    if (!selected) return;
    const price = parseRand(priceUpdateInput) ?? NaN;
    if (isNaN(price) || price <= 0) {
      toast.warning("Enter a valid new price", "The price must be a number above R0.");
      return;
    }
    const comment = priceUpdateComment.trim();
    if (comment.length < 3) {
      toast.warning("Reason required", "Add a reason of at least 3 characters: it is logged in the price history.");
      return;
    }
    setPriceSubmitting(true);
    try {
      await apiFetch(`/api/admin/submissions/${selected.id}/price`, {
        method: "POST",
        body: JSON.stringify({
          price,
          notes: priceUpdateNotes.trim() || null,
          change_comment: comment,
        }),
      });
      setPriceUpdateOpen(false);
      toast.success("Price updated", "The new offer and your reason are in the price history.");
      await loadList();
      await loadSelected();
    } catch (e: any) {
      toast.error("Couldn't update the price", e);
    } finally {
      setPriceSubmitting(false);
    }
  };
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
      await loadList();
    } catch (e: any) {
      toast.error("Couldn't delete the submission", e);
    } finally {
      setDeleting(false);
    }
  };
  const exportCsv = () => {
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
      .map((r) => r.map((cell) => `"${String(cell).replace(/"/g, '""')}"`).join(","))
      .join("\n");
    // @ts-ignore - web-only
    const blob = new Blob([csv], { type: "text/csv" });
    // @ts-ignore
    const url = URL.createObjectURL(blob);
    // @ts-ignore
    const a = document.createElement("a");
    a.href = url;
    a.download = `tradeapp-submissions-${new Date().toISOString().split("T")[0]}.csv`;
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
    handlePrice,
    openPriceUpdate,
    handlePriceUpdate,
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
