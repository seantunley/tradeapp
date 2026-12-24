import { Ionicons } from "@expo/vector-icons";
import React, { useState } from "react";
import { Pressable, Text, TextInput, View } from "react-native";
import { apiFetch } from "@/src/api";
import { radius } from "@/src/theme";
import { formatClock, formatSpan, serviceName, type Issue } from "../model";
import { explainIssue } from "../noc/explain";
import type { IncidentAction, IncidentActionRecord, Snapshot } from "../types";
import { Button, StatusMark, useLayout, useOpsStyles } from "../ui";
import { FixForm, refusal, remediate, type Remediation } from "../remediation";

function metaLine(issue: Issue, nowMs: number | null): string {
  const parts = [serviceName(issue.service), issue.severity];
  if (issue.instance) parts.push("server " + issue.instance.slice(0, 6));
  if (issue.openedAt != null && nowMs != null) parts.push("started " + formatSpan(issue.openedAt, nowMs) + " ago");
  if (issue.alert === "sent") parts.push("alert accepted by webhook");
  if (issue.alert === "retrying") parts.push("alert not delivered yet");
  if (issue.alert === "failed") parts.push("ALERT FAILED to send");
  if (issue.handedOver) parts.push("its server stopped; waiting for the replacement to confirm");
  if (issue.unconfirmedSince != null) parts.push("not seen since " + formatClock(issue.unconfirmedSince) + ", recovery not confirmed yet");
  return parts.join(", ");
}

/**
 * One problem. Tap it for what it means, the evidence from the server that raised it, and what to do, with the
 * view that shows it, acknowledgement, and retiring a server that has stopped reporting.
 */
export function IssueRow({
  issue,
  data,
  nowMs,
  first,
  busy,
  onAction,
  onOpenView,
}: {
  issue: Issue;
  data: Snapshot | null;
  nowMs: number | null;
  first?: boolean;
  busy: boolean;
  onAction: (kind: IncidentAction, incidentId: string, reason?: string, instance?: string) => Promise<void | boolean>;
  onOpenView?: (view: string) => void;
}) {
  const { s, c } = useOpsStyles();
  const { compact } = useLayout();
  const [open, setOpen] = useState(false);
  const [retiring, setRetiring] = useState(false);
  const [acking, setAcking] = useState(false);
  const [reason, setReason] = useState("");
  const [history, setHistory] = useState<IncidentActionRecord[] | null>(null);
  const [historyFailed, setHistoryFailed] = useState(false);
  const [operators, setOperators] = useState<Remediation["operators"] | null>(null);
  const [assignee, setAssignee] = useState<string | null>(null);
  const [assignError, setAssignError] = useState<string | null>(null);
  const id = issue.incidentId;
  const stopped = "server " + (issue.instance ?? "").slice(0, 6);
  const why = open ? explainIssue(issue, data, nowMs) : null;
  const cancel = () => {
    setRetiring(false);
    setAcking(false);
    setReason("");
  };
  const loadHistory = () => {
    if (!id) return;
    setHistoryFailed(false);
    apiFetch(`/api/operations/incidents/${encodeURIComponent(id)}/actions`).then(
      (r: { actions: IncidentActionRecord[] }) => setHistory(r.actions),
      () => { setHistory(null); setHistoryFailed(true); },
    );
  };
  const toggle = () => {
    const next = !open;
    setOpen(next);
    if (next) loadHistory();
  };

  return (
    <View style={[s.row, first && s.rowFirst, { flexDirection: "column", alignItems: "stretch", gap: 10 }]}>
      <View style={{ flexDirection: compact ? "column" : "row", alignItems: compact ? "stretch" : "center", gap: 12 }}>
        <Pressable
          testID={"ops-issue-" + issue.key}
          accessibilityRole="button"
          accessibilityState={{ expanded: open }}
          accessibilityHint="Shows what it means and what to do"
          onPress={toggle}
          style={({ pressed }) => [{ flex: 1, flexDirection: "row", gap: 12, alignItems: "flex-start" }, pressed && s.pressed]}
        >
          <View style={{ paddingTop: 5 }}>
            <StatusMark level={issue.severity <= "P1" ? "down" : "warn"} />
          </View>
          <View style={{ flex: 1, gap: 2 }}>
            <Text style={s.bodyStrong}>{issue.title}</Text>
            <Text style={s.meta}>{metaLine(issue, nowMs)}</Text>
          </View>
          <Ionicons name={open ? "chevron-up" : "chevron-down"} size={16} color={c.textSecondary} style={{ paddingTop: 3 }} />
        </Pressable>
        {id ? (
          <View style={{ alignItems: "flex-start", paddingLeft: compact ? 22 : 0 }}>
            {issue.acknowledged ? (
              <Text testID={"ops-acked-" + id} style={[s.meta, { fontWeight: "600" }]}>
                Acknowledged{issue.acknowledgedBy ? " by " + issue.acknowledgedBy : ""}
              </Text>
            ) : data?.controls?.can_acknowledge === false ? <Text style={s.meta}>Operator access required</Text> : !acking ? (
              <Button testID={"ops-ack-" + id} label="Acknowledge" disabled={busy} onPress={() => setAcking(true)} />
            ) : null}
            {data?.controls?.can_acknowledge !== false && !operators ? (
              <View style={{ marginTop: 6 }}>
                <Button testID={"ops-assign-" + id} label="Assign" disabled={busy} onPress={() => {
                  setAssignError(null);
                  apiFetch("/api/operations/remediation").then(
                    (r: Remediation) => setOperators(r.operators),
                    (e: unknown) => setAssignError(refusal(e)),
                  );
                }} />
              </View>
            ) : null}
          </View>
        ) : null}
      </View>
      {issue.acknowledged && issue.acknowledgedNote ? (
        <Text style={[s.meta, { paddingLeft: 22 }]}>&ldquo;{issue.acknowledgedNote}&rdquo;</Text>
      ) : null}
      {assignError && !operators ? <Text style={[s.meta, { paddingLeft: 22, color: c.danger }]}>{assignError}</Text> : null}
      {operators && id ? (
        <View testID={"ops-assign-form-" + id} style={{ paddingLeft: 22, gap: 8 }}>
          <Text style={s.meta}>Who takes it? Only operators who can act now are listed.</Text>
          <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
            {operators.map((o) => (
              <Button key={o.id} testID={"ops-assign-to-" + o.id} label={o.name || o.email} primary={assignee === o.id}
                onPress={() => setAssignee(o.id)} />
            ))}
          </View>
          <FixForm testID={"ops-assign-" + id}
            intro="Recorded in the incident's history with your name and the time. It doesn't acknowledge or close the incident."
            placeholder="For example: please check the storage provider's status"
            actions={[{ label: "Assign", primary: true, run: (note, generation) => assignee
              ? remediate("/api/operations/incidents/assign", { incident_id: id, assignee_id: assignee, note }, generation)
              : Promise.resolve("Pick who takes it first.") }]}
            onDone={() => { setOperators(null); setAssignee(null); if (open) loadHistory(); }}
            onCancel={() => { setOperators(null); setAssignee(null); }} />
        </View>
      ) : null}
      {acking && id && !issue.acknowledged && data?.controls?.can_acknowledge !== false ? (
        <View style={{ paddingLeft: 22, gap: 8 }}>
          <Text style={s.meta}>Include the owner, what they are checking and the next update time. Your name and the time are recorded.</Text>
          <TextInput
            testID={"ops-ack-note-" + id}
            accessibilityLabel="Acknowledgement note"
            value={reason}
            onChangeText={setReason}
            maxLength={500}
            placeholder="Sam is checking storage. Next update at 15:30 SAST."
            placeholderTextColor={c.textDisabled}
            style={[s.body, { minHeight: 40, paddingHorizontal: 12, borderRadius: radius.sm + 2, borderWidth: 1,
              borderColor: c.borderLight, backgroundColor: c.inputBg }]}
          />
          <View style={{ flexDirection: "row", gap: 8 }}>
            <Button
              testID={"ops-ack-confirm-" + id}
              label="Acknowledge"
              primary
              disabled={busy || reason.trim().length < 3}
              onPress={async () => {
                if (await onAction("acknowledge", id, reason.trim()) !== false) cancel();
              }}
            />
            <Button label="Cancel" onPress={cancel} />
          </View>
        </View>
      ) : null}

      {why ? (
        <View style={{ paddingLeft: 22, gap: 12 }}>
          <Text style={s.body}>{why.meaning}</Text>
          <View style={{ gap: 4 }}>
            <Text style={[s.meta, { fontWeight: "700", textTransform: "uppercase" }]}>Evidence</Text>
            {why.evidence.map((line, i) => (
              <Text key={i} style={[s.body, s.number, { color: c.textSecondary }]}>{line}</Text>
            ))}
          </View>
          <View style={{ gap: 4 }}>
            <Text style={[s.meta, { fontWeight: "700", textTransform: "uppercase" }]}>What to do</Text>
            {why.steps.map((step, i) => (
              <Text key={i} style={s.body}>{i + 1}. {step}</Text>
            ))}
          </View>
          {historyFailed && <Text style={s.meta}>Action history unavailable. Reopen to retry.</Text>}
          {history && history.length ? (
            <View testID={"ops-history-" + id} style={{ gap: 4 }}>
              <Text style={[s.meta, { fontWeight: "700", textTransform: "uppercase" }]}>History</Text>
              {history.map((h, i) => (
                <Text key={i} style={s.meta}>
                  {formatClock(Date.parse(h.at))} {h.action === "assign" ? "assigned" : h.action} by {h.actor_email || h.actor_id}{h.reason ? (h.action === "assign" ? " " : ": ") + h.reason : ""}
                </Text>
              ))}
            </View>
          ) : null}
          {!retiring ? (
            <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
              {why.view && onOpenView ? <Button label={why.view.label} onPress={() => onOpenView(why.view!.id)} /> : null}
              {why.retirable && id && data?.controls?.can_acknowledge !== false ? (
                <Button testID={"ops-retire-" + id} label={"Retire " + stopped} disabled={busy} onPress={() => setRetiring(true)} />
              ) : null}
            </View>
          ) : (
            <View style={{ gap: 8 }}>
              <Text style={s.meta}>
                This removes the leftover record of {stopped}, which is no longer running, and closes everything it
                raised. It does not stop, restart or change any running server; the server could not be retired if it
                were still reporting. Say why, for the audit record.
              </Text>
              <TextInput
                accessibilityLabel="Reason for retiring the server"
                value={reason}
                onChangeText={setReason}
                maxLength={500}
                placeholder="For example: restarted after the 14:00 release"
                placeholderTextColor={c.textDisabled}
                style={[s.body, { minHeight: 40, paddingHorizontal: 12, borderRadius: radius.sm + 2, borderWidth: 1,
                  borderColor: c.borderLight, backgroundColor: c.inputBg }]}
              />
              <View style={{ flexDirection: "row", gap: 8 }}>
                <Button
                  label={"Retire " + stopped}
                  primary
                  disabled={busy || reason.trim().length < 5}
                  onPress={async () => {
                    if (id && await onAction("close-retired", id, reason.trim(), issue.instance ?? undefined) !== false) cancel();
                  }}
                />
                <Button label="Cancel" onPress={cancel} />
              </View>
            </View>
          )}
        </View>
      ) : null}
    </View>
  );
}
