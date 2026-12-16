/**
 * Findings (#293): what the log scans found. A finding stays here, open, until an admin acknowledges it with a note
 * saying what was checked or done. Serious ones were also e-mailed.
 */
import React, { useCallback, useState } from "react";
import { Text, TextInput, View } from "react-native";
import BellRing from "lucide-react-native/icons/bell-ring";
import RefreshCw from "lucide-react-native/icons/refresh-cw";
import ScanSearch from "lucide-react-native/icons/scan-search";
import { apiFetch } from "@/src/api";
import { useLoadOnOpen } from "@/src/hooks/useLoadOnOpen";
import { toast } from "@/src/components/feedback/toast";
import { Badge, Button, Card, EmptyState, useAdminUi, type Tone } from "@/src/features/admin-shell/ui";
import { usePaged, when } from "./data";
import { Chips, Json, Line, Problem } from "./parts";

export const SEVERITY_TONE: Record<string, Tone> = { critical: "danger", high: "danger", medium: "warn", low: "info" };
const STATUS = [{ value: "open", label: "Open" }, { value: "acknowledged", label: "Acknowledged" }, { value: "all", label: "All" }] as const;
const SEVERITY = [{ value: "", label: "Any" }, { value: "critical", label: "Critical" }, { value: "high", label: "High" },
  { value: "medium", label: "Medium" }, { value: "low", label: "Low" }] as const;
const KIND = [{ value: "", label: "Any" }, { value: "security", label: "Security" }, { value: "system", label: "System failures" },
  { value: "data", label: "Data handling" }] as const;

type Coverage = { at: string; complete: boolean; failed: string[]; behind: string[]; capped: string[]; notices_owed: number };
export type Summary = { open: number; by_severity: Record<string, number>; by_category: Record<string, number>;
  scan: { last_pass_at: string | null; rule_failures: number; store_failures: number }; scan_every_seconds: number;
  coverage?: Coverage | null };

const plain = (rules: string[]) => rules.map((r) => r.replace(/_/g, " ")).join(", ");

/** What the last scan pass could not fully cover, in words: a scan that missed something must not look like a clean one. */
export function coverageProblem(coverage?: Coverage | null): string | null {
  if (!coverage) return null;
  const parts = [
    coverage.failed?.length ? `these checks failed and did not run: ${plain(coverage.failed)}` : "",
    coverage.behind?.length ? `these checks are still catching up on older events: ${plain(coverage.behind)}` : "",
    coverage.capped?.length ? `these counts hit their read limit, so their numbers are lower bounds: ${plain(coverage.capped)}` : "",
    coverage.notices_owed ? `${coverage.notices_owed} serious finding(s) have not been e-mailed to anyone yet` : "",
  ].filter(Boolean);
  return parts.length ? `The last scan (${when(coverage.at)}) was not complete: ${parts.join("; ")}.` : null;
}

/** What became of a finding's e-mail. Queued is not delivered. */
export function noticeText(f: { notice_state?: string; emailed?: boolean }): string {
  if (f.notice_state === "delivered") return " · e-mailed to admins";
  if (f.notice_state === "partly delivered") return " · e-mailed to some admins; the rest is still being sent";
  if (f.notice_state === "undeliverable") return " · the e-mail to admins could NOT be delivered";
  if (f.notice_state === "queued" || f.emailed) return " · e-mail to admins queued";
  return "";
}

export function FindingsPanel({ onSummary, onOpenEntry, initialScan }: {
  initialScan?: { rule: string; at: number };
  onSummary: (s: Summary | null) => void; onOpenEntry: (link: { request_id?: string; collection?: string; entity_id?: string }) => void;
}) {
  const { c } = useAdminUi();
  const [scan, selectScan] = useState(initialScan);
  const [status, setStatus] = useState<string>(initialScan ? "all" : "open");
  const [severity, setSeverity] = useState<string>("");
  const [category, setCategory] = useState<string>("");
  const [open, setOpen] = useState<string | null>(null);
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [summary, setSummary] = useState<Summary | null>(null);
  const [summaryError, setSummaryError] = useState<string | null>(null);
  const list = usePaged<any>("/api/admin/findings", { status, severity, category, rule: scan?.rule });

  const summaryRequest = useCallback((): Promise<Summary> => apiFetch("/api/admin/findings/summary"), []);
  const gotSummary = (s: Summary) => { setSummary(s); setSummaryError(null); onSummary(s); };
  const noSummary = (e: any) => { setSummaryError(e?.message || "Couldn't load the scan's status."); onSummary(null); };
  useLoadOnOpen<Summary>(summaryRequest, { apply: gotSummary, fail: noSummary });
  const loadSummary = async () => {
    try { gotSummary(await summaryRequest()); } catch (e) { noSummary(e); }
  };

  const scanNow = async () => {
    setBusy(true);
    try {
      const res = await apiFetch("/api/admin/findings/scan", { method: "POST" });
      if (res?.skipped) toast.warning("A scan is already running", "It was not started twice. Refresh in a moment to see what it finds.");
      else if (res?.coverage && !res.coverage.complete) toast.warning("Scan finished, but not complete", coverageProblem(res.coverage) || "");
      else toast.success("Scan finished", res?.new?.length ? `${res.new.length} new finding(s).` : "Nothing new found.");
      list.reload();
      await loadSummary();
    } catch (e: any) {
      toast.error("The scan couldn't run", e);
    } finally {
      setBusy(false);
    }
  };

  const acknowledge = async (id: string) => {
    if (note.trim().length < 3) {
      toast.warning("Add a note", "Say what you checked or did, so the next person knows.");
      return;
    }
    setBusy(true);
    try {
      await apiFetch(`/api/admin/findings/${id}/acknowledge`, { method: "POST", body: JSON.stringify({ note: note.trim() }) });
      setNote("");
      setOpen(null);
      list.reload();
      await loadSummary();
      toast.success("Acknowledged", "The finding is kept with your note.");
    } catch (e: any) {
      toast.error("Couldn't acknowledge the finding", e);
    } finally {
      setBusy(false);
    }
  };

  const scanProblem = summary && (summary.scan.rule_failures || summary.scan.store_failures)
    ? `Since this server started, ${summary.scan.rule_failures} scan rule(s) failed and ${summary.scan.store_failures} finding(s) could not be stored. See the System log, scope audit.scans.`
    : null;

  return (
    <View testID="findings-panel">
      <Problem text={summaryError} />
      <Problem text={scanProblem} />
      <Problem text={coverageProblem(summary?.coverage)} />
      <Card style={{ marginBottom: 16 }}>
        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 16, alignItems: "center" }}>
          <View style={{ flexDirection: "row", gap: 8, flexWrap: "wrap", flex: 1 }}>
            {(["critical", "high", "medium", "low"] as const).map((s) => (
              <Badge key={s} testID={`findings-open-${s}`} tone={summary?.by_severity?.[s] ? SEVERITY_TONE[s] : "neutral"}
                label={`${summary?.by_severity?.[s] ?? "–"} ${s}`} />
            ))}
          </View>
          <Text testID="findings-last-scan" style={{ color: c.textSecondary, fontSize: 12 }}>
            {summary?.scan.last_pass_at ? `Last scan ${when(summary.scan.last_pass_at)}` : "No scan yet since this server started"}
            {summary ? ` · every ${Math.round(summary.scan_every_seconds / 60)} min` : ""}
          </Text>
          <Button testID="findings-scan-now" icon={ScanSearch} label="Scan now" onPress={scanNow} loading={busy} />
          <Button testID="findings-refresh" icon={RefreshCw} accessibilityLabel="Refresh" onPress={() => { list.reload(); void loadSummary(); }} />
        </View>
      </Card>
      <View style={{ gap: 10, marginBottom: 16 }}>
        {scan && <Card>
          <Text style={{ color: c.text, fontWeight: "600" }}>Security NOC · {scan.rule.replace(/_/g, " ")}</Text>
          <Text style={{ color: c.textSecondary }}>Showing this rule across scans. Check the entries marked for {when(new Date(scan.at).toISOString())}. Several accounts can share a scan time.</Text>
          <Button size="small" variant="ghost" label="Clear rule filter" onPress={() => {
            selectScan(undefined); setStatus("open"); setOpen(null); setNote("");
          }} />
        </Card>}
        <Chips label="Show" testID="findings-status" options={[...STATUS]} value={status as any} onChange={setStatus} />
        <Chips label="Severity" testID="findings-severity" options={[...SEVERITY]} value={severity as any} onChange={setSeverity} />
        <Chips label="Kind" testID="findings-kind" options={[...KIND]} value={category as any} onChange={setCategory} />
      </View>
      <Problem text={list.error} />
      {!list.items.length && !list.loading && !list.error ? (
        <Card><EmptyState icon={BellRing} title={status === "open" ? "Nothing open" : "No findings"}
          detail={status === "open" && !scan && !category && !severity ? "No open findings were returned." : "Nothing matches these filters."} /></Card>
      ) : null}
      <View style={{ gap: 10 }}>
        {list.items.map((f) => {
          const expanded = open === f.id;
          const entryId = f.evidence?.entity_id && f.evidence?.collection;
          return (
            <Card key={f.id} testID={`finding-${f.id}`}>
              <View style={{ flexDirection: "row", gap: 10, alignItems: "flex-start", flexWrap: "wrap" }}>
                <Badge label={f.severity} tone={SEVERITY_TONE[f.severity] || "neutral"} />
                <View style={{ flex: 1, minWidth: 240 }}>
                  {scan && Math.floor(Date.parse(f.first_seen) / 1000) * 1000 === scan.at &&
                    <Badge label="Matches NOC time" tone="info" />}
                  <Text style={{ color: c.text, fontSize: 14, fontWeight: "600" }}>{f.title}</Text>
                  <Text style={{ color: c.textSecondary, fontSize: 13, marginTop: 4, lineHeight: 19 }}>{f.detail}</Text>
                  {f.technical ? (
                    // the ids, event names and code location, kept for whoever follows it up (#1149)
                    <Text testID={`finding-technical-${f.id}`} selectable
                      style={{ color: c.textSecondary, fontSize: 11, marginTop: 6, lineHeight: 16, fontFamily: "monospace", opacity: 0.85 }}>
                      {f.technical}
                    </Text>
                  ) : null}
                  <Text style={{ color: c.textSecondary, fontSize: 12, marginTop: 6 }}>
                    First seen {when(f.first_seen)}{f.count > 1 ? ` · seen ${f.count} times, last ${when(f.last_seen)}` : ""}
                    {noticeText(f)}
                  </Text>
                </View>
                <Badge label={f.status === "open" ? "Open" : "Acknowledged"} tone={f.status === "open" ? "warn" : "ok"} />
                <Button size="small" testID={`finding-toggle-${f.id}`} label={expanded ? "Hide" : "Details"} variant="ghost"
                  onPress={() => { setOpen(expanded ? null : f.id); setNote(""); }} />
              </View>
              {expanded ? (
                <View style={{ gap: 8, marginTop: 12 }}>
                  <Line label="Rule" value={f.rule} mono />
                  <Line label="Kind" value={f.category} />
                  {f.status !== "open" ? <Line label="Acknowledged" value={`${when(f.acknowledged_at)} by ${f.acknowledged_by?.email || "an admin"}`} /> : null}
                  {f.note ? <Line label="Note" value={f.note} /> : null}
                  <Json value={f.evidence} />
                  {entryId ? (
                    <View style={{ flexDirection: "row" }}>
                      <Button size="small" testID={`finding-entry-${f.id}`} label="Open the record's history" onPress={() => onOpenEntry({ entity_id: f.evidence?.entity_id, collection: f.evidence?.collection })} />
                    </View>
                  ) : null}
                  {f.status === "open" ? (
                    <View style={{ gap: 8 }}>
                      <TextInput testID={`finding-note-${f.id}`} accessibilityLabel="Acknowledgement note" value={note} onChangeText={setNote} multiline
                        placeholder="What did you check or do?" placeholderTextColor={c.textDisabled}
                        style={{ minHeight: 60, padding: 10, borderRadius: 8, borderWidth: 1, borderColor: c.borderLight, backgroundColor: c.inputBg, color: c.text, fontSize: 13 }} />
                      <View style={{ flexDirection: "row" }}>
                        <Button testID={`finding-ack-${f.id}`} variant="primary" label="Acknowledge" onPress={() => acknowledge(f.id)} loading={busy} />
                      </View>
                    </View>
                  ) : null}
                </View>
              ) : null}
            </Card>
          );
        })}
      </View>
      {list.next ? <View style={{ alignItems: "center", marginTop: 16 }}><Button label="Load more" onPress={() => list.more()} loading={list.loading} testID="findings-more" /></View> : null}
    </View>
  );
}
