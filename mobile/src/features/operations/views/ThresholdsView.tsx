import React, { useState } from "react";
import { Text, TextInput, View } from "react-native";
import { apiFetch } from "@/src/api";
import { formatDateTime, parseTime } from "../model";
import { MEASURE_LABEL, changedLevels, levelProblem, type Draft, type Thresholds } from "../noc/thresholds";
import { useInsight } from "../noc/useInsight";
import { Button, Card, useLayout, useOpsStyles } from "../ui";

const SAVE_TIMEOUT_MS = 10000;
type Stored = {
  thresholds: Thresholds;
  revision: number;
  updated_at?: string;
  updated_by?: string;
  can_change?: boolean;
  /** Why this admin can't change them now: not a security operator, or no passkey/authenticator sign-in in 10 minutes. */
  change_needs?: "operator" | "mfa" | null;
};
const NEEDS: Record<string, string> = {
  operator: "Read only: changing levels needs a security operator (granted by another admin).",
  mfa: "Read only: to change levels, sign in with your passkey or authenticator code (within the last 10 minutes).",
};

/**
 * The warning and critical levels behind every colour on the console and the levels the server raises incidents
 * at (those marked "alerts"; the rest colour the console only). Shared by all admins; changed only by a security
 * operator signed in with a passkey or authenticator code, and each change is audited. A save
 * sends only the measures typed, against the revision on screen: if someone else saved first, nothing is
 * overwritten and the current levels load.
 */
export function ThresholdsView() {
  const { s, c } = useOpsStyles();
  const { compact } = useLayout();
  const got = useInsight<Stored>("/api/operations/thresholds", 60000);
  const [draft, setDraft] = useState<Draft>({}); // only what was typed; everything else shows the stored level
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [outcome, setOutcome] = useState<{ ok: boolean; text: string } | null>(null);
  if (!got.data) return <Card title="Thresholds" hint={got.failing ? "Levels unavailable. Retrying." : "Loading levels"} />;
  const { thresholds: th, revision, can_change: canChange, change_needs: needs } = got.data;
  const value = (k: string, f: "warn" | "crit") => draft[k]?.[f] ?? String(th[k][f]);
  const keys = Object.keys(th);
  const changed = changedLevels(th, draft);
  const problems = Object.fromEntries(keys.map((k) => [k, levelProblem(th[k], value(k, "warn"), value(k, "crit"))]));
  const invalid = keys.some((k) => problems[k]);
  const count = Object.keys(changed).length;

  async function save() {
    setBusy(true);
    setOutcome(null);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), SAVE_TIMEOUT_MS);
    try {
      await apiFetch("/api/operations/thresholds", {
        method: "PATCH", signal: controller.signal, body: JSON.stringify({ revision, values: changed, reason: reason.trim() }),
      });
      setOutcome({ ok: true, text: `Saved: ${count} measure${count === 1 ? "" : "s"} changed. Every operator and the alerts use them within 30 seconds.` });
      setDraft({});
      setReason("");
    } catch (e: any) {
      const status = e?.status as number | undefined;
      setOutcome({ ok: false, text:
        status === 409 ? "Not saved: someone else changed the levels since you loaded them. The current levels are shown; apply your change again."
          : status === 403 ? "Not saved: changing levels needs a security operator signed in with a passkey or authenticator code in the last 10 minutes."
            : status ? `Not saved. ${e?.message ?? ""}`
              : "No answer from the server: the change may or may not have been saved. The current levels are being loaded; check them before trying again." });
      if (status === 409 || !status) setDraft({});
    } finally {
      clearTimeout(timer);
      setBusy(false);
      got.reload();
    }
  }

  const input = (k: string, f: "warn" | "crit") => (
    <TextInput testID={`th-${k}-${f}`} value={value(k, f)} keyboardType="decimal-pad" editable={!!canChange}
      accessibilityLabel={`${MEASURE_LABEL[k] ?? k} ${f === "warn" ? "warning" : "critical"} level`}
      onChangeText={(v) => setDraft((d) => ({ ...d, [k]: { warn: value(k, "warn"), crit: value(k, "crit"), [f]: v } }))}
      style={[s.body, s.number, { width: compact ? 90 : 100, borderWidth: 1, borderColor: f === "warn" ? c.warning : c.danger,
        borderRadius: 8, paddingHorizontal: 8, minHeight: 44, textAlign: "right", opacity: canChange ? 1 : 0.6 }]} />
  );
  const hint = (got.data.updated_at ? `Last changed ${formatDateTime(parseTime(got.data.updated_at))} by ${got.data.updated_by}.` : "Defaults in use.")
    + (canChange ? "" : " " + (NEEDS[needs ?? "operator"] ?? NEEDS.operator));

  return (
    <Card title="Thresholds" hint={hint}>
      {got.failing ? <Text style={[s.meta, { color: c.danger }]}>Not updating: showing the last levels loaded.</Text> : null}
      <View style={{ flexDirection: "row", paddingBottom: 6, borderBottomWidth: 1, borderColor: c.border, gap: 10 }}>
        <Text accessibilityRole="header" style={[s.meta, { flex: 1, fontWeight: "700" }]}>Measure</Text>
        <Text style={[s.meta, { width: compact ? 90 : 100, textAlign: "right", fontWeight: "700", color: c.warning }]}>Warning</Text>
        <Text style={[s.meta, { width: compact ? 90 : 100, textAlign: "right", fontWeight: "700", color: c.danger }]}>Critical</Text>
        {compact ? null : <Text style={[s.meta, { width: 110, textAlign: "right", fontWeight: "700" }]}>Default</Text>}
      </View>
      {keys.map((k) => (
        <View key={k} style={{ paddingVertical: 6, borderBottomWidth: 1, borderColor: c.borderLight, gap: 4 }}>
          <View style={{ flexDirection: "row", alignItems: "center", gap: 10 }}>
            <Text style={[s.body, { flex: 1 }]}>
              {MEASURE_LABEL[k] ?? k}
              <Text style={[s.meta, { color: th[k].alerts ? c.danger : c.textSecondary }]}>{th[k].alerts ? "  · alerts" : "  · colour only"}</Text>
            </Text>
            {input(k, "warn")}
            {input(k, "crit")}
            {compact ? null : <Text style={[s.meta, s.number, { width: 110, textAlign: "right" }]}>{`${th[k].default.warn} / ${th[k].default.crit}`}</Text>}
          </View>
          {compact ? <Text style={[s.meta, s.number]}>{`Default ${th[k].default.warn} / ${th[k].default.crit}`}</Text> : null}
          {problems[k] ? <Text accessibilityLiveRegion="polite" style={[s.meta, { color: c.danger }]}>{problems[k]}</Text> : null}
        </View>
      ))}
      {canChange ? (
        <View style={{ flexDirection: "row", gap: 10, alignItems: "center", marginTop: 14, flexWrap: "wrap" }}>
          <TextInput testID="th-reason" value={reason} onChangeText={setReason} placeholder="Reason for the change (required)"
            placeholderTextColor={c.textDisabled} accessibilityLabel="Reason for the change" maxLength={300}
            style={[s.body, { flex: 1, minWidth: 220, borderWidth: 1, borderColor: c.border, borderRadius: 8, paddingHorizontal: 10, minHeight: 44 }]} />
          <Button testID="th-save" label="Save levels" icon="save-outline" primary disabled={busy || invalid || !count || reason.trim().length < 5}
            onPress={() => void save()} />
        </View>
      ) : null}
      {outcome ? <Text accessibilityLiveRegion="polite" style={[s.body, { marginTop: 8, color: outcome.ok ? c.success : c.danger }]}>{outcome.text}</Text> : null}
    </Card>
  );
}
