/**
 * The audit trail (#291): every change, with the filters the server supports on the screen. A named action reads as
 * one plain line; an update shows before and after side by side; "This request" and "Record history" follow a trail
 * without anyone typing an id; the filtered view downloads as CSV (and that export is itself recorded).
 */
import React, { useEffect, useMemo, useState } from "react";
import { Platform, Text, View } from "react-native";
import Download from "lucide-react-native/icons/download";
import History from "lucide-react-native/icons/history";
import Link2 from "lucide-react-native/icons/link-2";
import ListFilter from "lucide-react-native/icons/list-filter";
import RefreshCw from "lucide-react-native/icons/refresh-cw";
import ScrollText from "lucide-react-native/icons/scroll-text";
import X from "lucide-react-native/icons/x";
import { apiFetch } from "@/src/api";
import { toast } from "@/src/components/feedback/toast";
import { Badge, Button, Card, EmptyState, useAdminUi, type Tone } from "@/src/features/admin-shell/ui";
import { downloadCsv, rangeBounds, rangeProblem, usePaged, when, type Range } from "./data";
import { Changes, Chips, Field, Json, Line, Problem, RangePicker } from "./parts";

export type AuditLink = { request_id?: string; collection?: string; entity_id?: string };
type Group = { group: string; events: { event: string; meaning: string; retired?: boolean }[] };
const OP_TONE: Record<string, Tone> = { delete: "danger", bulk_delete: "danger", drop: "danger", insert: "ok", update: "info", bulk_update: "warn" };

export function AuditPanel({ link, onLink, onOpenLogs }: { link: AuditLink; onLink: (l: AuditLink) => void; onOpenLogs: (requestId: string) => void }) {
  const { c } = useAdminUi();
  // A link from elsewhere (a finding, a log line, another screen) is where the filters start, with the period wide
  // open so a followed trail is never cut short. The screen remounts this panel for each new link (its `key`).
  const linked = !!(link.request_id || link.entity_id || link.collection);
  const [range, setRange] = useState<Range>({ key: linked ? "all" : "7d", from: "", to: "" });
  const [group, setGroup] = useState<string>("");
  const [event, setEvent] = useState<string>("");
  const [draft, setDraft] = useState({ q: "", actor_id: "", dealership_id: "", collection: link.collection || "", entity_id: link.entity_id || "", request_id: link.request_id || "" });
  const [applied, setApplied] = useState(draft);
  const [errorsOnly, setErrorsOnly] = useState(false);
  const [open, setOpen] = useState<string | null>(null);
  const [groups, setGroups] = useState<Group[]>([]);
  const [groupsError, setGroupsError] = useState<string | null>(null);
  const [exporting, setExporting] = useState(false);

  useEffect(() => {
    apiFetch("/api/admin/audit/events").then((r: any) => setGroups(r?.groups || []))
      .catch((e: any) => setGroupsError(e?.message || "Couldn't load the list of actions to filter by."));
  }, []);

  const bounds = useMemo(() => rangeBounds(range), [range]);
  const params = { ...applied, event, since: bounds.since, until: bounds.until, errors_only: errorsOnly };
  const held = !!rangeProblem(range);
  const list = usePaged<any>("/api/admin/audit", params, held);
  const events = groups.find((g) => g.group === group)?.events || [];

  const apply = () => setApplied(draft);
  const clear = () => {
    const empty = { q: "", actor_id: "", dealership_id: "", collection: "", entity_id: "", request_id: "" };
    setDraft(empty); setApplied(empty); setEvent(""); setGroup(""); setErrorsOnly(false); setRange({ key: "7d", from: "", to: "" }); onLink({});
  };
  const exportCsv = async () => {
    setExporting(true);
    try {
      const saved = await downloadCsv("/api/admin/audit/export.csv", params, "tradeapp-audit.csv");
      if (saved) toast.success("Export downloaded", "Up to 10,000 rows, newest first. The export is on the audit trail.");
      else toast.warning("Export needs the web admin", "Open the admin cockpit in a browser to download the file.");
    } catch (e: any) {
      toast.error("Couldn't export", e);
    } finally {
      setExporting(false);
    }
  };

  return (
    <View testID="audit-panel">
      <Problem text={groupsError} />
      <Card style={{ marginBottom: 16 }}>
        <View style={{ gap: 12 }}>
          <RangePicker value={range} onChange={setRange} testID="audit-range" />
          {groups.length ? (
            <Chips label="Action" testID="audit-group" value={group as any} onChange={(g) => { setGroup(g); setEvent(""); }}
              options={[{ value: "", label: "Any" }, ...groups.map((g) => ({ value: g.group, label: g.group }))]} />
          ) : null}
          {events.length ? (
            <Chips label={group} testID="audit-event" value={event as any} onChange={setEvent}
              options={[{ value: "", label: "All of these" }, ...events.map((e) => ({ value: e.event, label: e.event.split(".")[1].replace(/_/g, " ") + (e.retired ? " (retired)" : "") }))]} />
          ) : null}
          <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 10, alignItems: "flex-end" }}>
            <Field label="Search" placeholder="summary, person, path" value={draft.q} onChange={(q) => setDraft({ ...draft, q })} onSubmit={apply} testID="audit-q" />
            <Field label="Person (user id)" value={draft.actor_id} onChange={(actor_id) => setDraft({ ...draft, actor_id })} onSubmit={apply} testID="audit-actor" />
            <Field label="Dealership id" value={draft.dealership_id} onChange={(dealership_id) => setDraft({ ...draft, dealership_id })} onSubmit={apply} testID="audit-dealership" />
            <Field label="Record type" placeholder="submissions" width={140} value={draft.collection} onChange={(collection) => setDraft({ ...draft, collection })} onSubmit={apply} testID="audit-collection" />
            <Field label="Record id" value={draft.entity_id} onChange={(entity_id) => setDraft({ ...draft, entity_id })} onSubmit={apply} testID="audit-entity" />
            <Field label="Request id" width={150} value={draft.request_id} onChange={(request_id) => setDraft({ ...draft, request_id })} onSubmit={apply} testID="audit-request" />
          </View>
          <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8, alignItems: "center" }}>
            <Button testID="audit-apply" variant="primary" icon={ListFilter} label="Apply filters" onPress={apply} />
            <Button testID="audit-clear" icon={X} label="Clear" onPress={clear} />
            <Button testID="audit-errors-only" label={errorsOnly ? "Showing entries with an audit error" : "Only entries with an audit error"}
              variant={errorsOnly ? "danger" : "secondary"} onPress={() => setErrorsOnly(!errorsOnly)} />
            <View style={{ flex: 1 }} />
            <Button testID="audit-refresh" icon={RefreshCw} accessibilityLabel="Refresh" onPress={list.reload} />
            <Button testID="audit-export" icon={Download} label="Export CSV" onPress={exportCsv} loading={exporting} disabled={held || Platform.OS !== "web"} />
          </View>
          {linked ? (
            <Text testID="audit-linked" style={{ color: c.textSecondary, fontSize: 12 }}>
              {link.request_id ? `Showing everything one request did (${link.request_id}).` : `Showing the history of ${link.collection || "record"} ${link.entity_id}.`} Clear to see everything again.
            </Text>
          ) : null}
        </View>
      </Card>
      <Problem text={list.error} />
      {!list.items.length && !list.loading && !list.error && !held ? (
        <Card><EmptyState icon={ScrollText} title="Nothing recorded for these filters" detail="Widen the period or clear a filter." /></Card>
      ) : null}
      <View style={{ gap: 8 }}>
        {list.items.map((e) => {
          const expanded = open === e.id;
          const named = e.op === "event" && e.event !== "api.request";
          const title = e.summary || `${e.event}${e.entity_id ? ` · ${e.entity_id}` : ""}`;
          return (
            <Card key={e.id} testID={`audit-row-${e.id}`}>
              <View style={{ flexDirection: "row", gap: 10, alignItems: "flex-start", flexWrap: "wrap" }}>
                {e.error ? <Badge label="audit error" tone="danger" testID={`audit-error-${e.id}`} /> : null}
                <Badge label={named ? e.event : e.op === "event" ? "request" : e.op} tone={named ? "info" : OP_TONE[e.op] || "neutral"} />
                <View style={{ flex: 1, minWidth: 240 }}>
                  <Text style={{ color: c.text, fontSize: 14, fontWeight: named ? "600" : "500" }}>{title}</Text>
                  <Text style={{ color: c.textSecondary, fontSize: 12, marginTop: 4 }}>
                    {when(e.at)} · {e.actor_name || e.actor_type}{e.actor_role ? ` (${e.actor_role})` : ""}{e.path ? ` · ${e.method} ${e.path}` : ""}
                  </Text>
                </View>
                <Button size="small" variant="ghost" testID={`audit-toggle-${e.id}`} label={expanded ? "Hide" : "Details"} onPress={() => setOpen(expanded ? null : e.id)} />
              </View>
              {expanded ? (
                <View style={{ gap: 8, marginTop: 12 }}>
                  <Line label="Record" value={e.entity_id ? `${e.collection} / ${e.entity_id}` : e.collection} mono />
                  <Line label="Dealership" value={e.dealership_id} mono />
                  <Line label="Person" value={[e.actor_name, e.actor_email, e.actor_id].filter(Boolean).join(" · ")} />
                  <Line label="From" value={[e.ip, e.user_agent].filter(Boolean).join(" · ")} />
                  <Line label="Request" value={e.request_id} mono />
                  <Line label="Audit error" value={e.error} />
                  {e.bulk_id ? <Line label="Part of bulk change" value={e.bulk_id} mono /> : null}
                  <Changes changes={e.changes} />
                  <Json value={e.details} />
                  <Json value={e.document} />
                  {e.entity_ids?.length ? <Line label={`Records (${e.count})`} value={e.entity_ids.slice(0, 50).join(", ") + (e.entity_ids.length > 50 ? " …" : "")} mono /> : null}
                  <View style={{ flexDirection: "row", gap: 8, flexWrap: "wrap" }}>
                    {e.request_id ? <Button size="small" icon={Link2} testID={`audit-request-${e.id}`} label="This request" onPress={() => onLink({ request_id: e.request_id })} /> : null}
                    {e.request_id ? <Button size="small" testID={`audit-logs-${e.id}`} label="Its log lines" onPress={() => onOpenLogs(e.request_id)} /> : null}
                    {e.entity_id && e.collection ? <Button size="small" icon={History} testID={`audit-history-${e.id}`} label="Record history" onPress={() => onLink({ collection: e.collection, entity_id: e.entity_id })} /> : null}
                  </View>
                </View>
              ) : null}
            </Card>
          );
        })}
      </View>
      {list.next ? <View style={{ alignItems: "center", marginTop: 16 }}><Button label="Load more" onPress={() => list.more()} loading={list.loading} testID="audit-more" /></View> : null}
    </View>
  );
}
