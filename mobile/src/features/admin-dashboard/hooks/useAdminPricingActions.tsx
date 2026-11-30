import { apiFetch } from "@/src/api";
import { formatMoneyInput, parseRand } from "@/src/utils/format";
import type { useAdminDashboardData } from "@/src/features/admin-dashboard/hooks/useAdminDashboardData";

/** Pricing, updating and declining offers, AI analysis, tyre estimates and deleting. */
export function useAdminPricingActions(prev: ReturnType<typeof useAdminDashboardData>) {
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
      alert("Enter a valid price");
      return;
    }
    setPriceSubmitting(true);
    try {
      await apiFetch(`/api/admin/submissions/${selected.id}/price`, {
        method: "POST",
        body: JSON.stringify({ price, notes: notesInput.trim() || null }),
      });
      await loadList();
      await loadSelected();
    } catch (e: any) {
      alert(e.message);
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
      alert("Enter a valid new price.");
      return;
    }
    const comment = priceUpdateComment.trim();
    if (comment.length < 3) {
      alert("Please add a reason (at least 3 characters) for the price change.");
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
      await loadList();
      await loadSelected();
    } catch (e: any) {
      alert(e.message || "Could not update price.");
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
      alert(e.message);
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
      alert(e.message);
    } finally {
      setEstimatingTyres(false);
    }
  };
  const handleDelete = async () => {
    if (!selected) return;
    if (!confirm(`Delete ${selected.reference ?? "this vehicle"}? Cannot be undone.`)) return;
    setDeleting(true);
    try {
      await apiFetch(`/api/admin/submissions/${selected.id}`, { method: "DELETE" });
      setSelectedId(null);
      setSelected(null);
      await loadList();
    } catch (e: any) {
      alert(e.message);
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
