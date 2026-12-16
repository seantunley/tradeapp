import React from "react";
import { Text, View } from "react-native";
import { formatDateTime, parseTime, type Level } from "../model";
import { useThresholds } from "../noc/shared";
import { levelFor } from "../noc/thresholds";
import type { Encryption, EncryptionCheck, Topology } from "../noc/types";
import { useInsight } from "../noc/useInsight";
import { Card, Empty, StatusLabel, useLayout, useOpsStyles } from "../ui";

const STATUS: Record<EncryptionCheck["status"], [Level, string]> = {
  ok: ["ok", "Encrypted / present"], warn: ["warn", "Attention"], fail: ["down", "Failing"],
  provider: ["none", "Provider-managed"], not_required: ["none", "Not required by policy"], not_measured: ["none", "Not measured"],
};

/** Encryption checked from the server, and backup status: what protects the data if something goes wrong. */
export function ProtectionView() {
  const { s, c } = useOpsStyles();
  const { wide } = useLayout();
  const { th } = useThresholds();
  const enc = useInsight<Encryption>("/api/operations/encryption", 60000);
  const topo = useInsight<Topology>("/api/operations/topology", 60000);
  const backups = topo.data?.nodes.find((n) => n.id === "backups");
  const evidence = backups?.recovery;
  const when = (time?: number | null) => time ? formatDateTime(time * 1000) + " SAST" : "No evidence";

  return (
    <View style={{ flexDirection: wide ? "row" : "column", gap: 16, alignItems: "flex-start" }}>
      <Card title="Encryption" style={wide ? { flex: 3 } : undefined}
        hint={enc.data ? `Checked ${formatDateTime(parseTime(enc.data.checked_at))}. Secrets are reported as present or absent, never shown.` : undefined}>
        {enc.data ? enc.data.checks.map((ch) => {
          const [level, label] = ch.days_left != null
            ? [levelFor(th, "cert_days", ch.days_left), STATUS[ch.status][1]] as [Level, string]
            : STATUS[ch.status] ?? ["none", ch.status];
          return (
            <View key={ch.id} testID={`enc-${ch.id}`} style={{ paddingVertical: 9, borderBottomWidth: 1, borderColor: c.borderLight, gap: 3 }}>
              <View style={{ flexDirection: "row", alignItems: "center", gap: 10 }}>
                <Text style={[s.bodyStrong, { flex: 1 }]}>{ch.label}</Text>
                <StatusLabel level={level} label={label} />
              </View>
              {ch.detail ? <Text style={s.meta}>{ch.detail}</Text> : null}
            </View>
          );
        }) : <Empty icon="lock-closed-outline" title={enc.failing ? "Encryption status unavailable. Retrying." : "Checking encryption"} />}
      </Card>
      <Card title="Backups" style={wide ? { flex: 2 } : undefined}
        hint="Database provider recovery, independent encrypted copies and restore exercises are separate checks.">
        {backups?.status === "planned" ? (
          <View testID="backups-planned" style={{ gap: 8 }}>
            <StatusLabel level="none" label="Planned: not reporting yet" />
            <Text style={s.body}>{`Needs: ${backups.needs}.`}</Text>
            <Text style={s.meta}>
              The database is hosted separately from the API. For the Neon deployment, verify recovery retention in Neon, not Railway. An API container backup does not protect PostgreSQL.
            </Text>
          </View>
        ) : backups ? (
          <StatusLabel level={topo.failing ? "warn" : backups.status === "failed" ? "down" :
            backups.status === "degraded" ? "warn" : evidence && backups.status === "healthy" ? "ok" : "none"}
            label={topo.failing ? "Refresh failed · showing the last reading" : backups.source} />
        ) : <Empty icon="archive-outline" title={topo.failing ? "Backup status unavailable. Retrying." : "Loading"} />}
        {evidence ? (
          <View testID="recovery-evidence" style={{ gap: 8 }}>
            <Text style={s.body}>{evidence.action}</Text>
            <Text style={s.meta}>Encrypted copy to Cape Town · {when(evidence.copied)}</Text>
            <Text style={s.body}>Last verified recovery point · {when(evidence.point)}</Text>
            <Text style={s.meta}>Restore passed · {when(evidence.restored)}</Text>
            {evidence.restored ? <Text style={s.meta}>
              {evidence.tables} tables · {evidence.rows?.toLocaleString()} rows · {evidence.objects} files · {evidence.mirrored} mirrored
            </Text> : null}
            <Text style={s.body}>Media fallback · {evidence.enabled ? "Enabled" : "Off"}</Text>
            <Text style={s.meta}>Since this server started · {evidence.served} served · {evidence.errors} failed</Text>
            {evidence.last_served ? <Text style={s.meta}>Last fallback · {when(evidence.last_served)}</Text> : null}
            {evidence.errors > 0 ? <Text style={s.body}>Check R2 availability, mirror age and key access before retrying the download.</Text> : null}
          </View>
        ) : backups && backups.status !== "planned" ? (
          <Text style={s.meta}>No verified restore evidence. A reachable endpoint alone cannot confirm recovery.</Text>
        ) : null}
      </Card>
    </View>
  );
}
