/**
 * Trail health (#280, #284, #286): is the recording itself working. Whether the trail is append-only at the
 * database, whether sealing is running and seals are signed, what the last verification found, and every counter of
 * something that went wrong with the trail or the logs since this server started.
 *
 * Three things are kept apart, because each means something different to the person reading: zero (the server said
 * zero), unknown (the server did not say, shown as "unknown", never as 0), and out of date (the last refresh failed,
 * so what is on screen is from earlier and says so). A verification that could not check everything is shown as
 * incomplete, not as passed.
 */
import React, { useCallback, useState } from "react";
import { Text, TextInput, View } from "react-native";
import { RefreshCw, ShieldCheck } from "lucide-react-native";
import { apiFetch } from "@/src/api";
import { useLoadOnOpen } from "@/src/hooks/useLoadOnOpen";
import { toast } from "@/src/components/feedback/toast";
import { Badge, Button, Card, useAdminUi, type Tone } from "@/src/features/admin-shell/ui";
import { toQuery, when } from "./data";
import { Line, Problem } from "./parts";

const COUNTERS: [string, string][] = [
  ["events_lost", "Audit events lost"], ["events_waiting", "Audit events waiting to be written"],
  ["event_write_failures", "Audit events that failed to write at first"], ["events_written_late", "Audit events written late"],
  ["degraded_entries", "Audit entries that could not be built in full"], ["system_log_write_failures", "System log lines that could not be stored"],
  ["system_log_lines_waiting", "System log lines waiting to be stored"], ["system_log_lines_lost", "System log lines lost"],
  ["early_log_records_dropped", "Log lines from start-up that were dropped"],
];
const CHECKS: Record<string, string> = { origin_gate: "Origin gate", size_limit: "Request size limit", session_cookie: "Session cookie check" };
const VERIFY_STALE_HOURS = 49;  // the trail is verified daily: twice that with no result is itself a problem
const ANCHOR = /^\d+:[0-9a-f]{64}$/;

/** What the last verification means, in words and a colour. `status` is failed, incomplete or ok; older servers sent only `ok`. */
export function verification(verified: any, now = Date.now()): { label: string; tone: Tone } {
  if (!verified) return { label: "Not verified since this server started", tone: "warn" };
  const status = verified.status || (verified.ok ? "ok" : "failed");
  if (status === "failed") return { label: "Last verification FAILED", tone: "danger" };
  if (status === "incomplete") return { label: "Last verification incomplete", tone: "warn" };
  const hours = (now - new Date(verified.at).getTime()) / 3600e3;
  if (!Number.isFinite(hours) || hours > VERIFY_STALE_HOURS) return { label: "Last verification is out of date", tone: "warn" };
  return { label: "Last verification passed", tone: "ok" };
}

export function HealthPanel() {
  const { c } = useAdminUi();
  const [health, setHealth] = useState<any>(null);
  const [loadedAt, setLoadedAt] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [verifying, setVerifying] = useState(false);
  const [anchor, setAnchor] = useState("");

  const request = useCallback((): Promise<any> => apiFetch("/api/admin/governance/health"), []);
  const got = (h: any) => { setHealth(h); setLoadedAt(new Date().toISOString()); setError(null); };
  const failed = (e: any) => setError(e?.message || "Couldn't load the trail's health.");
  useLoadOnOpen<any>(request, { apply: got, fail: failed });
  const load = async () => {
    try { got(await request()); } catch (e) { failed(e); }
  };

  const verify = async (against?: string) => {
    if (against !== undefined && !ANCHOR.test(against.trim())) {
      toast.warning("That is not an anchor", "An anchor looks like 1234:9f2c… (a number, a colon and 64 characters). Copy it whole from the e-mail or the log line.");
      return;
    }
    setVerifying(true);
    try {
      const r = await apiFetch(`/api/admin/audit/verify${toQuery({ anchor: against?.trim() })}`, { method: "POST" });
      const status = r?.status || (r?.ok ? "ok" : "failed");
      const problems = (r?.problems || []).join("; ");
      if (status === "ok") toast.success("Audit trail verified", `${r.checked} seals checked${against ? ", and the anchor is still in the chain" : ""}.`);
      else if (status === "incomplete") toast.warning("Verification incomplete", problems || "Not everything could be checked.");
      else toast.error("Audit trail verification failed", problems || `${r?.altered_count} altered, ${r?.missing_count} missing, ${r?.chain_breaks} chain break(s).`);
      await load();
    } catch (e: any) {
      toast.error("Couldn't verify the audit trail", e);
    } finally {
      setVerifying(false);
    }
  };

  const integrity = health?.integrity;
  const verified = integrity?.last_verify;
  const check = verification(verified);
  const refused = health?.refused_before_audit ? Object.entries(health.refused_before_audit) as [string, any][] : null;
  const stale = error && health ? `Couldn't refresh: ${error} What is shown below was loaded at ${when(loadedAt)} and may be out of date.` : null;
  const problems: string[] = verified?.problems || [];
  return (
    <View testID="health-panel" style={{ gap: 16 }}>
      <Problem text={stale || error} />
      <Card title="Audit trail integrity" description="Entries can be added but not changed or deleted. Each is sealed about a minute after it is written, and the seals are checked daily."
        actions={<View style={{ flexDirection: "row", gap: 8 }}>
          <Button testID="health-verify" icon={ShieldCheck} label="Verify now" onPress={() => verify()} loading={verifying} />
          <Button testID="health-refresh" icon={RefreshCw} accessibilityLabel="Refresh" onPress={load} />
        </View>}>
        {!integrity ? <Text testID="health-integrity-unknown" style={{ color: c.textSecondary, fontSize: 13 }}>Unknown: the server has not answered.</Text> : (
          <View style={{ gap: 8 }}>
            <View style={{ flexDirection: "row", gap: 8, flexWrap: "wrap" }}>
              <Badge testID="health-guard" label={integrity.guard === "installed" ? "Append-only at the database" : `Not append-only: ${integrity.guard || "unknown"}`}
                tone={integrity.guard === "installed" ? "ok" : "danger"} />
              <Badge testID="health-verified" label={check.label} tone={check.tone} />
              {integrity.sealing ? <Badge testID="health-sealing" label={String(integrity.sealing).startsWith("stopped") ? "Sealing has stopped" : integrity.sealing === "running" ? "Sealing is running" : "Sealing has not run yet"}
                tone={String(integrity.sealing).startsWith("stopped") ? "danger" : integrity.sealing === "running" ? "ok" : "warn"} /> : null}
              {typeof integrity.keyed === "boolean" ? <Badge testID="health-keyed" label={integrity.keyed ? "Seals signed with the server's key" : "Seals are not signed with a key"}
                tone={integrity.keyed ? "ok" : "warn"} /> : null}
            </View>
            {String(integrity.sealing || "").startsWith("stopped") ? <Line label="Sealing" value={integrity.sealing} /> : null}
            {integrity.keyed === false ? <Line label="Seal key" value="AUDIT_SEAL_KEY is not set on the server. Seals still catch an accidental change, but someone who can write to the database could recompute them." /> : null}
            {integrity.app_role_can_remove_guard ? <Line label="Database role" value="The app's own database role owns the audit tables, so it could remove the append-only trigger. A separate owner role closes that." /> : null}
            <Line label="Last sealed" value={integrity.last_seal_at ? `${when(integrity.last_seal_at)} (${integrity.sealed_last_pass} entries)` : "Not yet since this server started"} />
            {verified ? <Line label="Last verified" value={`${when(verified.at)} · ${verified.checked} seals checked`} /> : null}
            {problems.length ? (
              <View testID="health-problems" style={{ gap: 4 }}>
                {problems.map((p) => <Text key={p} style={{ color: check.tone === "danger" ? c.danger : c.text, fontSize: 13, lineHeight: 19 }}>• {p}</Text>)}
              </View>
            ) : verified && check.tone === "danger" ? <Line label="Problems" value={`${verified.altered_count} altered · ${verified.missing_count} missing without a maintenance record · ${verified.chain_breaks} chain break(s)`} /> : null}
            {verified?.head?.anchor ? <Line label="Anchor" value={verified.head.anchor} mono /> : null}
            <View style={{ flexDirection: "row", gap: 8, alignItems: "flex-end", flexWrap: "wrap", marginTop: 4 }}>
              <View style={{ flex: 1, minWidth: 260 }}>
                <Text style={{ color: c.textSecondary, fontSize: 12, marginBottom: 4 }}>Verify against an anchor saved earlier (from the weekly e-mail or the daily log line)</Text>
                <TextInput testID="health-anchor" accessibilityLabel="Anchor" value={anchor} onChangeText={setAnchor} autoCapitalize="none" autoCorrect={false}
                  placeholder="1234:9f2c…" placeholderTextColor={c.textDisabled}
                  style={{ padding: 10, borderRadius: 8, borderWidth: 1, borderColor: c.borderLight, backgroundColor: c.inputBg, color: c.text, fontSize: 13 }} />
              </View>
              <Button testID="health-verify-anchor" label="Verify against it" onPress={() => verify(anchor)} loading={verifying} />
            </View>
          </View>
        )}
      </Card>
      <Card title="Recording failures" description={`On ${health?.scope || "this server"}. Every number here should be zero.`}>
        <View style={{ gap: 6 }}>
          {COUNTERS.map(([key, label]) => {
            const n = health?.[key];
            const known = typeof n === "number";
            return (
              <View key={key} testID={`health-${key}`} style={{ flexDirection: "row", gap: 8 }}>
                <Text style={{ flex: 1, color: c.text, fontSize: 13 }}>{label}</Text>
                <Text style={{ color: !known ? c.warning : n ? c.danger : c.textSecondary, fontSize: 13, fontWeight: known && !n ? "400" : "700" }}>{known ? n : "unknown"}</Text>
              </View>
            );
          })}
          {health?.last_failure_at ? <Line label="Last failure" value={when(health.last_failure_at)} /> : null}
        </View>
      </Card>
      <Card title="Refused before the audit layer" description="Requests turned away before they could be recorded one by one. Counted since this server started.">
        {refused === null ? <Text testID="health-refused-unknown" style={{ color: c.textSecondary, fontSize: 13 }}>Unknown: the server has not answered.</Text>
          : refused.length ? (
            <View style={{ gap: 6 }}>
              {refused.map(([check_, v]) => (
                <View key={check_} testID={`health-refused-${check_}`} style={{ flexDirection: "row", gap: 8 }}>
                  <Text style={{ flex: 1, color: c.text, fontSize: 13 }}>{CHECKS[check_] || check_} (HTTP {v.status})</Text>
                  <Text style={{ color: c.textSecondary, fontSize: 13 }}>{v.count} · last {when(new Date(v.last_at * 1000).toISOString())}</Text>
                </View>
              ))}
            </View>
          ) : <Text style={{ color: c.textSecondary, fontSize: 13 }}>None since this server started.</Text>}
      </Card>
    </View>
  );
}
