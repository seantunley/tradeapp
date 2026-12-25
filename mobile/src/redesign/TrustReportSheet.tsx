import React, { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Platform, Text, useWindowDimensions, View } from "react-native";

import { TradeAppLoading } from "@/src/components/brand/TradeAppLoading";
import { subscribeAuthGeneration } from "@/src/context/authGeneration";
import { isTouchScreen } from "@/src/features/submit/hooks/usePhotosAndRecon";
import { fetchAuthedPdf } from "@/src/utils/authedPdf";
import { phaseOutcome, startPhase } from "@/src/utils/performancePhases";
import { openGuardedPdf, tabBlocked } from "@/src/utils/guardedPdf";
import { toast } from "@/src/components/feedback/toast";
import { dayMonthTime } from "./format";
import { TYPE } from "./fonts";
import { PhoneMark } from "./PhoneMark";
import { phoneMotion } from "./phoneMotion";
import { reportDraft } from "./reportDraft";
import { Sheet } from "./Sheet";
import { C, useDesk } from "./tokens";
import { Btn, Callout } from "./ui";

type RequestKey = { path: string | null; attempt: number };
type Report = { request: RequestKey } & ({ url: string; openedAt: string; viewerLoaded: () => void } | { error: string });

function saveAs(url: string, filename: string) {
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
}

/** The PDF in a tab of its own, straight from the press. Asked for with "noopener" the browser never says whether it
 *  refused, so the tab is cut off from this page afterwards and a refusal is said (#1499). */
function openTab(url: string) {
  const tab = window.open(url, "_blank");
  if (tab) tab.opener = null;
  else toast.error("Couldn't open the Trust Report", tabBlocked(true));
}

export function TrustReportSheet({ path, filename, onClose, controls, ownerCopy, builderActions, editionLabel = "Trust Report" }: {
  path: string | null; filename: string; onClose: () => void; controls?: ReactNode; editionLabel?: string;
  ownerCopy?: "customer" | "internal"; builderActions?: ReactNode;
}) {
  const { height } = useWindowDimensions();
  const desk = useDesk();
  const [attempt, setAttempt] = useState(0);
  const [report, setReport] = useState<Report | null>(null);
  const [busy, setBusy] = useState(false);
  const frame = useRef<HTMLIFrameElement>(null);
  const pdf = useRef<Blob | null>(null);
  const reader = useRef<FileReader | null>(null);
  const web = Platform.OS === "web";
  const phoneWeb = web && isTouchScreen();
  const externalViewer = web && typeof navigator !== "undefined" && navigator.pdfViewerEnabled === false;
  // A changed edition, including switching back to an earlier one, must wait for its own PDF.
  const request = useMemo(() => ({ path, attempt }), [path, attempt]);
  useEffect(() => {
    if (!web || !request.path) return;
    const controller = new AbortController();
    // All three milestones start here. The iframe load event is a browser signal, not proof of first-page paint.
    const target = request.path.startsWith("/api/cover/") ? "cover_report" : "owner_report";
    const headers = startPhase(target, "pdf_headers");
    const ready = startPhase(target, "pdf_ready");
    const viewer = externalViewer ? null : startPhase(target, "viewer_load");
    let url: string | null = null;
    const stop = () => {
      controller.abort();
      headers("cancelled");
      ready("cancelled");
      if (url) viewer?.("cancelled");
      reader.current?.abort();
      reader.current = null;
      pdf.current = null;
      if (url) URL.revokeObjectURL(url);
      url = null;
    };
    const unsubscribe = subscribeAuthGeneration(() => {
      stop();
      setReport({ request, error: "Your session changed. Reopen the Trust Report to continue." });
    });
    void fetchAuthedPdf(request.path, {
      signal: controller.signal, isCurrent: () => !controller.signal.aborted, onPdfHeaders: () => headers("ok"),
    })
      .then(blob => {
        if (!blob || controller.signal.aborted) {
          headers("cancelled");
          ready("cancelled");
          return;
        }
        url = URL.createObjectURL(blob);
        pdf.current = blob;
        ready("ok");
        setReport({ request, url, openedAt: new Date().toISOString(), viewerLoaded: () => viewer?.("ok") });
      })
      .catch(error => {
        const outcome = phaseOutcome(error, controller.signal);
        headers(outcome);
        ready(outcome);
        if (!controller.signal.aborted) setReport({ request, error: error instanceof Error ? error.message : "The report couldn't be opened." });
      });
    return () => { unsubscribe(); stop(); };
  }, [web, request, externalViewer]);

  const nativeRequest = React.useRef<AbortController | null>(null);
  const openNative = useCallback(async (mode: "view" | "download" | "email") => {
    if (!path || nativeRequest.current) return;
    const request = new AbortController();
    nativeRequest.current = request;
    setBusy(true);
    try {
      await openGuardedPdf(path, filename, mode === "email" ? "download" : mode, {
        signal: request.signal, title: mode === "email" ? "Choose your mail app" : editionLabel,
      });
    } catch (error) {
      if (!request.signal.aborted) toast.error("Couldn't open the Trust Report", error);
    } finally {
      if (nativeRequest.current === request) {
        nativeRequest.current = null;
        setBusy(false);
      }
    }
  }, [path, filename, editionLabel]);
  useEffect(() => {
    if (web || !path) return;
    // The owning dealer has already pressed Generate. Give cover keeps its own manual open.
    const timer = ownerCopy ? setTimeout(() => void openNative("view"), 0) : undefined;
    return () => {
      clearTimeout(timer);
      nativeRequest.current?.abort();
      nativeRequest.current = null;
    };
  }, [web, path, ownerCopy, openNative]);

  const shown = report?.request === request ? report : null;
  const url = shown && "url" in shown ? shown.url : null;
  const ready = ownerCopy && shown && "url" in shown ? (
    <Text style={[TYPE.textXs, { color: C.sand, marginBottom: 8 }]}>
      PDF ready · {dayMonthTime(shown.openedAt)} SAST{ownerCopy === "customer" ? (phoneWeb ? "  ·  Email lets you choose your mail app." : "  ·  Email downloads an Outlook draft with this PDF attached.") : "  ·  Customer email disabled."}
    </Text>
  ) : null;
  const email = () => {
    if (ownerCopy !== "customer") return;
    if (!web) {
      toast.info("Choose your mail app", "Select Mail or your email app to attach the Trust Report.");
      void openNative("email");
      return;
    }
    if (!url || !pdf.current || reader.current) return;
    if (phoneWeb) {
      // Phone mail apps don't open an .eml as a draft: share the PDF itself. Called straight from the press.
      const file = new File([pdf.current], filename, { type: "application/pdf" });
      if (navigator.canShare?.({ files: [file] })) {
        navigator.share({ files: [file], title: "TradeApp Trust Report" }).catch(error => {
          if (error?.name !== "AbortError") toast.error("Couldn’t share the Trust Report", "Download the PDF and attach it in your email app.");
        });
      } else {
        saveAs(url, filename);
        toast.info("PDF downloaded", "Attach it in your email app.");
      }
      return;
    }
    const task = new FileReader();
    reader.current = task;
    task.onload = () => {
      if (reader.current !== task || typeof task.result !== "string") return;
      const draft = reportDraft(filename, task.result.slice(task.result.indexOf(",") + 1));
      const href = URL.createObjectURL(new Blob([draft], { type: "message/rfc822" }));
      saveAs(href, filename.replace(/\.pdf$/i, ".eml"));
      setTimeout(() => URL.revokeObjectURL(href), 1000);
      toast.info("Email draft downloaded", "Open the .eml file in Outlook, add the recipient and send.");
    };
    task.onerror = () => toast.error("Couldn’t prepare the email", "Download the PDF and attach it in your email app.");
    task.onloadend = () => { if (reader.current === task) reader.current = null; };
    task.readAsDataURL(pdf.current);
  };
  const print = () => {
    if (!url) { void openNative("view"); return; }
    try {
      const viewer = frame.current?.contentWindow;
      if (viewer) { viewer.print(); return; }
    } catch { /* silent-ok: some browsers isolate their PDF viewer; the file opens with its print toolbar below */ }
    openTab(url);
  };
  return (
    <Sheet open onClose={onClose} title="Trust Report" width={path ? 1120 : 740} testID="trust-report-sheet" accent={C.reportGold} icon="vinReports"
      actions={builderActions ?? (path && (url || !web) ? <View style={{ flexDirection: "row", flexWrap: "wrap", justifyContent: "center", gap: 8 }}>
        <Btn small kind="graphite" label={web ? "Print" : ownerCopy ? "Preview / Print" : "Preview PDF"}
          testID="trust-report-print" disabled={busy} onPress={print} />
        {ownerCopy ? <Btn small kind="graphite" label="Email" testID="trust-report-email"
          disabled={busy || ownerCopy !== "customer"} onPress={email} /> : null}
        <Btn small kind="report" icon={desk ? "download" : undefined} label={desk ? "Download PDF" : "Download"} disabled={busy} testID="trust-report-download"
          onPress={() => { if (web && url) saveAs(url, filename); else void openNative("download"); }} />
      </View> : undefined)}>
      {controls}
      {url && phoneMotion() ? (
        <View style={{ flexDirection: "row", alignItems: "center", gap: 7, marginBottom: 6 }}>
          <PhoneMark key={url} kind="report" size={23} />
          <View style={{ flex: 1 }}>{ready ?? <Text style={[TYPE.textXs, { color: C.sand }]}>PDF ready</Text>}</View>
        </View>
      ) : ready}
      {url && externalViewer ? (
        <View style={{ gap: 10, marginVertical: 16, alignItems: "center" }} testID="trust-report-preview">
          <Text style={[TYPE.textSm, { color: C.sand }]}>This browser needs a separate PDF viewer.</Text>
          <Btn small kind="graphite" icon="external" label="Open PDF" testID="trust-report-open"
            onPress={() => openTab(url)} />
        </View>
      ) : url ? (
        <iframe ref={frame} src={url} onLoad={shown && "url" in shown ? shown.viewerLoaded : undefined} title={`${editionLabel} PDF`} data-testid="trust-report-preview"
          style={{ display: "block", width: "100%", height: Math.max(180, Math.floor(height * (controls ? (desk ? 0.55 : 0.45) : (desk ? 0.64 : 0.53)))),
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
