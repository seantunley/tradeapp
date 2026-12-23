import { useCallback, useMemo, useState } from "react";
import { Platform } from "react-native";
import { toast } from "@/src/components/feedback/toast";
import type { ReportOrder } from "@/src/types/vehicle";
import { evaluateResubmitState, buildResubmitConfirmMessage } from "@/src/components/vehicle/EditResubmitCard";
import { apiFetch } from "@/src/api";
import { openGuardedPdf } from "@/src/utils/guardedPdf";
import { confirmAsync } from "@/src/utils/vehicle-detail";
import type { useVehicleCore } from "@/src/features/vehicle/hooks/useVehicleCore";
import type { useVehicleIdentity } from "@/src/features/vehicle/hooks/useVehicleIdentity";
import type { useVehicleDeal } from "@/src/features/vehicle/hooks/useVehicleDeal";
import type { useVehicleData } from "@/src/features/vehicle/hooks/useVehicleData";
import type { useVehicleActions } from "@/src/features/vehicle/hooks/useVehicleActions";

/** Ordering reports, the valuation and reconditioning PDFs, resubmitting and deleting. */
export function useVehicleDocuments(prev: ReturnType<typeof useVehicleCore> & ReturnType<typeof useVehicleIdentity> & ReturnType<typeof useVehicleDeal> & ReturnType<typeof useVehicleData> & ReturnType<typeof useVehicleActions>) {
  const {
    colors,
    id,
    router,
    sub,
    setSub,
    setDeleting,
    setOrderingReportType,
    confirmReport,
    setConfirmReport,
    setDownloadingPdf,
    fetchKredoHistory,
    orderCartrust,
  } = prev;
  const orderedReportTypes = useMemo(
    () => new Set((sub?.report_orders || []).map((r) => r.type)),
    [sub?.report_orders]
  );
  const submitReportOrder = async () => {
    if (!sub || !confirmReport) return;
    // Kredo CarTrust has its own async flow — route through orderCartrust()
    // instead of the standard /reports POST.
    if ((confirmReport.type as string) === "kredo_cartrust") {
      setConfirmReport(null);
      await orderCartrust();
      return;
    }
    // Kredo VIN accident / claim history — uses a dedicated live-lookup
    // endpoint (POST /kredo/vin-history) instead of the standard reports
    // POST. `fetchKredoHistory(true)` runs a fresh Kredo call, writes the
    // report row into `report_orders`, and updates the cache. We then
    // refetch the submission so `sub.report_orders` includes the new row
    // and the card flips from "Order" to "View" instantly.
    if (confirmReport.type === "kredo_vin_history") {
      setConfirmReport(null);
      setOrderingReportType("kredo_vin_history");
      try {
        await fetchKredoHistory(true);
        // Refetch submission so the unified report list shows the new row.
        try {
          const fresh = await apiFetch(`/api/submissions/${id}`);
          setSub(fresh.submission ?? fresh);
        } catch { /* silent-ok: apiFetch reports a failed request; pull to refresh loads it again */ }
      } finally {
        setOrderingReportType(null);
      }
      return;
    }
    setOrderingReportType(confirmReport.type);
    try {
      const res = await apiFetch(`/api/submissions/${id}/reports`, {
        method: "POST",
        body: JSON.stringify({ type: confirmReport.type }),
      });
      setSub({
        ...sub,
        report_orders: [res.order, ...(sub.report_orders || [])],
      });
      setConfirmReport(null);
      toast.success("Report Ordered", `${confirmReport.name} has been ordered. Results will populate once the provider responds.`);
    } catch (e: any) {
      // 404 means the vendor reported "no data for this VIN" (not our
      // fault, not a system error). Show a soft "no data
      // available" info alert instead of a red "Order failed" — this is
      // very common for grey-imports and brand-new models.
      if (e?.status === 404) {
        toast.error("No factory data available", e, "The vehicle spec provider has no data on file for this VIN yet. " +
            "Not all models are in their dataset — please try again in a few weeks.");
      } else {
        toast.error("Couldn't order the report", e);
      }
    } finally {
      setOrderingReportType(null);
    }
  };
  // Straight from the press, as handleOpenReportPdf below: on the web the tab is taken before anything is read, a
  // blocked tab is said, and a refusal is in plain words (#1499). A phone that can't show it gets the file to share.
  const openDocument = async (file: string, name: string, title: string, failed: string) => {
    if (!sub) return;
    const path = `/api/submissions/${sub.id}/${file}`;
    const filename = `${name}_${sub.reference || sub.id}.pdf`;
    try {
      try {
        await openGuardedPdf(path, filename, "view", { browser: { controlsColor: colors.text, toolbarColor: colors.paper } });
      } catch (e) {
        if (Platform.OS === "web") throw e;
        await openGuardedPdf(path, filename, "download", { title });
      }
    } catch (e) {
      toast.error(failed, e);
    }
  };
  const handleDownloadPdf = async () => {
    setDownloadingPdf(true);
    await openDocument("valuation.pdf", "TradeAPP_Trust_Report", "Trust Report", "Couldn't open the Trust Report");
    setDownloadingPdf(false);
  };
  const [downloadingRecon, setDownloadingRecon] = useState(false);
  const handleDownloadReconditioningPdf = async () => {
    setDownloadingRecon(true);
    await openDocument("reconditioning.pdf", "reconditioning", "Reconditioning Sheet", "Couldn't open the reconditioning sheet");
    setDownloadingRecon(false);
  };
  // -------------------------------------------------------------------------
  // Submission refresh — used after any mutation that may have changed
  // server-side state (deal outcome, etc.) so the local snapshot stays
  // in sync without a full navigation round-trip.
  // -------------------------------------------------------------------------
  const refreshSubmission = useCallback(async () => {
    if (!id) return;
    try {
      const fresh = await apiFetch(`/api/submissions/${id}`);
      // The submissions endpoint returns { submission: {...}, … }
      setSub((fresh as any)?.submission ?? (fresh as any));
    } catch { /* silent-ok: apiFetch reports a failed request; pull to refresh loads it again */ }
  }, [id]);
  // Edit & Re-submit — retracts the priced valuation and opens the
  // Submit form pre-populated with the current data. Extra state-aware
  // confirmation copy warns when the vehicle has a set deal outcome so
  // the dealer knows about the side-effects. The Stock-list awareness
  // that used to live here was retired alongside the Stock module in
  // Feb 2027 — the backend atomically un-transfers non-sold stock on
  // retract so no extra client warning is needed. See
  // `EditResubmitCard.evaluateResubmitState`.
  const handleEditResubmit = useCallback(async () => {
    if (!sub) return;
    const state = evaluateResubmitState(sub);
    if (!state.canResubmit) {
      toast.warning("Not available", state.disabledReason || "This valuation cannot be re-submitted right now.");
      return;
    }
    const message = buildResubmitConfirmMessage(sub, state);
    const proceed = await confirmAsync("Edit & Re-submit?", message, "Retract & Edit");
    if (!proceed) return;
    router.push(`/(app)/submit?resubmit_from=${sub.id}` as any);
  }, [sub, router]);
  // Straight from the press: on the web the shared delivery takes its tab before anything is read, so the browser
  // allows it, and says so when it doesn't. An account on hold gets the server's own words (#1499).
  const handleOpenReportPdf = async (reportType: ReportOrder["type"]) => {
    if (!sub) return;
    try {
      await openGuardedPdf(`/api/submissions/${sub.id}/reports/${reportType}.pdf`, `Report_${sub.reference || sub.id}.pdf`, "view",
        { browser: { controlsColor: colors.text, toolbarColor: colors.paper } });
    } catch (e: any) {
      toast.error("Couldn't open the report PDF", e);
    }
  };
  const handleDelete = async () => {
    if (!sub) return;
    const ok = await confirmAsync(
      "Delete Vehicle",
      `Permanently remove ${sub.reference ?? "this valuation"}? This cannot be undone.`,
      "Delete",
    );
    if (!ok) return;
    setDeleting(true);
    try {
      await apiFetch(`/api/admin/submissions/${id}`, { method: "DELETE" });
      router.back();
    } catch (e: any) {
      toast.error("Couldn't delete the valuation", e);
    } finally {
      setDeleting(false);
    }
  };

  return {
    orderedReportTypes,
    submitReportOrder,
    handleDownloadPdf,
    downloadingRecon,
    setDownloadingRecon,
    handleDownloadReconditioningPdf,
    refreshSubmission,
    handleEditResubmit,
    handleOpenReportPdf,
    handleDelete,
  };
}
