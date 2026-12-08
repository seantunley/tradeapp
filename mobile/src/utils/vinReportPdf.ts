/** A finished VIN report's PDF (#623): delivered through the shared guarded helper (src/utils/guardedPdf). */
import { openGuardedPdf, type PdfOpts } from "@/src/utils/guardedPdf";

type Order = { id: string; vin?: string; report_type?: string };
export type VinPdfOpts = PdfOpts;

/** Call it straight from the press (a web "view" reserves its tab before the first await). */
export function openVinReportPdf(order: Order, mode: "view" | "download", opts: VinPdfOpts = {}): Promise<"done" | "stale"> {
  const name = `vin-report_${(order.report_type || "report").replace("_", "-")}_${order.vin || order.id.slice(0, 8)}.pdf`;
  return openGuardedPdf(`/api/vin-reports/${encodeURIComponent(order.id)}/pdf`, name, mode, { title: "VIN Report", ...opts });
}
