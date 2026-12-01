import React, { useEffect, useState } from "react";
import { Text, TextInput, View } from "react-native";
import { apiFetch } from "@/src/api";
import { formatDateTime, parseTime } from "../model";
import { useThresholds } from "../noc/shared";
import { MEASURE_LABEL, type Thresholds } from "../noc/thresholds";
import { Button, Card, useOpsStyles } from "../ui";

type Draft = Record<string, { warn: string; crit: string }>;

/** The warning and critical levels behind every colour on the console. Shared by all operators; each change audited. */
export function ThresholdsView() {
  const { s, c } = useOpsStyles();
  const { th, meta } = useThresholds();
  const [draft, setDraft] = useState<Draft>({});
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [outcome, setOutcome] = useState<{ ok: boolean; text: string } | null>(null);
  useEffect(() => {
    setDraft(Object.fromEntries(Object.entries(th).map(([k, v]) => [k, { warn: String(v.warn), crit: String(v.crit) }])));
  }, [th]);
  const changed = Object.entries(draft).filter(([k, v]) => th[k] && (Number(v.warn) !== th[k].warn || Number(v.crit) !== th[k].crit));
  const invalid = Object.entries(draft).some(([, v]) => !Number.isFinite(Number(v.warn)) || !Number.isFinite(Number(v.crit)) || v.warn === "" || v.crit === "");

  async function save() {
    setBusy(true);
    setOutcome(null);
    try {
      const values = Object.fromEntries(Object.entries(draft).map(([k, v]) => [k, { warn: Number(v.warn), crit: Number(v.crit) }]));
      const res = (await apiFetch("/api/operations/thresholds", { method: "PUT", body: JSON.stringify({ values, reason }) })) as { thresholds: Thresholds };
      setOutcome({ ok: true, text: `Saved: ${changed.length} level${changed.length === 1 ? "" : "s"} changed.` });
      setReason("");
      setDraft(Object.fromEntries(Object.entries(res.thresholds).map(([k, v]) => [k, { warn: String(v.warn), crit: String(v.crit) }])));
    } catch (e: any) {
      setOutcome({ ok: false, text: `Not saved. ${e?.message ?? ""}` });
    } finally {
      setBusy(false);
    }
  }
  const input = (k: string, f: "warn" | "crit") => (
    <TextInput testID={`th-${k}-${f}`} value={draft[k]?.[f] ?? ""} keyboardType="decimal-pad" accessibilityLabel={`${MEASURE_LABEL[k] ?? k} ${f === "warn" ? "warning" : "critical"} level`}
      onChangeText={(v) => setDraft((d) => ({ ...d, [k]: { ...d[k], [f]: v } }))}
      style={[s.body, s.number, { width: 100, borderWidth: 1, borderColor: f === "warn" ? c.warning : c.danger, borderRadius: 8, paddingHorizontal: 8, minHeight: 34, textAlign: "right" }]} />
  );

  return (
    <Card title="Thresholds" hint={meta?.updated_at ? `Last changed ${formatDateTime(parseTime(meta.updated_at))} by ${meta.updated_by}.` : "Defaults in use."}>
      <View style={{ flexDirection: "row", paddingBottom: 6, borderBottomWidth: 1, borderColor: c.border, gap: 10 }}>
        <Text style={[s.meta, { flex: 1, fontWeight: "700" }]}>Measure</Text>
        <Text style={[s.meta, { width: 100, textAlign: "right", fontWeight: "700", color: c.warning }]}>Warning</Text>
        <Text style={[s.meta, { width: 100, textAlign: "right", fontWeight: "700", color: c.danger }]}>Critical</Text>
        <Text style={[s.meta, { width: 110, textAlign: "right", fontWeight: "700" }]}>Default</Text>
      </View>
      {Object.keys(th).map((k) => (
        <View key={k} style={{ flexDirection: "row", alignItems: "center", gap: 10, paddingVertical: 6, borderBottomWidth: 1, borderColor: c.borderLight }}>
          <Text style={[s.body, { flex: 1 }]}>{MEASURE_LABEL[k] ?? k}</Text>
          {input(k, "warn")}
          {input(k, "crit")}
          <Text style={[s.meta, s.number, { width: 110, textAlign: "right" }]}>{`${th[k].default.warn} / ${th[k].default.crit}`}</Text>
        </View>
      ))}
      <View style={{ flexDirection: "row", gap: 10, alignItems: "center", marginTop: 14, flexWrap: "wrap" }}>
        <TextInput testID="th-reason" value={reason} onChangeText={setReason} placeholder="Reason for the change (required)"
          placeholderTextColor={c.textDisabled} accessibilityLabel="Reason for the change"
          style={[s.body, { flex: 1, minWidth: 220, borderWidth: 1, borderColor: c.border, borderRadius: 8, paddingHorizontal: 10, minHeight: 36 }]} />
        <Button testID="th-save" label="Save levels" icon="save-outline" primary disabled={busy || invalid || !changed.length || reason.trim().length < 5}
          onPress={() => void save()} />
      </View>
      {outcome ? <Text accessibilityLiveRegion="polite" style={[s.body, { marginTop: 8, color: outcome.ok ? c.success : c.danger }]}>{outcome.text}</Text> : null}
    </Card>
  );
}
