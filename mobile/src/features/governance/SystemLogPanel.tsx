/** The system log (#291): every warning and error, the app's own error reports included, filtered by level, area,
 * period and request, with a link back to what that request changed. */
import React, { useMemo, useState } from "react";
import { Platform, Text, View } from "react-native";
import Download from "lucide-react-native/icons/download";
import Link2 from "lucide-react-native/icons/link-2";
import ListFilter from "lucide-react-native/icons/list-filter";
import RefreshCw from "lucide-react-native/icons/refresh-cw";
import TerminalSquare from "lucide-react-native/icons/terminal-square";
import X from "lucide-react-native/icons/x";
import { toast } from "@/src/components/feedback/toast";
import { Badge, Button, Card, EmptyState, useAdminUi, type Tone } from "@/src/features/admin-shell/ui";
import { downloadCsv, rangeBounds, rangeProblem, usePaged, when, type Range } from "./data";
import { Chips, Field, Line, Problem, RangePicker } from "./parts";

const LEVELS = [{ value: "", label: "All" }, { value: "CRITICAL", label: "Critical" }, { value: "ERROR", label: "Errors" }, { value: "WARNING", label: "Warnings" }] as const;
const AREAS = [{ value: "", label: "Everything" }, { value: "client.web", label: "Web app" }, { value: "client.ios", label: "iPhone app" },
  { value: "client.android", label: "Android app" }, { value: "audit.scans", label: "Log scans" }, { value: "audit.integrity", label: "Audit integrity" },
  { value: "edge", label: "Refused at the edge" }] as const;
const TONE: Record<string, Tone> = { CRITICAL: "danger", ERROR: "danger", WARNING: "warn" };

export function SystemLogPanel({ requestId, onOpenRequest, onClearRequest }: {
  requestId?: string; onOpenRequest: (requestId: string) => void; onClearRequest: () => void;
}) {
  const { c } = useAdminUi();
  // A request followed here from the audit trail starts the filters, with the period wide open. The screen remounts
  // this panel for each new request (its `key`).
  const [range, setRange] = useState<Range>({ key: requestId ? "all" : "24h", from: "", to: "" });
  const [level, setLevel] = useState<string>("");
  const [area, setArea] = useState<string>("");
  const [draft, setDraft] = useState({ q: "", scope: "", request_id: requestId || "" });
  const [applied, setApplied] = useState(draft);
  const [open, setOpen] = useState<string | null>(null);
  const [exporting, setExporting] = useState(false);

  const bounds = useMemo(() => rangeBounds(range), [range]);
  const params = { level, scope: area || applied.scope, request_id: applied.request_id, q: applied.q, since: bounds.since, until: bounds.until };
  const held = !!rangeProblem(range);
  const list = usePaged<any>("/api/admin/system-logs", params, held);
  const apply = () => setApplied(draft);
  const clear = () => {
    const empty = { q: "", scope: "", request_id: "" };
    setDraft(empty); setApplied(empty); setLevel(""); setArea(""); setRange({ key: "24h", from: "", to: "" }); onClearRequest();
  };
  const exportCsv = async () => {
    setExporting(true);
    try {
      const saved = await downloadCsv("/api/admin/system-logs/export.csv", params, "tradeapp-system-log.csv");
      if (saved) toast.success("Export downloaded", "Up to 10,000 lines, newest first.");
      else toast.warning("Export needs the web admin", "Open the admin cockpit in a browser to download the file.");
    } catch (e: any) {
      toast.error("Couldn't export", e);
    } finally {
      setExporting(false);
    }
  };

  return (
    <View testID="system-log-panel">
      <Card style={{ marginBottom: 16 }}>
        <View style={{ gap: 12 }}>
          <RangePicker value={range} onChange={setRange} testID="logs-range" />
          <Chips label="Level" testID="logs-level" options={[...LEVELS]} value={level as any} onChange={setLevel} />
          <Chips label="From" testID="logs-area" options={[...AREAS]} value={area as any} onChange={setArea} />
          <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 10, alignItems: "flex-end" }}>
            <Field label="Search" placeholder="message, area, place in the code" value={draft.q} onChange={(q) => setDraft({ ...draft, q })} onSubmit={apply} testID="logs-q" />
            <Field label="Area (exact)" placeholder="kredo" width={150} value={draft.scope} onChange={(scope) => setDraft({ ...draft, scope })} onSubmit={apply} testID="logs-scope" />
            <Field label="Request id" width={150} value={draft.request_id} onChange={(request_id) => setDraft({ ...draft, request_id })} onSubmit={apply} testID="logs-request" />
            <Button testID="logs-apply" variant="primary" icon={ListFilter} label="Apply filters" onPress={apply} />
            <Button testID="logs-clear" icon={X} label="Clear" onPress={clear} />
            <View style={{ flex: 1 }} />
            <Button testID="logs-refresh" icon={RefreshCw} accessibilityLabel="Refresh" onPress={list.reload} />
            <Button testID="logs-export" icon={Download} label="Export CSV" onPress={exportCsv} loading={exporting} disabled={held || Platform.OS !== "web"} />
          </View>
        </View>
      </Card>
      <Problem text={list.error} />
      {!list.items.length && !list.loading && !list.error && !held ? (
        <Card><EmptyState icon={TerminalSquare} title="No warnings or errors for these filters" detail="Entries are kept for 90 days." /></Card>
      ) : null}
      <View style={{ gap: 8 }}>
        {list.items.map((e) => {
          const expanded = open === e.id;
          return (
            <Card key={e.id} testID={`log-row-${e.id}`}>
              <View style={{ flexDirection: "row", gap: 10, alignItems: "flex-start", flexWrap: "wrap" }}>
                <Badge label={e.level} tone={TONE[e.level] || "neutral"} />
                <View style={{ flex: 1, minWidth: 240 }}>
                  <Text style={{ color: c.text, fontSize: 13, fontWeight: "500" }} numberOfLines={expanded ? undefined : 3}>{e.message}</Text>
                  <Text style={{ color: c.textSecondary, fontSize: 12, marginTop: 4 }}>{when(e.at)} · {e.scope}{e.where ? ` · ${e.where}` : ""}</Text>
                </View>
                <Button size="small" variant="ghost" testID={`log-toggle-${e.id}`} label={expanded ? "Hide" : "Details"} onPress={() => setOpen(expanded ? null : e.id)} />
              </View>
              {expanded ? (
                <View style={{ gap: 8, marginTop: 12 }}>
                  <Line label="Request" value={e.request_id} mono />
                  <Line label="Path" value={e.path} mono />
                  <Line label="Signed-in user" value={e.actor_id} mono />
                  {e.stack ? <Text selectable style={{ fontFamily: "monospace", fontSize: 11, color: c.text, backgroundColor: c.cardElev, padding: 8, borderRadius: 8 }}>{e.stack}</Text> : null}
                  {e.request_id ? (
                    <View style={{ flexDirection: "row" }}>
                      <Button size="small" icon={Link2} testID={`log-request-${e.id}`} label="What this request changed" onPress={() => onOpenRequest(e.request_id)} />
                    </View>
                  ) : null}
                </View>
              ) : null}
            </Card>
          );
        })}
      </View>
      {list.next ? <View style={{ alignItems: "center", marginTop: 16 }}><Button label="Load more" onPress={() => list.more()} loading={list.loading} testID="logs-more" /></View> : null}
    </View>
  );
}
