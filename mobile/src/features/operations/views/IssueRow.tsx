import React, { useState } from "react";
import { Pressable, Text, TextInput, View } from "react-native";
import { radius } from "@/src/theme";
import { formatSpan, serviceName, type Issue } from "../model";
import type { IncidentAction } from "../types";
import { Button, StatusMark, useLayout, useOpsStyles } from "../ui";

function metaLine(issue: Issue, nowMs: number | null): string {
  const parts = [serviceName(issue.service), issue.severity];
  if (issue.openedAt != null && nowMs != null) parts.push("started " + formatSpan(issue.openedAt, nowMs) + " ago");
  if (issue.alert === "sent") parts.push("on-call alerted");
  if (issue.alert === "retrying") parts.push("alert not delivered yet");
  return parts.join(", ");
}

/**
 * One problem: what is wrong, where, since when, and the one thing to do about it. `manage` adds the rarely
 * needed manual close, kept behind a link because it only applies to a server instance that has been shut down.
 */
export function IssueRow({
  issue,
  nowMs,
  first,
  busy,
  manage,
  onAction,
}: {
  issue: Issue;
  nowMs: number | null;
  first?: boolean;
  busy: boolean;
  manage?: boolean;
  onAction: (kind: IncidentAction, incidentId: string, reason?: string) => Promise<void>;
}) {
  const { s, c } = useOpsStyles();
  const { compact } = useLayout();
  const [closing, setClosing] = useState(false);
  const [reason, setReason] = useState("");
  const id = issue.incidentId;
  const action = !id ? null : issue.acknowledged ? (
    <Text style={[s.meta, { fontWeight: "600" }]}>Acknowledged</Text>
  ) : (
    <Button
      testID={"ops-ack-" + id}
      label="Acknowledge"
      disabled={busy}
      onPress={() => void onAction("acknowledge", id)}
    />
  );
  return (
    <View style={[s.row, first && s.rowFirst, { flexDirection: "column", alignItems: "stretch", gap: 10 }]}>
      <View style={{ flexDirection: compact ? "column" : "row", alignItems: compact ? "stretch" : "center", gap: 12 }}>
        <View style={{ flex: 1, flexDirection: "row", gap: 12, alignItems: "flex-start" }}>
          <View style={{ paddingTop: 5 }}>
            <StatusMark level={issue.severity <= "P1" ? "down" : "warn"} />
          </View>
          <View style={{ flex: 1, gap: 2 }}>
            <Text style={s.bodyStrong}>{issue.title}</Text>
            <Text style={s.meta}>{metaLine(issue, nowMs)}</Text>
          </View>
        </View>
        {action ? <View style={{ alignItems: "flex-start", paddingLeft: compact ? 22 : 0 }}>{action}</View> : null}
      </View>
      {manage && id && !closing ? (
        <Pressable
          accessibilityRole="button"
          onPress={() => setClosing(true)}
          style={{ alignSelf: "flex-start", paddingLeft: 22 }}
        >
          <Text style={[s.meta, { textDecorationLine: "underline" }]}>Server was shut down? Close manually</Text>
        </Pressable>
      ) : null}
      {manage && id && closing ? (
        <View style={{ paddingLeft: 22, gap: 8 }}>
          <Text style={s.meta}>
            Closing only works once the server instance that raised this has been shut down. Say why, for the audit
            record.
          </Text>
          <TextInput
            accessibilityLabel="Reason for closing"
            value={reason}
            onChangeText={setReason}
            maxLength={500}
            placeholder="For example: instance replaced in the 14:00 release"
            placeholderTextColor={c.textDisabled}
            style={[
              s.body,
              {
                minHeight: 40,
                paddingHorizontal: 12,
                borderRadius: radius.sm + 2,
                borderWidth: 1,
                borderColor: c.borderLight,
                backgroundColor: c.inputBg,
              },
            ]}
          />
          <View style={{ flexDirection: "row", gap: 8 }}>
            <Button
              label="Close incident"
              primary
              disabled={busy || reason.trim().length < 5}
              onPress={() => {
                void onAction("close-retired", id, reason.trim());
                setClosing(false);
                setReason("");
              }}
            />
            <Button
              label="Cancel"
              onPress={() => {
                setClosing(false);
                setReason("");
              }}
            />
          </View>
        </View>
      ) : null}
    </View>
  );
}
