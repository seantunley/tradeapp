import { DesktopRegister } from "./DesktopRegister";
import React, { useState } from "react";
import { Text, TextInput, View } from "react-native";
import {
  formatDateTime,
  formatSpan,
  issueCount,
  fromStored,
  parseTime,
  resolvedIncidents,
  serviceName,
  type Issue,
} from "../model";
import type { OperationsData } from "../useOperationsData";
import { Button, Card, Empty, Row, Segmented, StatusMark, tint, useOpsStyles } from "../ui";
import { IssueRow } from "./IssueRow";
import { useInsight } from "../noc/useInsight";
import type { StoredIncident } from "../types";

export function IncidentsView({
  ops,
  issues,
  onOpenView,
}: {
  ops: OperationsData;
  issues: Issue[];
  onOpenView: (view: string) => void;
}) {
  const { s, c } = useOpsStyles();
  const [show, setShow] = useState<"open" | "resolved">("open");
  const { data } = ops;
  const nowMs = parseTime(data?.observed_at);
  const resolved = resolvedIncidents(data);
  const storeOn = data?.shared_status === "available";
  const total = issueCount(data, issues);
  const stopped = (data?.shared?.instances ?? []).filter((i) => i.stale).map((i) => i.id);
  // An empty list is an all-clear only from a live reading, with the history (when one is kept) answering.
  const current = !!data && ops.phase === "live";
  const known = current && (storeOn || data?.shared_status === "not_configured");

  return (
    <View style={{ gap: 16 }}>
      {stopped.length > 1 && data?.controls?.can_acknowledge !== false ? <RetireStopped ids={stopped} ops={ops} /> : null}
      {ops.notice ? (
        <View style={[s.card, { padding: 14 }, ops.notice.tone === "error" && { borderColor: c.danger }]}>
          <Text style={[s.body, ops.notice.tone === "error" && { color: c.danger }]}>{ops.notice.text}</Text>
        </View>
      ) : null}

      {data && !storeOn ? (
        <Card>
          <Empty
            icon="information-circle-outline"
            title={
              data.shared_status === "failed"
                ? "Incident history is unavailable right now"
                : "Incidents are not being recorded"
            }
            detail={
              data.shared_status === "failed"
                ? "The operations database is not answering. Problems the server sees right now are still listed below."
                : data.shared_status === "schema_outdated"
                ? (data.shared_problem ?? "The operations database can't be used as it is.") + " Problems the server sees right now are still listed below."
                : "Problems the server sees right now are listed below, but nothing is kept, alerted or acknowledged until the operations database is switched on (OPS_DATABASE_URL)."
            }
          />
        </Card>
      ) : null}

      <Segmented
        label="Which incidents"
        value={show}
        onChange={setShow}
        options={[
          { value: "open", label: "Open", badge: total || undefined },
          { value: "resolved", label: "Resolved" },
        ]}
      />

      {show === "open" && !(storeOn && (data?.shared?.open_total ?? 0) > 100) &&
        <IncidentRegister issues={issues} stale={ops.phase !== "live"} empty={known ? undefined : "Open incidents not known"}/>}
      {storeOn && (show === "resolved" || (data?.shared?.open_total ?? 0) > 100) ?
        <Pages key={show} state={show} ops={ops} onOpenView={onOpenView} issues={issues} /> : show === "open" ? (
        <Card style={issues.length ? { borderColor: c.danger } : undefined}>
          {issues.length ? (
            <View style={{ marginTop: -11, marginBottom: -11 }}>
              {issues.map((issue, i) => (
                <IssueRow
                  key={issue.key}
                  issue={issue}
                  data={data}
                  nowMs={nowMs}
                  first={i === 0}
                  busy={ops.busy}
                  onAction={ops.act}
                  onOpenView={onOpenView}
                />
              ))}
            </View>
          ) : (
            <Empty
              icon={known ? "checkmark-circle-outline" : "time-outline"}
              title={known ? "No open incidents" : "Open incidents not known"}
              detail={known ? "Nothing that is being checked is failing."
                : !data ? (ops.phase === "loading" ? "Waiting for the first reading." : "No reading has arrived yet.")
                  : !current ? "The last reading is out of date. It showed no open incidents."
                    : "The server sees nothing failing right now, but recorded incidents can't be read."}
            />
          )}
        </Card>
      ) : (
        <Card>
          {resolved.length ? (
            <View style={{ marginTop: -11, marginBottom: -11 }}>
              {resolved.map((incident, i) => {
                const opened = parseTime(incident.opened_at);
                const closed = parseTime(incident.resolved_at);
                return (
                  <Row key={incident.id} first={i === 0}>
                    <StatusMark level="ok" />
                    <View style={{ flex: 1, gap: 2 }}>
                      <Text style={s.body}>{fromStored(incident).title}</Text>
                      <Text style={s.meta}>
                        {serviceName(incident.service)}, {incident.severity}
                        {opened != null && closed != null ? ", lasted " + formatSpan(opened, closed) : ""}
                      </Text>
                    </View>
                    <Text style={[s.meta, s.number, { color: c.textSecondary }]}>
                      Resolved {formatDateTime(closed)}
                    </Text>
                  </Row>
                );
              })}
            </View>
          ) : (
            <Empty
              icon="time-outline"
              title={known ? "No resolved incidents" : "Resolved incidents not known"}
              detail={storeOn ? "Resolved incidents are kept for 90 days." : undefined}
            />
          )}
        </Card>
      )}
    </View>
  );
}

type Cursor = { last_seen: string; id: string };
type Page = { incidents: StoredIncident[]; next: Cursor | null };

function Pages({ state, ops, issues, onOpenView }: { state: "open" | "resolved"; ops: OperationsData; issues: Issue[];
  onOpenView: (id: string) => void }) {
  const {s,c} = useOpsStyles();
  const [stack, setStack] = useState<Cursor[]>([]);
  const before = stack[stack.length-1];
  const q = before ? "&before_seen="+encodeURIComponent(before.last_seen)+"&before_id="+encodeURIComponent(before.id) : "";
  const page = useInsight<Page>("/api/operations/incidents?state="+state+q, 60000);
  const next = page.data?.next;
  const now = parseTime(ops.data?.observed_at);
  const actions = <View style={{flexDirection:"row", gap:10, alignItems:"center", flexWrap:"wrap"}}>
    <Button label="Previous" disabled={!before} onPress={()=>setStack(a=>a.slice(0,-1))}/>
    <Text style={s.meta}>Page {stack.length+1}</Text>
    <Button label="Next" disabled={!next || page.failing} onPress={()=>next && setStack(a=>[...a,next])}/>
    <Button label="Reload list" onPress={page.reload} />
  </View>;
  return <View style={{ gap: 16 }}>
    <IncidentRegister issues={(page.data?.incidents ?? []).map(row => fromStored(row, ops.data ?? undefined))} resolved={state === "resolved"} stale={page.failing}
      empty={page.data ? undefined : page.failing ? "Could not read the incidents" : "Loading incidents…"}/>
    <Card title={state === "resolved" ? "Resolved incidents" : "Recorded incidents"} hint="Most recent activity first">
    {actions}
    {page.failing && <Text style={[s.hint,{color:c.warning}]}>Could not update this page. Reload to retry.</Text>}
    {!page.data && !page.failing && <Text style={s.meta}>Loading incidents…</Text>}
    {page.data?.incidents.length===0 && <Text style={s.meta}>No {state} incidents on this page.</Text>}
    {page.data?.incidents.map(record=>{
      const issue = fromStored(record, ops.data ?? undefined);
      return state==="open" ? <IssueRow key={record.id} issue={issue} data={ops.data} nowMs={now} busy={ops.busy || page.failing}
        onAction={async (...args)=>{ const result=await ops.act(...args); page.reload(); return result; }} onOpenView={onOpenView}/> :
        <Row key={record.id}><StatusMark level="ok"/><View style={{flex:1}}>
          <Text style={s.bodyStrong}>{issue.title}</Text>
          <Text style={s.meta}>{serviceName(record.service)} · {record.severity} · {formatDateTime(issue.openedAt)} – {formatDateTime(parseTime(record.resolved_at))}</Text>
          {record.notified_at && <Text style={s.meta}>Webhook accepted · {formatDateTime(parseTime(record.notified_at))}</Text>}
          {record.acknowledged_at && <Text style={s.meta}>Acknowledged {record.acknowledged_by ?? ""} · {formatDateTime(parseTime(record.acknowledged_at))} {record.acknowledged_note ?? ""}</Text>}
        </View></Row>;
    })}
    {(page.data?.incidents.length??0)>12 && actions}
    {state==="open" && issues.filter(i=>!i.incidentId).map(i=><View key={i.key}>
      <Text style={s.meta}>Live observation · may also appear in recorded incidents</Text>
      <IssueRow issue={i} data={ops.data} nowMs={now} busy={ops.busy} onAction={ops.act} onOpenView={onOpenView}/>
    </View>)}
  </Card></View>;
}

function IncidentRegister({ issues, stale, resolved, empty }: { issues: Issue[]; stale: boolean; resolved?: boolean; empty?: string }) {
  return <DesktopRegister title="Incident register" panel="Confirm recovery" icon="pulse-outline" stale={stale}
    columns={["Incident","Priority","State","Opened"]} period={resolved ? "Resolved" : "Open"}
    guide="Compare the affected workflow with the minutes before and after the incident. Verify that alert delivery recovered before closing the investigation."
    link={["runbooks","Runbooks"]} empty={empty ?? (resolved ? "No resolved incidents to display" : "No open incidents to display")}
    rows={issues.map(i => ({ id:i.key,values:[i.title,i.severity,resolved ? "Resolved" : i.acknowledged ? "Acknowledged" : "Open",formatDateTime(i.openedAt)],
      accent:2,level:resolved ? "ok" : i.severity === "P1" ? "down" : "warn",note:i.message }))}/>;
}

/** Several servers have stopped reporting (a release replaced them, or they crashed): retire them all at once. */
function RetireStopped({ ids, ops }: { ids: string[]; ops: OperationsData }) {
  const count = ids.length;
  const { s, c } = useOpsStyles();
  const [reason, setReason] = useState("");
  return (
    <View style={[s.card, { padding: 14, gap: 8, borderLeftWidth: 6, borderLeftColor: c.info, backgroundColor: tint(c.info, 0.08) }]}>
      <Text style={[s.bodyStrong, { color: c.info }]}>{count} servers have stopped reporting</Text>
      <Text style={s.hint}>
        Retiring removes their leftover records and closes everything they raised. It does not stop or change any running
        server, and a server that reports again registers itself again. Only these servers are retired; if one has
        come back meanwhile, nothing is. Needs a security operator signed in with a passkey or authenticator code.
      </Text>
      <View style={{ flexDirection: "row", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
        <TextInput testID="ops-retire-all-reason" value={reason} onChangeText={setReason} maxLength={500}
          accessibilityLabel="Reason for retiring the stopped servers" placeholder="Reason, for example: replaced by the 14:00 release"
          placeholderTextColor={c.textDisabled}
          style={[s.body, { flex: 1, minWidth: 220, minHeight: 40, paddingHorizontal: 12, borderRadius: 8, borderWidth: 1,
            borderColor: c.borderLight, backgroundColor: c.inputBg }]} />
        <Button testID="ops-retire-all" label={"Retire all " + count} primary disabled={ops.busy || reason.trim().length < 5}
          onPress={() => void ops.retireStopped(ids, reason.trim()).then((done) => { if (done !== false) setReason(""); })} />
      </View>
    </View>
  );
}
