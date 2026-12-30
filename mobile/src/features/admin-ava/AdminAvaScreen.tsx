import React, { useCallback, useEffect, useRef, useState } from "react";
import { AppState, Switch, Text, View } from "react-native";
import RefreshCw from "lucide-react-native/icons/refresh-cw";
import { apiFetch } from "@/src/api";
import { authGeneration } from "@/src/context/authGeneration";
import { AdminPage, Badge, Button, Card, PageHeader, Tabs, useAdminUi } from "@/src/features/admin-shell/ui";
import { ActionDialog } from "@/src/features/admin-shell/ActionDialog";
import { Field } from "@/src/features/admin-users/Field";
import type { AvaFeature, AvaFeatures } from "@/src/features/ava/settings";

type Day = { day: string; guided: number; notes: number; busy: number; duplicates: number; failed: number;
  peak_slots: number; site_full: number; platform_full: number; check_errors: number; check_stops: number; restarts: number;
  closed: number; metered: number; seconds: number; video_seconds: number; unknown: number; usd_micro: number;
  requests: number; priced: number; recordings: number; indexed: number; learned: number };
type Dashboard = { days: Day[]; capacity: { active: number; total: number; per_site: number; seconds: number };
  revision: number; operator: boolean; voice_available: boolean; features: AvaFeatures };

const controls: [AvaFeature, string, string][] = [
  ["cross_checks", "Inspection cross-checks", "Flag conflicting details on the form without blocking submission."],
  ["recon_voice", "Spoken recon estimates", "Answer repair price questions using existing estimates."],
  ["live_video", "Show Ava", "Let dealers share a live camera view. Switching off ends camera-capable sessions at the next access check."],
  ["learning", "Correction learning", "Let each inspector save and reuse approved corrections at their dealership."],
  ["recording_intelligence", "Recording Intelligence", "Find topics in private recordings. Switching off keeps the original audio."],
];
const periods = [{ value: "1", label: "Today" }, { value: "7", label: "7 days" }, { value: "30", label: "30 days" }];
const starts = (day: Day) => day.notes + day.guided;
const minutes = (seconds: number) => (seconds / 60).toFixed(1) + " min";

function Usage({ data }: { data: Dashboard }) {
  const { c, s } = useAdminUi();
  const [period, select] = useState("7");
  const days = data.days.slice(0, Number(period)).reverse();
  const sum = (field: Exclude<keyof Day, "day" | "peak_slots">) => days.reduce((total, d) => total + (d[field] ?? 0), 0);
  const high = Math.max(0, ...days.map(d => d.peak_slots ?? 0));
  const peak = Math.max(1, ...days.map(starts));
  const cap = data.capacity;
  const load = cap.active / cap.total;
  const stats = [
    ["Sessions started", sum("guided") + sum("notes"), sum("guided") + " guided · " + sum("notes") + " note taker"],
    ["Time used", minutes(sum("seconds")), sum("metered") ? minutes(sum("seconds") / sum("metered")) + " average" : "No timed sessions"],
    ["Estimated live cost", "$" + (sum("usd_micro") / 1000000).toFixed(2), "USD · incl. " + minutes(sum("video_seconds")) + " camera"],
    ["Capacity refusals", sum("busy"), sum("platform_full") + " platform · " + sum("site_full") + " dealership"],
  ] as const;
  return <View style={{ gap: 14, marginBottom: 18 }}>
    <Card title="Live capacity" testID="ava-capacity" description={cap.per_site + " per dealership · 1 per inspector · up to " + minutes(cap.seconds) + " each"}
      actions={<Badge label={cap.active + " of " + cap.total + " slots in use"} tone={load >= 1 ? "danger" : load >= .8 ? "warn" : "ok"} />}>
      <View style={{ height: 8, borderRadius: 4, backgroundColor: c.border, overflow: "hidden" }}>
        <View style={{ width: (Math.min(load, 1) * 100 + "%") as `${number}%`, height: 8, backgroundColor: load >= 1 ? c.danger : c.primary }} />
      </View>
      {data.voice_available === false ? <Text style={s.cardDescription}>Live calls are disabled in this environment.</Text> :
        load >= .8 ? <Text accessibilityRole="alert" style={s.cardTitle}>{load >= 1 ? "All call slots are in use." : "At least 80% of call slots are in use."}</Text> : null}
    </Card>
    <Tabs options={periods} value={period} onChange={select} label="Usage period" />
    <Card title={"Peak slots in use · " + high} testID="ava-pressure"
      description={sum("failed") + " setup failures · " + sum("duplicates") + " duplicate starts · " + sum("restarts") + " restart requests"}>
      <Text style={s.cardDescription}>{sum("check_errors")} interrupted access checks · {sum("check_stops")} calls ended after repeated check failures</Text>
      {sum("platform_full") > 0 ? <Text style={s.cardTitle}>The platform reached capacity during this period. Review demand and cost before raising the limit.</Text> : null}
    </Card>
    <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 12 }}>
      {stats.map(([label, value, detail]) => <Card key={label} style={{ flex: 1, minWidth: 200 }}>
        <Text style={s.label}>{label}</Text>
        <Text style={[s.title, { marginVertical: 6 }]}>{value}</Text>
        <Text style={s.cardDescription}>{detail}</Text>
      </Card>)}
    </View>
    <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 16 }}>
      <Card title="Daily starts" description="South African dates, including today" style={{ flex: 2, minWidth: 280 }}>
        <View style={{ flexDirection: "row", gap: 4, height: 100, alignItems: "flex-end" }}>
          {days.map(day => <View key={day.day} accessible accessibilityLabel={day.day + ", " + starts(day) + " starts"}
            style={{ alignItems: "center", flex: 1 }}>
            {days.length <= 7 || starts(day) === peak ? <Text style={{ color: c.text, fontSize: 11 }}>{starts(day)}</Text> : null}
            <View style={{ height: Math.max(2, 76 * starts(day) / peak), width: "100%", maxWidth: 60,
              backgroundColor: starts(day) ? c.primary : c.border, borderRadius: 3 }} />
          </View>)}
        </View>
        <View style={{ flexDirection: "row", justifyContent: "space-between", marginTop: 6 }}>
          <Text style={s.cardDescription}>{days[0].day}</Text>
          {days.length > 1 ? <Text style={s.cardDescription}>{days[days.length - 1].day}</Text> : null}
        </View>
      </Card>
      <Card title="Feature usage" style={{ flex: 1, minWidth: 280 }}>
        {[
          ["Estimates given", sum("priced") + " of " + sum("requests") + " requests"],
          ["Recordings indexed", sum("indexed") + " of " + sum("recordings")],
          ["Corrections saved", sum("learned")],
          ["Sessions closed", sum("closed")],
        ].map(([key, value]) => <View key={key} style={{ flexDirection: "row", justifyContent: "space-between", paddingVertical: 5 }}>
          <Text style={s.label}>{key}</Text><Text style={{ color: c.text, fontWeight: "600" }}>{value}</Text>
        </View>)}
      </Card>
    </View>
    <Text style={s.cardDescription}>Activity is counted as it happens. Time and cost appear when sessions close. Figures are estimates and exclude text, searches and storage.
      {sum("unknown") > 0 ? " Incomplete metering on " + sum("unknown") + " sessions." : ""}</Text>
  </View>;
}

export default function AdminAvaScreen() {
  const { c, s } = useAdminUi();
  const [data, set] = useState<Dashboard>();
  const [error, setError] = useState(false);
  const [reason, explain] = useState("");
  const [ask, confirm] = useState<{ feature: AvaFeature; name: string; enabled: boolean; revision: number; generation: number }>();
  const serial = useRef(0);
  const load = useCallback(async () => {
    const generation = authGeneration();
    const request = ++serial.current;
    try {
      const result = await apiFetch("/api/admin/ava", { generation });
      if (request === serial.current && generation === authGeneration()) { set(result); setError(false); }
    } catch {
      if (request === serial.current && generation === authGeneration()) setError(true);
    }
  }, []);
  useEffect(() => {
    // Defer the first read until mount settles so a discarded mount sends no request.
    const first = setTimeout(load, 0);
    const timer = setInterval(() => { if (AppState.currentState === "active") void load(); }, 30000);
    return () => { clearTimeout(first); clearInterval(timer); serial.current++; };
  }, [load]);
  return <AdminPage scroll testID="admin-ava">
    <PageHeader title="AVA" description="Platform usage and inspection features · Refreshes every 30 seconds"
      actions={<Button icon={RefreshCw} label="Refresh" onPress={load} />} />
    {error ? <Text accessibilityRole="alert" style={{ color: c.danger }}>Couldn’t refresh Ava. Figures may be out of date.</Text> : null}
    {data ? <>
      <Usage data={data} />
      <Card title="Platform controls" description={data.operator ? "Changes apply across all dealerships. Existing access and environment restrictions still apply." : "A security operator can change these settings."}>
        {controls.map(([key, name, detail]) => <View key={key} style={{ flexDirection: "row", gap: 16, alignItems: "center",
          paddingVertical: 14, borderBottomWidth: 1, borderColor: c.border }}>
          <View style={{ flex: 1 }}><Text style={s.cardTitle}>{name}</Text><Text style={s.cardDescription}>{detail}</Text></View>
          <Text style={s.label}>{data.features[key] ? "On" : "Off"}</Text>
          <Switch accessibilityLabel={name} testID={"ava-toggle-" + key} value={data.features[key]} disabled={!data.operator || error}
            onValueChange={enabled => { explain(""); confirm({ feature: key, name, enabled, revision: data.revision, generation: authGeneration() }); }} />
        </View>)}
      </Card>
    </> : !error ? <Text style={s.label}>Loading Ava usage…</Text> : null}
    <ActionDialog visible={!!ask} title={(ask?.enabled ? "Turn on " : "Turn off ") + ask?.name + "?"}
      message="This changes the feature for every dealership. Your reason goes into the audit log."
      testPrefix="ava" generation={ask?.generation} onClose={() => confirm(undefined)}
      confirmDisabled={reason.trim().length < 5} confirmLabel={ask?.enabled ? "Turn on" : "Turn off"}
      run={async generation => {
        if (!ask) return;
        const { feature, enabled, revision } = ask;
        try {
          const saved = await apiFetch("/api/admin/ava", { method: "PATCH", generation,
            body: JSON.stringify({ feature, enabled, reason: reason.trim(), revision }) });
          if (generation === authGeneration()) {
            serial.current++;
            set(old => old && { ...old, ...saved });
          }
        } catch (e) {
          if ((e as { status?: number })?.status === 409) void load();
          throw e;
        }
      }}>
      <Field label="Reason for change" hint="At least 5 characters" value={reason} maxLength={240} onChangeText={explain} />
    </ActionDialog>
  </AdminPage>;
}
