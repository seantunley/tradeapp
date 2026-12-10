import React, { useEffect, useState } from "react";
import { useWindowDimensions, View } from "react-native";

import { TradeAppLoading } from "@/src/components/brand/TradeAppLoading";
import { subscribeAuthGeneration } from "@/src/context/authGeneration";
import { fetchAuthedPdf } from "@/src/utils/authedPdf";
import { Sheet } from "../Sheet";
import { C, useDesk } from "../tokens";
import { Btn, Callout } from "../ui";

type Report = { url: string } | { error: string };

export function TrustReportSheet({ path, filename, onClose }: { path: string; filename: string; onClose: () => void }) {
  const { height } = useWindowDimensions();
  const desk = useDesk();
  const [attempt, setAttempt] = useState(0);
  const [report, setReport] = useState<Report | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    let url: string | null = null;
    const stop = () => {
      controller.abort();
      if (url) URL.revokeObjectURL(url);
      url = null;
    };
    const unsubscribe = subscribeAuthGeneration(() => {
      stop();
      setReport({ error: "Your session changed. Reopen the Trust Report to continue." });
    });
    void fetchAuthedPdf(path, { signal: controller.signal, isCurrent: () => !controller.signal.aborted })
      .then(blob => {
        if (!blob || controller.signal.aborted) return;
        url = URL.createObjectURL(blob);
        setReport({ url });
      })
      .catch(error => {
        if (!controller.signal.aborted) setReport({ error: error instanceof Error ? error.message : "The report couldn't be opened." });
      });
    return () => { unsubscribe(); stop(); };
  }, [path, attempt]);

  const url = report && "url" in report ? report.url : null;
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
      actions={url ? <>
        <Btn small kind="graphite" icon="eye" label="Open to print" testID="trust-report-print" onPress={() => window.open(url, "_blank", "noopener,noreferrer")} />
        <Btn small kind="report" icon="download" label="Download PDF" onPress={download} testID="trust-report-download" />
      </> : undefined}>
      {url ? (
        <iframe src={url} title="Trust Report PDF" data-testid="trust-report-preview"
          style={{ display: "block", width: "100%", height: Math.max(180, Math.floor(height * (desk ? 0.64 : 0.53))),
            border: 0, borderRadius: 7, background: C.slate }} />
      ) : report && "error" in report ? (
        <Callout lead="Couldn't open the Trust Report">
          {report.error}
          <Btn small label="Retry" onPress={() => { setReport(null); setAttempt(value => value + 1); }} testID="trust-report-retry" />
        </Callout>
      ) : (
        <View style={{ paddingVertical: 42, alignItems: "center" }}>
          <TradeAppLoading accessibilityLabel="Preparing the Trust Report" />
        </View>
      )}
    </Sheet>
  );
}
