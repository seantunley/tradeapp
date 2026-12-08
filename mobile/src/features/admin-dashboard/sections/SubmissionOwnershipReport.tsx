import { Text, View } from "react-native";
import FileText from "lucide-react-native/icons/file-text";
import { Badge, Button, Card, useAdminUi, type Tone } from "@/src/features/admin-shell/ui";
import type { WebAdminDashboardVM } from "@/src/features/admin-dashboard/useWebAdminDashboard";
import { useAdminPdfOpener } from "@/src/features/admin-dashboard/hooks/useAdminPdfOpener";
import { sastLocaleString } from "@/src/utils/sast";

/** What an ownership report's state means on the admin card (#468). */
export function ownershipState(report: { status?: string } | null | undefined): { label: string; tone: Tone; ready: boolean } {
  switch (report?.status) {
    case "completed": return { label: "Completed", tone: "ok", ready: true };
    case "pending": case "ordering": return { label: "Ordered, waiting for the report", tone: "info", ready: false };
    case "failed": return { label: "Failed", tone: "danger", ready: false };
    default: return { label: "Not ordered", tone: "neutral", ready: false };
  }
}

const when = (iso?: string | null) => (iso ? sastLocaleString(new Date(iso), "en-ZA") : null);

type Doc = "report" | "original" | "certificate";
const QUERY: Record<Doc, string> = { report: "", original: "&original=1", certificate: "&certificate=1" };

/** The car's ownership (CarTrust) report in the admin cockpit (#468): its state, TradeAPP's report as the dealer gets
 * it, and Kredo's original and certificate when stored, which only admins may open (#390, #471). One open at a time; an open begun
 * for one car never shows after the admin moves to another, leaves the screen or signs out (#469 review). */
export function SubmissionOwnershipReport({ screen }: { screen: WebAdminDashboardVM }) {
  const { c } = useAdminUi();
  const { selected } = screen;
  const { opening, open: openPdf } = useAdminPdfOpener(selected?.id);
  if (!selected) return null;
  const report = selected.reports?.kredo_cartrust ?? null;
  const state = ownershipState(report);
  // Called in the click itself: the new tab is reserved before anything is awaited.
  const open = (which: Doc) => openPdf(which,
    `/api/kredo/cartrust/pdf/${encodeURIComponent(selected.id)}?t=${Date.now()}${QUERY[which]}`,
    "Couldn't open the ownership report");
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
          <View style={{ flexDirection: "row", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
            <Button label="Open report" icon={FileText} variant="primary" onPress={() => open("report")}
              loading={opening === "report"} disabled={!!opening} testID="admin-ownership-open" />
            {report?.has_original_pdf ? (
              <Button label="Open Kredo's original" onPress={() => open("original")}
                loading={opening === "original"} disabled={!!opening} testID="admin-ownership-original" />
            ) : (
              <Text style={{ fontSize: 13, color: c.textSecondary }} testID="admin-ownership-no-original">
                {"Kredo's original PDF isn't stored for this report."}
              </Text>
            )}
            {report?.has_certificate ? (
              <Button label="Open certificate" onPress={() => open("certificate")}
                loading={opening === "certificate"} disabled={!!opening} testID="admin-ownership-certificate" />
            ) : null}
          </View>
        ) : null}
      </View>
    </Card>
  );
}
