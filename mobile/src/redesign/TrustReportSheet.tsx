import React, { useEffect, useMemo, useState, type ReactNode } from "react";
import { Platform, useWindowDimensions, View } from "react-native";

import { TradeAppLoading } from "@/src/components/brand/TradeAppLoading";
import { subscribeAuthGeneration } from "@/src/context/authGeneration";
import { fetchAuthedPdf } from "@/src/utils/authedPdf";
import { openGuardedPdf } from "@/src/utils/guardedPdf";
import { toast } from "@/src/components/feedback/toast";
import { Sheet } from "./Sheet";
import { C, useDesk } from "./tokens";
import { Btn, Callout } from "./ui";

// A browser set to download PDFs (or with no PDF viewer) leaves the frame blank (#882). Older browsers lack the flag: assume yes.
const inlinePdf = () => typeof navigator === "undefined" || (navigator as { pdfViewerEnabled?: boolean }).pdfViewerEnabled !== false;

type RequestKey ={ path: string | null; attempt: number };
type Report = { request: RequestKey } & ({ url: string } | { error: string });

export function TrustReportSheet({ path, filename, onClose, controls, editionLabel = "Trust Report" }: {
  path: string | null; filename: string; onClose: () => void; controls?: ReactNode; editionLabel?: string;
}) {
  const { height } = useWindowDimensions();
  const desk = useDesk();
  const [attempt, setAttempt] = useState(0);
  const [report, setReport] = useState<Report | null>(null);
  const [busy, setBusy] = useState(false);
  const web = Platform.OS === "web";
  // A changed edition, including switching back to an earlier one, must wait for its own PDF.
  const request = useMemo(() => ({ path, attempt }), [path, attempt]);
  useEffect(() => {
    if (!web || !request.path) return;
    const controller = new AbortController();
    let url: string | null = null;
    const stop = () => {
      controller.abort();
      if (url) URL.revokeObjectURL(url);
      url = null;
    };
    const unsubscribe = subscribeAuthGeneration(() => {
      stop();
      setReport({ request, error: "Your session changed. Reopen the Trust Report to continue." });
    });
    void fetchAuthedPdf(request.path, { signal: controller.signal, isCurrent: () => !controller.signal.aborted })
      .then(blob => {
        if (!blob || controller.signal.aborted) return;
        url = URL.createObjectURL(blob);
        setReport({ request, url });
      })
      .catch(error => {
        if (!controller.signal.aborted) setReport({ request, error: error instanceof Error ? error.message : "The report couldn't be opened." });
      });
    return () => { unsubscribe(); stop(); };
  }, [web, request]);

  const nativeRequest = React.useRef<AbortController | null>(null);
  useEffect(() => () => nativeRequest.current?.abort(), [path]);
  const openNative = async (mode: "view" | "download") => {
    if (!path || nativeRequest.current) return;
    const request = new AbortController();
    nativeRequest.current = request;
    setBusy(true);
    try {
      await openGuardedPdf(path, filename, mode, { signal: request.signal, title: editionLabel });
    } catch (error) {
      if (!request.signal.aborted) toast.error("Couldn't open the Trust Report", error);
    } finally {
      nativeRequest.current = null;
      setBusy(false);
    }
  };

  const shown = report?.request === request ? report : null;
  const url = shown && "url" in shown ? shown.url : null;
  const download = () => {
    if (!url) return;
    const link = document.createElement("a");
    link.href = url;
    link.download = filename;
    document.body.appendChild(link);
    link.click();
    link.remove();
  };
  return (
    <Sheet open onClose={onClose} title="Trust Report" width={1120} testID="trust-report-sheet" accent={C.reportGold} icon="vinReports"
      actions={path && (url || !web) ? <>
        <Btn small kind="graphite" icon="eye" label={web ? "Open to print" : "Preview PDF"} testID="trust-report-print" disabled={busy}
          onPress={() => { if (url) window.open(url, "_blank", "noopener,noreferrer"); else void openNative("view"); }} />
        <Btn small kind="report" icon="download" label="Download PDF" disabled={busy} testID="trust-report-download"
          onPress={() => { if (web) download(); else void openNative("download"); }} />
      </> : undefined}>
      {controls}
      {url && !inlinePdf() ? (
        <Callout lead="Your browser downloads reports instead of showing them">
          Use Download PDF, then open the report from your downloads to view or print it.
        </Callout>
      ) : url ? (
        <iframe src={url} title={`${editionLabel} PDF`} data-testid="trust-report-preview"
          style={{ display: "block", width: "100%", height: Math.max(180, Math.floor(height * (controls ? (desk ? 0.50 : 0.35) : (desk ? 0.64 : 0.53)))),
            border: 0, borderRadius: 7, background: C.slate }} />
      ) : shown && "error" in shown ? (
        <Callout lead="Couldn't open the Trust Report">
          {shown.error}
          <Btn small label="Retry" onPress={() => setAttempt(value => value + 1)} testID="trust-report-retry" />
        </Callout>
      ) : path && (web || busy) ? (
        <View style={{ paddingVertical: 42, alignItems: "center" }}>
          <TradeAppLoading accessibilityLabel="Preparing the Trust Report" />
        </View>
      ) : null}
    </Sheet>
  );
}
