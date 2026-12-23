import React, { useState } from "react";
import { Text, TextInput, View } from "react-native";
import { apiFetch } from "@/src/api";
import { authGeneration } from "@/src/context/authGeneration";
import { useStepUp } from "@/src/features/admin-shell/useStepUp";
import { formatDateTime, parseTime } from "../model";
import { useInsight } from "../noc/useInsight";
import { offered } from "../remediation";
import { Button, Card, DesktopBadge, useOpsStyles } from "../ui";

const PATH = "/api/operations/ownership";
const DAYS = [["weekdays", "Monday to Friday"], ["saturday", "Saturday"], ["sunday", "Sunday"]] as const;
type Day = typeof DAYS[number][0];
type Hours = { start: string; end: string };
type Calendar = Record<Day, Hours | null> & { closed_dates: string[] };
type Reading = {
  calendar: Calendar; revision: number; can_change: boolean; change_needs: "operator" | "mfa" | null;
  is_open: boolean; next_open: string; scheduled: number; processing: number; overdue: number;
  reorders_today: number; average_minutes: number | null; success_percent: number | null; as_of: string;
};

function minutes(time: string) {
  if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(time)) return NaN;
  const [hour, minute] = time.split(":").map(Number);
  return hour * 60 + minute;
}

function problem(calendar: Calendar) {
  if (!DAYS.some(([day]) => calendar[day])) return "Open at least one day each week.";
  for (const [day, label] of DAYS) {
    const hours = calendar[day];
    if (hours && !(minutes(hours.end) - minutes(hours.start) >= 30)) {
      return label + " needs a window of at least 30 minutes in HH:MM format.";
    }
  }
  const dates = calendar.closed_dates;
  if (dates.length > 100 || dates.length !== new Set(dates).size) return "Enter up to 100 unique closure dates.";
  if (dates.some(date => !/^\d{4}-\d{2}-\d{2}$/.test(date) || !Number.isFinite(Date.parse(date))
    || new Date(date).toISOString().slice(0, 10) !== date)) return "Use valid YYYY-MM-DD dates.";
}

function Schedule({ data, failing, reload }: { data: Reading; failing: boolean; reload: () => void }) {
  const { c, s } = useOpsStyles();
  const [draft, setDraft] = useState<{ calendar: Calendar; revision: number; dates: string } | null>(null);
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const stepUp = useStepUp();
  const conflict = draft && draft.revision !== data.revision;
  const canEdit = offered(data.can_change, data.change_needs);
  const editable = canEdit && !busy && !failing && !conflict;
  const calendar = draft ? { ...draft.calendar, closed_dates: draft.dates.split(/[\s,]+/).filter(Boolean).sort() } : data.calendar;
  const issue = problem(calendar);
  const changed = DAYS.some(([day]) => calendar[day]?.start !== data.calendar[day]?.start
    || calendar[day]?.end !== data.calendar[day]?.end) || calendar.closed_dates.join() !== data.calendar.closed_dates.join();
  const canSave = editable && changed && !issue && reason.trim().length >= 5;
  const input = [s.body, { backgroundColor: c.paper, borderColor: c.border, borderWidth: 1, borderRadius: 6, padding: 9 }];
  function reset() { setDraft(null); setReason(""); }
  async function save() {
    if (!canSave || !draft) return;
    setBusy(true);
    setMessage("");
    try {
      const saved = await stepUp.send(authGeneration(), async (generation) => {
        const controller = new AbortController();
        const timeout = setTimeout(() => controller.abort(), 10000);
        try {
          await apiFetch(PATH, { method: "PATCH", signal: controller.signal, generation,
            body: JSON.stringify({ calendar, revision: draft.revision, reason: reason.trim() }) });
          return true;
        } finally {
          clearTimeout(timeout);
        }
      });
      if (!saved) return; // the check was cancelled: nothing was saved, and the edits stay
      reset();
      setMessage("Service hours saved.");
    } catch (error) {
      setMessage((error as { status?: number })?.status === 409
        ? "The schedule changed. Discard your edits and review the latest hours."
        : "Could not confirm the change. Check the latest hours before retrying.");
    } finally {
      setBusy(false);
      reload();
    }
  }
  return <Card title="Service hours" hint="South African time · Closed dates override the weekly schedule."
    right={!draft && canEdit ? <Button label="Edit schedule" disabled={!editable} onPress={() => {
      setMessage("");
      setDraft({ calendar, dates: calendar.closed_dates.join(", "), revision: data.revision });
    }} /> : undefined}>
    {stepUp.prompt}
    {DAYS.map(([day, label]) => {
      const hours = calendar[day];
      function update(next: Hours | null) {
        if (draft) setDraft({ ...draft, calendar: { ...draft.calendar, [day]: next } });
      }
      return <View key={day} style={s.row}>
        <Text style={[s.bodyStrong, { width: 155 }]}>{label}</Text>
        {draft && hours ? (["start", "end"] as const).map(field =>
          <TextInput key={field} accessibilityLabel={label + " " + field} editable={editable} maxLength={5}
            style={[...input, { width: 82 }]} value={hours[field]} onChangeText={value => update({ ...hours, [field]: value })} />)
          : <Text style={s.body}>{hours ? hours.start + " – " + hours.end : "Closed"}</Text>}
        {draft && <Button disabled={!editable} label={hours ? "Close day" : "Open day"}
          onPress={() => update(hours ? null : data.calendar[day] ?? { start: "08:00", end: "13:00" })} />}
      </View>;
    })}
    <View style={{ gap: 10, paddingTop: 10 }}>
      <Text style={s.bodyStrong}>Holidays and other closed dates</Text>
      {draft ? <>
        <Text style={s.hint}>Separate dates with commas or new lines. Use YYYY-MM-DD.</Text>
        <TextInput style={input} accessibilityLabel="Closed dates" multiline editable={editable} value={draft.dates}
          onChangeText={dates => setDraft({ ...draft, dates })} />
        <Text style={s.bodyStrong}>Reason for change · 5–300 characters</Text>
        <TextInput testID="own-reason" style={input} accessibilityLabel="Reason for change" maxLength={300} editable={editable}
          value={reason} onChangeText={setReason} />
        {(conflict || issue) && <Text style={[s.body, { color: c.warning }]}>{conflict
          ? "Schedule updated elsewhere. Discard edits to see the latest version." : issue}</Text>}
        <View style={{ flexDirection: "row", gap: 10 }}>
          <Button testID="own-save" label={busy ? "Saving…" : "Save schedule"} primary disabled={!canSave} onPress={() => void save()} />
          <Button label="Discard edits" disabled={busy} onPress={() => { reset(); setMessage(""); }} />
        </View>
      </> : <Text style={s.body}>{calendar.closed_dates.join(", ") || "None scheduled"}</Text>}
      {!canEdit && <Text style={s.hint}>Only operators can change the schedule.</Text>}
      {!!message && <Text accessibilityRole="alert" style={s.bodyStrong}>{message}</Text>}
    </View>
  </Card>;
}

export function OwnershipView() {
  const { c, s } = useOpsStyles();
  const { data, failing, reload } = useInsight<Reading>(PATH, 60000);
  if (!data) return <Card title={failing ? "Ownership History unavailable" : "Loading Ownership History…"}
    right={failing ? <Button label="Retry" onPress={reload} /> : undefined} />;
  const metrics = [
    ["Scheduled after hours", data.scheduled], ["Processing", data.processing], ["Overdue in service hours", data.overdue],
    ["Automatic reorders today", data.reorders_today],
    ["Average processing today", data.average_minutes == null ? "—" : data.average_minutes + " min"],
    ["Reorder success today", data.success_percent == null ? "—" : data.success_percent + "%"],
  ] as const;
  return <View style={{ gap: 16 }}>
    <Card title="Ownership report queue" hint={"As of " + formatDateTime(parseTime(data.as_of)) + " SAST"}
      right={<DesktopBadge label={failing ? "Stale reading" : data.is_open ? "Service open" : "Service closed"}
        color={failing ? c.warning : data.is_open ? c.success : c.info} />}>
      {failing && <Text style={[s.bodyStrong, { color: c.warning }]}>Refresh failed. Showing the last known queue.</Text>}
      <Text style={s.body}>Next opening · {formatDateTime(parseTime(data.next_open))} SAST</Text>
      <View style={{ flexDirection: "row", flexWrap: "wrap", marginVertical: 12 }}>
        {metrics.map(([label, value]) => <View key={label} style={{ width: "33.33%", gap: 4, paddingVertical: 10 }}>
          <Text style={s.hint}>{label}</Text>
          <Text style={[s.title, s.number, { fontSize: 23, lineHeight: 29 },
            label === "Overdue in service hours" && data.overdue > 0 && { color: c.warning }]}>{value}</Text>
        </View>)}
      </View>
      <Text style={s.hint}>Processing time includes overnight waits for reports received today. Success counts settled reorders placed today. A dash means no samples.</Text>
    </Card>
    <Schedule data={data} failing={failing} reload={reload} />
  </View>;
}
