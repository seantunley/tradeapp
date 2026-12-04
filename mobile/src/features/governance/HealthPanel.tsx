/**
 * Trail health (#280, #284, #286): is the recording itself working. Whether the trail is append-only at the
 * database, when it was last sealed and verified, and every counter of something that went wrong with the trail or
 * the logs since this server started. Zeros are the healthy answer; anything else is shown in red, not hidden.
 */
import React, { useCallback, useState } from "react";
import { Text, View } from "react-native";
import { RefreshCw, ShieldCheck } from "lucide-react-native";
import { apiFetch } from "@/src/api";
import { useLoadOnOpen } from "@/src/hooks/useLoadOnOpen";
import { toast } from "@/src/components/feedback/toast";
import { Badge, Button, Card, useAdminUi } from "@/src/features/admin-shell/ui";
import { when } from "./data";
import { Line, Problem } from "./parts";

const COUNTERS: [string, string][] = [
  ["events_lost", "Audit events lost"], ["events_waiting", "Audit events waiting to be written"],
  ["event_write_failures", "Audit events that failed to write at first"], ["events_written_late", "Audit events written late"],
  ["degraded_entries", "Audit entries that could not be built in full"], ["system_log_write_failures", "System log lines that could not be stored"],
  ["early_log_records_dropped", "Log lines from start-up that were dropped"],
];
const CHECKS: Record<string, string> = { origin_gate: "Origin gate", size_limit: "Request size limit", session_cookie: "Session cookie check" };

export function HealthPanel() {
  const { c } = useAdminUi();
  const [health, setHealth] = useState<any>(null);
  const [error, setError] = useState<string | null>(null);
  const [verifying, setVerifying] = useState(false);

  const request = useCallback((): Promise<any> => apiFetch("/api/admin/governance/health"), []);
  const got = (h: any) => { setHealth(h); setError(null); };
  const failed = (e: any) => setError(e?.message || "Couldn't load the trail's health.");
  useLoadOnOpen<any>(request, { apply: got, fail: failed });
  const load = async () => {
    try { got(await request()); } catch (e) { failed(e); }
  };

  const verify = async () => {
    setVerifying(true);
    try {
      const r = await apiFetch("/api/admin/audit/verify", { method: "POST" });
      if (r.ok) toast.success("Audit trail verified", `${r.checked} sealed entries intact.`);
      else toast.error("Audit trail verification failed", `${r.altered_count} altered, ${r.missing_count} missing, ${r.chain_breaks} chain break(s).`);
      await load();
    } catch (e: any) {
      toast.error("Couldn't verify the audit trail", e);
    } finally {
      setVerifying(false);
    }
  };

  const integrity = health?.integrity || {};
  const verified = integrity.last_verify;
  const refused = Object.entries(health?.refused_before_audit || {}) as [string, any][];
  return (
    <View testID="health-panel" style={{ gap: 16 }}>
      <Problem text={error} />
      <Card title="Audit trail integrity" description="Entries can be added but not changed or deleted. Each is sealed about a minute after it is written, and the seals are checked daily."
        actions={<View style={{ flexDirection: "row", gap: 8 }}>
          <Button testID="health-verify" icon={ShieldCheck} label="Verify now" onPress={verify} loading={verifying} />
          <Button testID="health-refresh" icon={RefreshCw} accessibilityLabel="Refresh" onPress={load} />
        </View>}>
        <View style={{ gap: 8 }}>
          <View style={{ flexDirection: "row", gap: 8, flexWrap: "wrap" }}>
            <Badge testID="health-guard" label={integrity.guard === "installed" ? "Append-only at the database" : `Not append-only: ${integrity.guard || "unknown"}`}
              tone={integrity.guard === "installed" ? "ok" : "danger"} />
            <Badge testID="health-verified" label={!verified ? "Not verified since this server started" : verified.ok ? "Last verification passed" : "Last verification FAILED"}
              tone={!verified ? "warn" : verified.ok ? "ok" : "danger"} />
          </View>
          <Line label="Last sealed" value={integrity.last_seal_at ? `${when(integrity.last_seal_at)} (${integrity.sealed_last_pass} entries)` : "Not yet since this server started"} />
          {verified ? <Line label="Last verified" value={`${when(verified.at)} · ${verified.checked} sealed entries checked`} /> : null}
          {verified && !verified.ok ? <Line label="Problems" value={`${verified.altered_count} altered · ${verified.missing_count} missing without a maintenance record · ${verified.chain_breaks} chain break(s)`} /> : null}
          {verified?.unsealed_overdue ? <Line label="Not yet sealed" value={`${verified.unsealed_overdue} entries older than 10 minutes`} /> : null}
          {verified?.head ? <Line label="Head" value={verified.head.chain} mono /> : null}
        </View>
      </Card>
      <Card title="Recording failures" description={`On ${health?.scope || "this server"}. Every number here should be zero.`}>
        <View style={{ gap: 6 }}>
          {COUNTERS.map(([key, label]) => {
            const n = health?.[key] ?? 0;
            return (
              <View key={key} testID={`health-${key}`} style={{ flexDirection: "row", gap: 8 }}>
                <Text style={{ flex: 1, color: c.text, fontSize: 13 }}>{label}</Text>
                <Text style={{ color: n ? c.danger : c.textSecondary, fontSize: 13, fontWeight: n ? "700" : "400" }}>{n}</Text>
              </View>
            );
          })}
          {health?.last_failure_at ? <Line label="Last failure" value={when(health.last_failure_at)} /> : null}
        </View>
      </Card>
      <Card title="Refused before the audit layer" description="Requests turned away before they could be recorded one by one. Counted since this server started.">
        {refused.length ? (
          <View style={{ gap: 6 }}>
            {refused.map(([check, v]) => (
              <View key={check} testID={`health-refused-${check}`} style={{ flexDirection: "row", gap: 8 }}>
                <Text style={{ flex: 1, color: c.text, fontSize: 13 }}>{CHECKS[check] || check} (HTTP {v.status})</Text>
                <Text style={{ color: c.textSecondary, fontSize: 13 }}>{v.count} · last {when(new Date(v.last_at * 1000).toISOString())}</Text>
              </View>
            ))}
          </View>
        ) : <Text style={{ color: c.textSecondary, fontSize: 13 }}>None since this server started.</Text>}
      </Card>
    </View>
  );
}
