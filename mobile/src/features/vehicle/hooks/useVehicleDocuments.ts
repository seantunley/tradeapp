import { useCallback, useMemo, useState } from "react";
import { Platform, Alert } from "react-native";
import * as WebBrowser from "expo-web-browser";
import * as FileSystem from "expo-file-system/legacy";
import * as Sharing from "expo-sharing";
import type { ReportOrder } from "@/src/types/vehicle";
import { evaluateResubmitState, buildResubmitConfirmMessage } from "@/src/components/vehicle/EditResubmitCard";
import { apiFetch } from "@/src/api";
import { storage } from "@/src/utils/storage";
import { TOKEN_KEY } from "@/src/api";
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
    // R100 billing row into `report_orders`, and updates the cache. We
    // then refetch the submission so `sub.report_orders` includes the
    // new row and the card flips from "Order" to "View" instantly.
    if ((confirmReport.type as string) === "kredo_vin_history") {
      setConfirmReport(null);
      setOrderingReportType("kredo_vin_history");
      try {
        await fetchKredoHistory(true, { skipConfirm: true });
        // Refetch submission so the unified report list reflects the new
        // billing row.
        try {
          const fresh = await apiFetch(`/api/submissions/${id}`);
          setSub(fresh.submission ?? fresh);
        } catch { /* non-fatal */ }
      } finally {
        setOrderingReportType(null);
      }
      return;
    }
    setOrderingReportType(confirmReport.type);
    try {
      const res = await apiFetch(`/api/submissions/${id}/reports`, {
        method: "POST",
        body: JSON.stringify({ type: confirmReport.type, accepted_charge: true }),
      });
      setSub({
        ...sub,
        report_orders: [res.order, ...(sub.report_orders || [])],
      });
      setConfirmReport(null);
      Alert.alert(
        "Report Ordered",
        `${confirmReport.name} has been ordered. The charge of R${confirmReport.cost_zar.toFixed(0)} plus VAT will be added to your next invoice. Results will populate once the provider responds.`
      );
    } catch (e: any) {
      // 404 means the vendor reported "no data for this VIN" (not our
      // fault, not a system error, not billed). Show a soft "no data
      // available" info alert instead of a red "Order failed" — this is
      // very common for grey-imports and brand-new models.
      if (e?.status === 404) {
        Alert.alert(
          "No factory data available",
          e?.message ||
            "The vehicle spec provider has no data on file for this VIN yet. " +
            "Not all models are in their dataset — please try again in a few weeks. " +
            "You have NOT been charged for this attempt.",
        );
      } else {
        Alert.alert("Order failed", e.message || "Could not place the report order");
      }
    } finally {
      setOrderingReportType(null);
    }
  };
  const handleDownloadPdf = async () => {
    if (!sub) return;
    setDownloadingPdf(true);
    try {
      const backend = process.env.EXPO_PUBLIC_BACKEND_URL;
      if (!backend) throw new Error("Missing EXPO_PUBLIC_BACKEND_URL");
      const path = `/api/submissions/${sub.id}/valuation.pdf`;
      const token = await storage.secureGet<string>(TOKEN_KEY, "");
      const filename = `valuation_${sub.reference || sub.id}.pdf`;

      if (Platform.OS === "web") {
        // Fetch as blob, then trigger a download link.
        const res = await fetch(`${backend}${path}`, {
          headers: token ? { Authorization: `Bearer ${token}` } : undefined,
        });
        if (!res.ok) {
          const errText = await res.text().catch(() => "");
          throw new Error(`Server returned HTTP ${res.status} ${errText.slice(0, 120)}`);
        }
        const blob = await res.blob();
        const objectUrl = URL.createObjectURL(blob);
        // Open in a new tab so the user gets an inline PDF preview and can
        // then decide to download it. This matches the mobile UX below.
        window.open(objectUrl, "_blank");
        setTimeout(() => URL.revokeObjectURL(objectUrl), 60_000);
      } else {
        // Native: open the PDF inline inside an in-app browser (which previews
        // PDFs on both iOS and Android). The token is passed as a query param
        // because mobile in-app browsers cannot forward custom headers.
        const url = `${backend}${path}?access_token=${encodeURIComponent(token || "")}`;
        const opened = await WebBrowser.openBrowserAsync(url, {
          dismissButtonStyle: "close",
          controlsColor: colors.text,
          toolbarColor: colors.paper,
          enableBarCollapsing: true,
        });
        // If WebBrowser fails to open (very rare), fall back to download+share.
        if (opened.type === "cancel" || opened.type === "dismiss") {
          // User just closed the preview — nothing to do.
          return;
        }
      }
    } catch (e: any) {
      // eslint-disable-next-line no-console
      console.error("[valuation-pdf] preview failed:", e);
      // Last-ditch fallback: download to cache and hand off to Sharing so the
      // user still gets the PDF somehow.
      try {
        const backend = process.env.EXPO_PUBLIC_BACKEND_URL;
        const token = await storage.secureGet<string>(TOKEN_KEY, "");
        const cacheDir = FileSystem.cacheDirectory || FileSystem.documentDirectory;
        if (cacheDir && sub) {
          const target = `${cacheDir}valuation_${sub.reference || sub.id}.pdf`;
          const dl = await FileSystem.downloadAsync(
            `${backend}/api/submissions/${sub.id}/valuation.pdf`,
            target,
            { headers: token ? { Authorization: `Bearer ${token}` } : undefined }
          );
          if (dl.status >= 200 && dl.status < 300) {
            const canShare = await Sharing.isAvailableAsync();
            if (canShare) {
              await Sharing.shareAsync(dl.uri, {
                mimeType: "application/pdf",
                dialogTitle: "Valuation PDF",
                UTI: "com.adobe.pdf",
              });
              return;
            }
          }
        }
      } catch (fallbackErr) {
        // eslint-disable-next-line no-console
        console.error("[valuation-pdf] fallback share failed:", fallbackErr);
      }
      Alert.alert(
        "Preview failed",
        e?.message ? String(e.message) : "Could not open the valuation PDF. Please try again."
      );
    } finally {
      setDownloadingPdf(false);
    }
  };
  const [downloadingRecon, setDownloadingRecon] = useState(false);
  const handleDownloadReconditioningPdf = async () => {
    if (!sub) return;
    setDownloadingRecon(true);
    try {
      const backend = process.env.EXPO_PUBLIC_BACKEND_URL;
      if (!backend) throw new Error("Missing EXPO_PUBLIC_BACKEND_URL");
      const path = `/api/submissions/${sub.id}/reconditioning.pdf`;
      const token = await storage.secureGet<string>(TOKEN_KEY, "");
      const filename = `reconditioning_${sub.reference || sub.id}.pdf`;

      if (Platform.OS === "web") {
        const res = await fetch(`${backend}${path}`, {
          headers: token ? { Authorization: `Bearer ${token}` } : undefined,
        });
        if (!res.ok) {
          const errText = await res.text().catch(() => "");
          throw new Error(`Server returned HTTP ${res.status} ${errText.slice(0, 120)}`);
        }
        const blob = await res.blob();
        const objectUrl = URL.createObjectURL(blob);
        window.open(objectUrl, "_blank");
        setTimeout(() => URL.revokeObjectURL(objectUrl), 60_000);
      } else {
        const url = `${backend}${path}?access_token=${encodeURIComponent(token || "")}`;
        const opened = await WebBrowser.openBrowserAsync(url, {
          dismissButtonStyle: "close",
          controlsColor: colors.text,
          toolbarColor: colors.paper,
          enableBarCollapsing: true,
        });
        if (opened.type === "cancel" || opened.type === "dismiss") return;
      }
      // Silence unused-var lint for `filename` on web-only paths.
      void filename;
    } catch (e: any) {
      // eslint-disable-next-line no-console
      console.error("[recon-pdf] preview failed:", e);
      try {
        const backend = process.env.EXPO_PUBLIC_BACKEND_URL;
        const token = await storage.secureGet<string>(TOKEN_KEY, "");
        const cacheDir = FileSystem.cacheDirectory || FileSystem.documentDirectory;
        if (cacheDir && sub) {
          const target = `${cacheDir}reconditioning_${sub.reference || sub.id}.pdf`;
          const dl = await FileSystem.downloadAsync(
            `${backend}/api/submissions/${sub.id}/reconditioning.pdf`,
            target,
            { headers: token ? { Authorization: `Bearer ${token}` } : undefined }
          );
          if (dl.status >= 200 && dl.status < 300) {
            const canShare = await Sharing.isAvailableAsync();
            if (canShare) {
              await Sharing.shareAsync(dl.uri, {
                mimeType: "application/pdf",
                dialogTitle: "Reconditioning Sheet",
                UTI: "com.adobe.pdf",
              });
              return;
            }
          }
        }
      } catch (fallbackErr) {
        // eslint-disable-next-line no-console
        console.error("[recon-pdf] fallback share failed:", fallbackErr);
      }
      Alert.alert(
        "Preview failed",
        e?.message ? String(e.message) : "Could not open the reconditioning sheet. Please try again."
      );
    } finally {
      setDownloadingRecon(false);
    }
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
      // The submissions endpoint returns { submission: {...}, deal_profit, … }
      setSub((fresh as any)?.submission ?? (fresh as any));
    } catch {
      /* non-fatal — a manual pull-to-refresh will catch it */
    }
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
      Alert.alert("Not available", state.disabledReason || "This valuation cannot be re-submitted right now.");
      return;
    }
    const message = buildResubmitConfirmMessage(sub, state);
    const proceed = await confirmAsync("Edit & Re-submit?", message, "Retract & Edit");
    if (!proceed) return;
    router.push(`/(app)/submit?resubmit_from=${sub.id}` as any);
  }, [sub, router]);
  const handleOpenReportPdf = async (reportType: ReportOrder["type"]) => {
    if (!sub) return;
    try {
      const backend = process.env.EXPO_PUBLIC_BACKEND_URL;
      if (!backend) throw new Error("Missing EXPO_PUBLIC_BACKEND_URL");
      const path = `/api/submissions/${sub.id}/reports/${reportType}.pdf`;
      const token = await storage.secureGet<string>(TOKEN_KEY, "");

      if (Platform.OS === "web") {
        const res = await fetch(`${backend}${path}`, {
          headers: token ? { Authorization: `Bearer ${token}` } : undefined,
        });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const blob = await res.blob();
        const objectUrl = URL.createObjectURL(blob);
        window.open(objectUrl, "_blank");
        setTimeout(() => URL.revokeObjectURL(objectUrl), 60_000);
      } else {
        const url = `${backend}${path}?access_token=${encodeURIComponent(token || "")}`;
        await WebBrowser.openBrowserAsync(url, {
          dismissButtonStyle: "close",
          controlsColor: colors.text,
          toolbarColor: colors.paper,
        });
      }
    } catch (e: any) {
      // eslint-disable-next-line no-console
      console.error("[report-pdf] open failed:", e);
      Alert.alert(
        "Preview failed",
        e?.message ? String(e.message) : "Could not open the report PDF."
      );
    }
  };
  const handleDelete = async () => {
    if (!sub) return;
    const ok = await confirmAsync(
      "Delete Vehicle",
      `Permanently remove ${sub.reference ?? "this submission"}? This cannot be undone.`,
      "Delete",
    );
    if (!ok) return;
    setDeleting(true);
    try {
      await apiFetch(`/api/admin/submissions/${id}`, { method: "DELETE" });
      router.back();
    } catch (e: any) {
      Alert.alert("Error", e.message);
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
