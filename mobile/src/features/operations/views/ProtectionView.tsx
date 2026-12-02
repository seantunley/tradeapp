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
          <StatusLabel level={backups.status === "healthy" ? "ok" : backups.status === "failed" ? "down" : "none"}
            label={`${backups.status} · ${backups.source}`} />
        ) : <Empty icon="archive-outline" title={topo.failing ? "Backup status unavailable. Retrying." : "Loading"} />}
        {backups?.status === "healthy" ? <Text style={s.meta}>Configured probe passed; this alone does not attest to a backup or restore date.</Text> : null}
        <Text style={s.meta}>Protected resource: primary PostgreSQL database.</Text>
        <Text style={s.meta}>Last successful backup: not reported by this endpoint.</Text>
        <Text style={s.meta}>Independent encrypted copy: not reported by this endpoint.</Text>
        <Text style={s.meta}>Last restore exercise: not reported by this endpoint.</Text>
      </Card>
    </View>
  );
}
