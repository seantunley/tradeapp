/**
 * Audit and logs (admin): the one place for what was recorded and what went wrong.
 *
 *   Findings      what the log scans found, open until someone acknowledges each (#293)
 *   Audit trail   every change, filtered and followed from record to request (#291)
 *   System log    every warning and error, the app's own reports included (#290, #291)
 *   Reports       a period as tables, exportable (#292)
 *   Trail health  is the recording itself working (#280, #284, #286)
 *   Trash         deleted records, restorable
 *
 * Deep links: /governance?tab=audit&collection=submissions&entity_id=<id> opens a record's history;
 * ?tab=audit&request_id=<id> everything one request did; ?tab=system&request_id=<id> its log lines.
 */
import React, { useState } from "react";
import { Text } from "react-native";
import { useLocalSearchParams } from "expo-router";
import { useAuth } from "@/src/context/AuthContext";
import { AdminPage, PageHeader, Tabs } from "@/src/features/admin-shell/ui";
import { AuditPanel, type AuditLink } from "./AuditPanel";
import { FindingsPanel, type Summary } from "./FindingsPanel";
import { HealthPanel } from "./HealthPanel";
import { ReportsPanel } from "./ReportsPanel";
import { SystemLogPanel } from "./SystemLogPanel";
import { TrashPanel } from "./TrashPanel";

type Tab = "findings" | "audit" | "system" | "reports" | "health" | "trash";
const TABS: Tab[] = ["findings", "audit", "system", "reports", "health", "trash"];
const LABEL: Record<Tab, string> = { findings: "Findings", audit: "Audit trail", system: "System log", reports: "Reports", health: "Trail health", trash: "Trash" };

export default function GovernanceScreen() {
  const { user } = useAuth();
  const params = useLocalSearchParams<{ tab?: string; rule?: string; seen?: string; collection?: string; entity_id?: string; request_id?: string }>();
  const first = (v?: string | string[]) => (Array.isArray(v) ? v[0] : v) || "";
  // A deep link from another admin screen (a submission's "History", a pasted request id) decides where this opens.
  const fromLink = () => {
    const linkedTab = first(params.tab) as Tab;
    const collection = first(params.collection), entity_id = first(params.entity_id), request_id = first(params.request_id);
    const toLogs = linkedTab === "system" && !!request_id;
    const toAudit = !toLogs && !!(collection || entity_id || request_id);
    return { tab: TABS.includes(linkedTab) ? linkedTab : toAudit ? ("audit" as Tab) : ("findings" as Tab),
      auditLink: (toAudit ? { collection, entity_id, request_id } : {}) as AuditLink, logRequest: toLogs ? request_id : "" };
  };
  const rule = first(params.rule), seenAt = first(params.seen);
  const scan = first(params.tab) === "findings" && /^[a-z_]{1,48}$/.test(rule) && /^[0-9]{10}$/.test(seenAt)
    ? { rule, at: Number(seenAt) * 1000 } : undefined;
  const signature = [params.tab, params.rule, params.seen, params.collection, params.entity_id, params.request_id].map(first).join("|");
  const [start] = useState(fromLink);
  const [tab, setTab] = useState<Tab>(start.tab);
  const [auditLink, setAuditLink] = useState<AuditLink>(start.auditLink);
  const [logRequest, setLogRequest] = useState(start.logRequest);
  const [summary, setSummary] = useState<Summary | null>(null);
  const [seen, setSeen] = useState(signature);
  if (seen !== signature) {  // the link changed while the screen was open: follow it
    const next = fromLink();
    setSeen(signature);
    setTab(next.tab);
    setAuditLink(next.auditLink);
    setLogRequest(next.logRequest);
  }

  if (user?.role !== "admin") {
    return <AdminPage testID="governance-denied"><Text>Admins only.</Text></AdminPage>;
  }
  const openAudit = (link: AuditLink) => { setAuditLink(link); setTab("audit"); };
  const openLogs = (requestId: string) => { setLogRequest(requestId); setTab("system"); };

  return (
    <AdminPage scroll testID="governance">
      <PageHeader title="Audit and logs"
        description="What was recorded, what went wrong, and what the scans found. Nothing here fails silently: a problem is shown until someone deals with it." />
      <Tabs<Tab> label="Audit and logs sections" value={tab} onChange={setTab}
        options={TABS.map((t) => ({ value: t, label: LABEL[t], testID: `governance-tab-${t}`,
          ...(t === "findings" && summary ? { count: summary.open } : {}) }))} />
      {tab === "findings" ? <FindingsPanel key={signature} initialScan={scan} onSummary={setSummary} onOpenEntry={openAudit} /> : null}
      {tab === "audit" ? <AuditPanel key={JSON.stringify(auditLink)} link={auditLink} onLink={setAuditLink} onOpenLogs={openLogs} /> : null}
      {tab === "system" ? <SystemLogPanel key={logRequest} requestId={logRequest} onOpenRequest={(id) => openAudit({ request_id: id })} onClearRequest={() => setLogRequest("")} /> : null}
      {tab === "reports" ? <ReportsPanel /> : null}
      {tab === "health" ? <HealthPanel /> : null}
      {tab === "trash" ? <TrashPanel /> : null}
    </AdminPage>
  );
}
