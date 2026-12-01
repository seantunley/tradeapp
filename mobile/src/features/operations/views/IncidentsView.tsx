import React, { useState } from "react";
import { Text, TextInput, View } from "react-native";
import {
  formatDateTime,
  formatSpan,
  issueTitle,
  parseTime,
  resolvedIncidents,
  serviceName,
  type Issue,
} from "../model";
import type { OperationsData } from "../useOperationsData";
import { Button, Card, Empty, Row, Segmented, StatusMark, tint, useOpsStyles } from "../ui";
import { IssueRow } from "./IssueRow";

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
  const stopped = (data?.shared?.instances ?? []).filter((i) => i.stale).map((i) => i.id);

  return (
    <View style={{ gap: 16 }}>
      {stopped.length > 1 ? <RetireStopped ids={stopped} ops={ops} /> : null}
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
          { value: "open", label: "Open", badge: issues.length || undefined },
          { value: "resolved", label: "Resolved" },
        ]}
      />

      {show === "open" ? (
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
              icon="checkmark-circle-outline"
              title="No open incidents"
              detail={data ? "Nothing that is being checked is failing." : "Waiting for the first reading."}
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
                      <Text style={s.body}>{issueTitle(incident.service, incident.message)}</Text>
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
              title="No resolved incidents"
              detail={storeOn ? "Resolved incidents are kept for 90 days." : undefined}
            />
          )}
        </Card>
      )}
    </View>
  );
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
          onPress={() => void ops.retireStopped(ids, reason.trim()).then(() => setReason(""))} />
      </View>
    </View>
  );
}
