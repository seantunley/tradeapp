import React, { useEffect, useState } from "react";
import { ActivityIndicator, StyleSheet, Text, View } from "react-native";
import { apiFetch } from "@/src/api";
import { useAuth } from "@/src/context/AuthContext";
import { dayMonthTime, dayMonthYear } from "../format";
import { Sheet } from "../Sheet";
import { Btn } from "../ui";
import { C } from "../tokens";
import { body, TYPE } from "../fonts";

/** One line of the deal log (#829), already in plain words from the server. Times are stored UTC, shown SAST. */
export type DealLogEntry = { at: string; who: string; dealership: string | null; what: string; detail: string | null; kind: string; device: string };

/** The deal log is for the dealership's managers (the server checks too). */
export const canSeeDealLog = (u: any) => u?.role === "dealer" && !!((u.is_manager ?? u.is_pricing_agent) || u.dealer_group_id);

/** Groups entries (sent oldest first) by SAST day, newest first throughout: the latest change is at the top. */
export function byDay(entries: DealLogEntry[]): { day: string; entries: DealLogEntry[] }[] {
  const days: { day: string; entries: DealLogEntry[] }[] = [];
  for (const e of [...entries].reverse()) {
    const day = dayMonthYear(e.at);
    if (days[days.length - 1]?.day !== day) days.push({ day, entries: [] });
    days[days.length - 1].entries.push(e);
  }
  return days;
}

/** "R 389 000 → R 425 620" never breaks inside an amount. */
const keepAmounts = (s: string) => s.replace(/(\d) (?=\d)/g, "$1 ").replace(/R (?=\d)/g, "R ").replace(/ km\b/g, " km");

/** "Deal log" under the timeline; opens every audit entry for this car, read once when opened (never polled). */
export function DealLogButton({ subId }: { subId?: string }) {
  const { user } = useAuth();
  const [open, setOpen] = useState(false);
  if (!subId || !canSeeDealLog(user)) return null;
  return <>
    <Btn small kind="graphite" icon="history" label="Deal log" onPress={() => setOpen(true)} testID="deal-log-open" />
    {open ? <DealLogSheet subId={subId} onClose={() => setOpen(false)} /> : null}
  </>;
}

function DealLogSheet({ subId, onClose }: { subId: string; onClose: () => void }) {
  const [state, setState] = useState<{ entries?: DealLogEntry[]; truncated?: boolean; error?: string }>({});
  useEffect(() => {
    let live = true;
    apiFetch(`/api/submissions/${encodeURIComponent(subId)}/deal-log`)
      .then((d: any) => live && setState({ entries: d?.entries || [], truncated: !!d?.truncated }))
      .catch((e: any) => live && setState({ error: e?.message || "Could not load the deal log." }));
    return () => { live = false; };
  }, [subId]);
  const { entries, error } = state;
  return <Sheet open onClose={onClose} title="Deal log" width={920} icon="history" testID="deal-log-sheet"
    actions={<Btn small label="Close" onPress={onClose} />}>
    <Text style={s.intro}>Everything recorded on this vehicle, from submission until now: who, what, and on which device. Times are SAST.</Text>
    {error ? <Text style={[s.intro, { color: C.red }]}>{error}</Text>
      : !entries ? <ActivityIndicator color={C.white} style={{ marginVertical: 24 }} />
      : !entries.length ? <Text style={s.intro}>Nothing has been recorded yet.</Text>
      : <View accessibilityRole="list" testID="deal-log-entries">
        {state.truncated ? <Text style={s.meta}>Showing the latest 1 000 entries.</Text> : null}
        {byDay(entries).map(({ day, entries: list }) => <View key={day} style={s.day}>
          <Text style={s.dayLabel} accessibilityRole="header">{day}</Text>
          {list.map((e, i) => <View key={`${e.at}-${i}`} style={s.row} accessibilityLabel={`${e.what}${e.detail ? `, ${e.detail}` : ""}, ${e.who}`}>
            <Text style={s.time}>{dayMonthTime(e.at).split(" · ")[1] || ""}</Text>
            <View style={{ flex: 1, minWidth: 0 }}>
              <Text style={s.what}>{e.what}{e.detail ? <Text style={s.detail}>{`  ${keepAmounts(e.detail)}`}</Text> : null}</Text>
              <Text style={s.meta}>{[e.who, e.dealership, e.device].filter(Boolean).join(" · ")}</Text>
            </View>
          </View>)}
        </View>)}
      </View>}
  </Sheet>;
}

const s = StyleSheet.create({
  intro: { ...TYPE.textSm, color: C.sand, marginBottom: 8 },
  day: { marginTop: 10 },
  dayLabel: { ...body(700), fontSize: 13, lineHeight: 18, color: C.sand, textTransform: "uppercase", letterSpacing: 0.6, paddingBottom: 4 },
  row: { flexDirection: "row", gap: 14, paddingVertical: 8, borderTopWidth: 1, borderTopColor: C.mist },
  time: { ...body(600), fontSize: 13, lineHeight: 20, color: C.sand, width: 44, fontVariant: ["tabular-nums"] },
  what: { ...body(600), fontSize: 14, lineHeight: 20, color: C.white },
  detail: { ...body(400), color: C.sand },
  meta: { ...TYPE.textXs, color: C.sand, marginTop: 2 },
});
