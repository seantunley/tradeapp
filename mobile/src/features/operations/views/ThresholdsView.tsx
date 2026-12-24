import React, { useState } from "react";
import { Pressable, Text, TextInput, View } from "react-native";
import { apiFetch } from "@/src/api";
import { authGeneration } from "@/src/context/authGeneration";
import { useStepUp } from "@/src/features/admin-shell/useStepUp";
import { formatDateTime, parseTime } from "../model";
import { changedLevels, levelFor, levelProblem, type Draft, type Thresholds } from "../noc/thresholds";
import { useInsight } from "../noc/useInsight";
import { offered } from "../remediation";
import { Button, Card, DesktopConsole, tint, useLayout, useOpsStyles, useTone } from "../ui";
import { ThresholdHistory } from "./ThresholdHistory";
import { measureName, thresholdReadings } from "./thresholdReadings";
import type { Snapshot } from "../types";
import type { Database, Encryption } from "../noc/types";

const SAVE_TIMEOUT_MS = 10000;
type Stored = {
  thresholds: Thresholds;
  revision: number;
  updated_at?: string;
  updated_by?: string;
  can_change?: boolean;
  can_view_history?: boolean;
  /** Why this admin can't change them now: not a security operator, or no passkey/authenticator sign-in in 10 minutes. */
  change_needs?: "operator" | "mfa" | null;
};
const READ_ONLY = "Read only: changing levels needs a security operator (granted by another admin).";

/**
 * The warning and critical levels behind every colour on the console and the levels the server raises incidents
 * at (those marked "alerts"; the rest colour the console only). Shared by all admins; changed only by a security
 * operator with a passkey or authenticator code from the last 10 minutes, which a save asks for in place, and each
 * change is audited. A save sends only the measures typed, against the revision on screen: if someone else saved
 * first, nothing is overwritten and the current levels load.
 */
export function ThresholdsView({ data = null }: { data?: Snapshot | null }) {
  const desktop = React.useContext(DesktopConsole);
  const tone = useTone();
  const [review, setReview] = useState("");
  const [extra, setExtra] = useState(false);
  const [history, setHistory] = useState(false);
  const [baseRevision, setBaseRevision] = useState<number | null>(null);
  const [reset, setReset] = useState<string[]>([]);
  const database = useInsight<Database>(desktop && extra ? "/api/operations/database" : null, null);
  const encryption = useInsight<Encryption>(desktop && extra ? "/api/operations/encryption" : null, null);
  const readings = thresholdReadings(data, database.failing ? null : database.data, encryption.failing ? null : encryption.data);
  const { s, c } = useOpsStyles();
  const { compact, width } = useLayout();
  const got = useInsight<Stored>("/api/operations/thresholds" + (desktop ? "?workflows=true" : ""), 60000);
  const [draft, setDraft] = useState<Draft>({}); // only what was typed; everything else shows the stored level
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [outcome, setOutcome] = useState<{ ok: boolean; text: string } | null>(null);
  const stepUp = useStepUp();
  if (!got.data) return <Card title="Thresholds" hint={got.failing ? "Levels unavailable. Retrying." : "Loading levels"} />;
  const { thresholds: th, revision } = got.data;
  const canChange = offered(got.data.can_change, got.data.change_needs);
  const conflict = desktop && baseRevision != null && revision !== baseRevision;
  const editable = canChange && !busy && !conflict && !got.failing;
  function discard() {
    setDraft({}); setReset([]); setReason(""); setBaseRevision(null);
  }
  function value(k: string, f: "warn" | "crit"): string {
    const base = th[k].inherits;
    if (base && (reset.includes(k) || (!th[k].overridden && !draft[k]))) return value(base, f);
    return reset.includes(k) ? String(th[k].default[f]) : draft[k]?.[f] ?? String(th[k][f]);
  }
  function restore(k: string) {
    setBaseRevision(revision);
    setOutcome(null);
    setDraft(previous => { const next = { ...previous }; delete next[k]; return next; });
    const v = th[k];
    if (v.overridden || v.warn !== v.default.warn || v.crit !== v.default.crit) setReset(previous => [...previous, k]);
  }
  const keys = Object.keys(th);
  const changed: Record<string, { warn: number; crit: number } | null> = changedLevels(th, draft);
  // Explicit edits can pin a workflow to the old pair while the shared API levels change.
  for (const [key, pair] of Object.entries(draft)) {
    const base = th[key]?.inherits;
    if (base && !th[key].overridden) {
      if (+pair.warn === +value(base, "warn") && +pair.crit === +value(base, "crit")) delete changed[key];
      else changed[key] = { warn: Number(pair.warn), crit: Number(pair.crit) };
    }
  }
  for (const key of reset) changed[key] = null;
  const problems = Object.fromEntries(keys.map((k) => [k, levelProblem(th[k], value(k, "warn"), value(k, "crit"))]));
  const invalid = keys.some((k) => problems[k]);
  const count = Object.keys(changed).length;

  async function save() {
    if (!editable || invalid || !count || reason.trim().length < 5) return;
    setBusy(true);
    setOutcome(null);
    try {
      const saved = await stepUp.send(authGeneration(), async (generation) => {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), SAVE_TIMEOUT_MS);
        try {
          await apiFetch("/api/operations/thresholds", {
            method: "PATCH", signal: controller.signal, generation,
            body: JSON.stringify({ revision, values: changed, reason: reason.trim() }),
          });
          return true;
        } finally {
          clearTimeout(timer);
        }
      });
      if (!saved) return; // the check was cancelled: nothing was saved, and the draft stays
      setOutcome({ ok: true, text: `Saved: ${count} measure${count === 1 ? "" : "s"} changed. Refresh to request the latest readings.` });
      discard();
    } catch (e: any) {
      const status = e?.status as number | undefined;
      setOutcome({ ok: false, text:
        status === 409 ? "Not saved: someone else changed the levels since you loaded them. The current levels are shown; apply your change again."
          : status === 403 ? "Not saved: changing levels needs a security operator signed in with a passkey or authenticator code in the last 10 minutes."
            : status ? `Not saved. ${e?.message ?? ""}`
              : "No answer from the server: the change may or may not have been saved. The current levels are being loaded; check them before trying again." });
      if (status === 409 || !status) discard();
    } finally {
      setBusy(false);
      got.reload();
    }
  }

  const cell = desktop ? width < 1280 ? 68 : 82 : compact ? 90 : 100;
  const input = (k: string, f: "warn" | "crit") => (
    <TextInput testID={`th-${k}-${f}`} value={value(k, f)} keyboardType="decimal-pad" editable={editable}
      accessibilityLabel={`${measureName(k)} ${f === "warn" ? "warning" : "critical"} level`}
      onFocus={desktop ? () => setReview(k) : undefined}
      onChangeText={(v) => {
        setBaseRevision(revision);
        setOutcome(null);
        const pair = { warn: value(k, "warn"), crit: value(k, "crit"), [f]: v };
        setReset(old => old.filter(key => key !== k));
        setDraft(d => ({ ...d, [k]: pair }));
      }}
      style={[s.body, s.number, { width: cell, backgroundColor: c.inputBg, borderWidth: 1, borderColor: f === "warn" ? c.warning : c.danger,
        borderRadius: 8, paddingHorizontal: 8, minHeight: 44, textAlign: "right", opacity: canChange ? 1 : 0.6 },
        desktop && { minHeight: 36, borderColor: problems[k] ? c.danger : k in changed ? c.primary : c.borderLight,
          backgroundColor: k in changed ? tint(c.primary, .08) : c.inputBg }]} />
  );
  const hint = (got.data.updated_at ? `Last changed ${formatDateTime(parseTime(got.data.updated_at))} by ${got.data.updated_by}.` : "Defaults in use.")
    + (canChange ? "" : " " + READ_ONLY);

  if (desktop) {
    const selected = th[review] ? review : keys[0];
    const table = (title: string, measures: string[]) => measures.length ? <Card title={title}>
      <View style={{ flexDirection: "row", gap: 8, paddingBottom: 9 }}>
        <Text style={[s.meta, { flex: 1 }]}>Measure</Text>
        {["Reading", "Warning", "Critical", ...(canChange ? [""] : [])].map(name =>
          <Text key={name} style={[s.meta, { width: name === "" ? 72 : cell, textAlign: "right",
            color: name === "Warning" ? c.warning : name === "Critical" ? c.danger : c.textSecondary }]}>{name}</Text>)}
      </View>
      {measures.map(k => {
        const t = th[k], current = readings[k];
        const base = t.inherits;
        const defaults = base ? value(base, "warn") + " / " + value(base, "crit") : t.default.warn + " / " + t.default.crit;
        const inherited = base && (reset.includes(k) || (!t.overridden && !(k in changed)));
        return <View key={k} style={{ paddingVertical: 10, borderTopWidth: 1, borderColor: c.border, gap: 5, paddingHorizontal: 21, marginHorizontal: -21, backgroundColor: selected === k ? tint(c.primary,.08) : "transparent" }}>
          <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
            <Pressable accessibilityRole="button" accessibilityState={{ selected: selected === k }} onPress={() => setReview(k)} style={{ flex: 1, gap: 4 }}>
              <Text style={s.bodyStrong}>{measureName(k)}</Text>
              <Text style={[s.meta, { color: t.alerts ? c.info : c.textSecondary }]}>
                {t.alerts ? "Alert rule" : "Display only"}{base ? inherited ? " · Follows API" : " · Custom" : ""}
                {k in changed ? " · Unsaved" : ""}
              </Text>
              <Text style={s.meta}>{base ? "API" : "Default"} · {defaults}</Text>
            </Pressable>
            <Text style={[s.number, { width: cell, textAlign: "right", color: tone(levelFor(th, k, current)).color }]}>
              {current == null ? "—" : Number(current.toFixed(5))}
            </Text>
            {input(k, "warn")}{input(k, "crit")}
            {canChange && <View style={{ width: 72 }}><Button testID={"th-reset-" + k} label="Reset"
              disabled={!editable || reset.includes(k) || (!draft[k] && !t.overridden && t.warn === t.default.warn && t.crit === t.default.crit)}
              onPress={() => restore(k)}/></View>}
          </View>
          {problems[k] && <Text accessibilityLiveRegion="polite" style={[s.meta, { color: c.danger }]}>{problems[k]}</Text>}
        </View>;
      })}
    </Card> : null;
    return <View style={{ gap: 15 }}>
      {stepUp.prompt}
      <View style={{ flexDirection: "row", gap: 16, alignItems: "flex-start" }}>
        <View style={{ flex: 1.9, gap: 16 }}>
          {table("Monitoring thresholds", keys.filter(k => !th[k].inherits))}
          {table("Dealer workflows", keys.filter(k => th[k].inherits))}
        </View>
        <View nativeID="ops-threshold-panel" style={{ flex: 1, gap: 16 }}>
          {((canChange && baseRevision != null) || conflict || outcome) && <Card title={count + (count === 1 ? " pending change" : " pending changes")}>
            <View style={{ gap: 10 }}>
              {conflict && <Text style={[s.hint, { color: c.warning }]}>Another operator changed the levels. Discard this draft before editing the new revision.</Text>}
              {Object.entries(changed).map(([key, change]) => <Text key={key} style={s.hint}>
                {measureName(key)} · {th[key]?.warn} / {th[key]?.crit} → {change ? change.warn + " / " + change.crit : th[key]?.inherits ? "Follow API" : "Default"}
              </Text>)}
              {canChange && <TextInput testID="th-reason" value={reason} onChangeText={setReason} editable={editable}
                maxLength={300} accessibilityLabel="Reason for the change" placeholder="Reason (5+ characters)"
                placeholderTextColor={c.textSecondary} style={[s.body, { backgroundColor: c.inputBg, padding: 12, borderRadius: 8 }]}/>}
              <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
                {canChange && <Button testID="th-save" label={busy ? "Saving…" : "Save levels"} primary disabled={!editable || invalid || !count || reason.trim().length < 5} onPress={() => void save()}/>}
                <Button label="Discard draft" disabled={busy} onPress={discard}/>
              </View>
              {outcome && <Text accessibilityLiveRegion="polite" style={[s.body, { color: outcome.ok ? c.success : c.danger }]}>{outcome.text}</Text>}
            </View>
          </Card>}
          <Card title="Review a threshold" hint={hint}>
            <View style={{ gap: 10 }}>
              {selected && <View style={{ padding: 14, backgroundColor: c.cardElev, gap: 6, borderRadius: 8 }}>
                <Text style={s.bodyStrong}>{measureName(selected)}</Text>
                <Text style={s.meta}>Warning {value(selected,"warn")} · Critical {value(selected,"crit")}</Text>
                <Text style={s.meta}>{th[selected].higher_is_worse ? "Higher is worse" : "Lower is worse"}{th[selected].range ? " · Range " + th[selected].range?.join(" – ") : ""}</Text>
              </View>}
              <Text style={s.hint}>Warning and critical levels are shared. Only alert rules can raise incidents. Workflow limits affect this console and inherit the API settings until changed. Home includes device time and has no server limit.</Text>
              <Text style={s.meta}>Load diagnostics to include database and certificate readings.</Text>
              <Text style={s.meta}>Rates use 0–1 (0.05 = 5%). API and highest provider readings cover one minute. Workflows cover 15 completed minutes. A dash means there is no usable reading.</Text>
              <View style={{ flexDirection: "row", gap: 10, flexWrap: "wrap", alignItems: "center" }}>
                <Button label={extra ? "Reload diagnostics" : "Load diagnostics"} icon="server-outline"
                  onPress={() => { if (extra) { database.reload(); encryption.reload(); } else setExtra(true); }}/>
                {got.data.can_view_history && <Button label={history ? "Hide changes" : "Change history"} icon="time-outline" onPress={() => setHistory(x => !x)}/>}
              </View>
              {extra && <Text style={s.meta}>{database.failing || encryption.failing ? "Some diagnostics are unavailable." :
                database.receivedAt && encryption.receivedAt ? "Diagnostics received " + formatDateTime(Math.min(database.receivedAt, encryption.receivedAt)) + " SAST" : "Loading diagnostics…"}</Text>}
              {got.failing && <Text style={[s.meta, { color: c.warning }]}>Levels are out of date. Refresh to continue.</Text>}
            </View>
          </Card>
        </View>
      </View>
      {history && got.data.can_view_history && <ThresholdHistory key={revision}/>}
    </View>;
  }
  return (
    <Card title="Thresholds" hint={hint}>
      {stepUp.prompt}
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
              {measureName(k)}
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
          <Button testID="th-save" label="Save levels" icon="save-outline" primary disabled={!editable || invalid || !count || reason.trim().length < 5}
            onPress={() => void save()} />
        </View>
      ) : null}
      {outcome ? <Text accessibilityLiveRegion="polite" style={[s.body, { marginTop: 8, color: outcome.ok ? c.success : c.danger }]}>{outcome.text}</Text> : null}
    </Card>
  );
}
