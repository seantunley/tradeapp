import { useState } from "react";
import { Text, View } from "react-native";
import { FileText } from "lucide-react-native";
import { withSession } from "@/src/api";
import { toast } from "@/src/components/feedback/toast";
import { Badge, Button, Card, useAdminUi, type Tone } from "@/src/features/admin-shell/ui";
import type { WebAdminDashboardVM } from "@/src/features/admin-dashboard/useWebAdminDashboard";

/** What an ownership report's state means on the admin card (#468). */
export function ownershipState(report: { status?: string } | null | undefined): { label: string; tone: Tone; ready: boolean } {
  switch (report?.status) {
    case "completed": return { label: "Completed", tone: "ok", ready: true };
    case "pending": case "ordering": return { label: "Ordered, waiting for the report", tone: "info", ready: false };
    case "failed": return { label: "Failed", tone: "danger", ready: false };
    default: return { label: "Not ordered", tone: "neutral", ready: false };
  }
}

const when = (iso?: string | null) => (iso ? new Date(iso).toLocaleString("en-ZA") : null);

/** Open a PDF the server builds, with the admin's session in the header (never a link token), in a new tab. */
async function openPdf(path: string) {
  const base = process.env.EXPO_PUBLIC_BACKEND_URL || "";
  const res = await fetch(`${base}${path}`, { ...(await withSession()), cache: "no-store" as RequestCache });
  if (!res.ok) throw new Error(`The server answered ${res.status}`);
  const url = URL.createObjectURL(await res.blob());
  window.open(url, "_blank", "noopener");
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

/** The car's ownership (CarTrust) report in the admin cockpit (#468): its state, TradeAPP's report as the dealer gets
 * it, and Kredo's original, which only admins may open (#390). */
export function SubmissionOwnershipReport({ screen }: { screen: WebAdminDashboardVM }) {
  const { c } = useAdminUi();
  const { selected } = screen;
  const [opening, setOpening] = useState<"report" | "original" | null>(null);
  if (!selected) return null;
  const report = (selected as { reports?: { kredo_cartrust?: Record<string, any> } }).reports?.kredo_cartrust ?? null;
  const state = ownershipState(report);
  const open = async (which: "report" | "original") => {
    setOpening(which);
    try {
      await openPdf(`/api/kredo/cartrust/pdf/${selected.id}?t=${Date.now()}${which === "original" ? "&original=1" : ""}`);
    } catch (e) {
      toast.error("Couldn't open the ownership report", e);
    } finally {
      setOpening(null);
    }
  };
  const lines = [
    when(report?.ordered_at) ? `Ordered ${when(report?.ordered_at)}` : null,
    when(report?.completed_at) ? `Completed ${when(report?.completed_at)}` : null,
  ].filter(Boolean);
  return (
    <Card
      title="Ownership report"
      description="CarTrust ownership, financial interest and police checks for this car."
      testID="admin-ownership-report"
      actions={<Badge label={state.label} tone={state.tone} testID="admin-ownership-status" />}
    >
      <View style={{ gap: 12 }}>
        {lines.length ? <Text style={{ fontSize: 13, color: c.textSecondary }}>{lines.join(" · ")}</Text> : null}
        {state.ready ? (
          <View style={{ flexDirection: "row", gap: 8, flexWrap: "wrap" }}>
            <Button label="Open report" icon={FileText} variant="primary" onPress={() => open("report")}
              loading={opening === "report"} disabled={!!opening} testID="admin-ownership-open" />
            <Button label="Open Kredo's original" onPress={() => open("original")}
              loading={opening === "original"} disabled={!!opening} testID="admin-ownership-original" />
          </View>
        ) : null}
      </View>
    </Card>
  );
}
