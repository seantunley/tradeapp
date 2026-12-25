import React, { useEffect, useState } from "react";
import { ActivityIndicator, Platform, StyleSheet, Text, View } from "react-native";
import { apiFetch } from "@/src/api";
import { useAuth } from "@/src/context/AuthContext";
import { dayMonthTime, dayMonthYear } from "../format";
import { Sheet } from "../Sheet";
import { Btn } from "../ui";
import { C } from "../tokens";
import { body, TYPE } from "../fonts";
import { ds } from "./desktopStyles";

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

const esc = (s: string) => s.replace(/[&<>"]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]!));

/** A plain black-on-white page of the log, for printing: the vehicle, then each day's entries, newest first. */
export function printableDealLog(vehicle: string, entries: DealLogEntry[], printed = new Date().toISOString()): string {
  const rows = byDay(entries).map(({ day, entries: list }) => `<h2>${esc(day)}</h2><table>${list.map(e => `<tr>`
    + `<td class="t">${esc(dayMonthTime(e.at).split(" · ")[1] || "")}</td>`
    + `<td><b>${esc(e.what)}</b>${e.detail ? ` &nbsp;${esc(e.detail)}` : ""}`
    + `<div class="m">${esc([e.who, e.dealership, e.device].filter(Boolean).join(" · "))}</div></td></tr>`).join("")}</table>`).join("");
  return `<!doctype html><html><head><meta charset="utf-8"><title>Deal log · ${esc(vehicle)}</title><style>`
    + `body{font:13px/1.45 Arial,sans-serif;color:#000;margin:24px}h1{font-size:20px;margin:0}p{margin:4px 0 16px;color:#444}`
    + `h2{font-size:12px;text-transform:uppercase;letter-spacing:.05em;margin:16px 0 4px;color:#444}`
    + `table{width:100%;border-collapse:collapse}td{padding:6px 0;border-top:1px solid #ccc;vertical-align:top}`
    + `td.t{width:56px;color:#444}.m{color:#555;font-size:11px}tr{break-inside:avoid}</style></head><body>`
    + `<h1>Deal log</h1><p>${esc(vehicle)} · printed ${esc(dayMonthTime(printed))}</p>${rows}</body></html>`;
}

/** Prints the log from a hidden frame (web only), so the screen behind the popup isn't printed. */
function printDealLog(vehicle: string, entries: DealLogEntry[]) {
  const frame = document.createElement("iframe");
  frame.style.cssText = "position:fixed;width:0;height:0;border:0;right:0;bottom:0";
  document.body.appendChild(frame);
  const doc = frame.contentDocument!;
  doc.open(); doc.write(printableDealLog(vehicle, entries)); doc.close();
  frame.contentWindow!.focus();
  frame.contentWindow!.print();
  setTimeout(() => frame.remove(), 1000);
}

/** "Deal log" under the timeline; opens every audit entry for this car, read once when opened (never polled). */
export function DealLogButton({ sub }: { sub?: any }) {
  const { user } = useAuth();
  const [open, setOpen] = useState(false);
  if (!sub?.id || !canSeeDealLog(user)) return null;
  const vehicle = [[sub.year, sub.make_name, sub.model_name, sub.derivative_name].filter(Boolean).join(" "), sub.reference].filter(Boolean).join(" · ");
  return <>
    <Btn small kind="graphite" icon="history" label="Deal log" onPress={() => setOpen(true)} testID="deal-log-open" />
    {open ? <DealLogSheet subId={sub.id} vehicle={vehicle} onClose={() => setOpen(false)} /> : null}
  </>;
}

/** The desktop vehicle page's Deal log row, under the valuation timeline (#1101, #1530). Same log, same managers-only check. */
export function DealLogRow({ sub }: { sub?: any }) {
  const { user } = useAuth();
  const [open, setOpen] = useState(false);
  if (!sub?.id || !canSeeDealLog(user)) return null;
  const vehicle = [[sub.year, sub.make_name, sub.model_name, sub.derivative_name].filter(Boolean).join(" "), sub.reference].filter(Boolean).join(" · ");
  return <View style={s.logRow} testID="deal-log-row">
    <View style={{ flex: 1, minWidth: 0 }}>
      <Text style={ds.value}>Deal log</Text>
      <Text style={ds.small}>Every change to this car, who made it and when</Text>
    </View>
    <Btn small icon="history" label="Open" onPress={() => setOpen(true)} testID="deal-log-open" accessibilityLabel="Open the deal log"
      style={ds.button} textStyle={ds.buttonText} />
    {open ? <DealLogSheet subId={sub.id} vehicle={vehicle} onClose={() => setOpen(false)} /> : null}
  </View>;
}

function DealLogSheet({ subId, vehicle, onClose }: { subId: string; vehicle: string; onClose: () => void }) {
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
    actions={<>
      {Platform.OS === "web" ? <Btn small label="Print" disabled={!entries?.length}
        onPress={() => entries && printDealLog(vehicle, entries)} testID="deal-log-print" /> : null}
      <Btn small label="Close" onPress={onClose} />
    </>}>
    <Text style={s.intro}>Every change to this vehicle since it was submitted, with who made it and on which device.</Text>
    {error ? <Text style={[s.intro, { color: C.red }]}>{error}</Text>
      : !entries ? <ActivityIndicator color={C.white} style={{ marginVertical: 24 }} />
      : !entries.length ? <Text style={s.intro}>Nothing has been recorded yet.</Text>
      : <View testID="deal-log-entries">
        {state.truncated ? <Text style={s.meta}>Showing the latest 1 000 entries.</Text> : null}
        <View role="list">{byDay(entries).map(({ day, entries: list }) => <View key={day} role="listitem" style={s.day}>
          <Text style={s.dayLabel} accessibilityRole="header">{day}</Text>
          {list.map((e, i) => <View key={`${e.at}-${i}`} style={s.row} accessibilityLabel={`${e.what}${e.detail ? `, ${e.detail}` : ""}, ${e.who}`}>
            <Text style={s.time}>{dayMonthTime(e.at).split(" · ")[1] || ""}</Text>
            <View style={{ flex: 1, minWidth: 0 }}>
              <Text style={s.what}>{e.what}{e.detail ? <Text style={s.detail}>{`  ${keepAmounts(e.detail)}`}</Text> : null}</Text>
              <Text style={s.meta}>{[e.who, e.dealership, e.device].filter(Boolean).join(" · ")}</Text>
            </View>
          </View>)}
        </View>)}</View>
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
  logRow: { flexDirection: "row", alignItems: "center", gap: 12, paddingTop: 10, borderTopWidth: 1, borderTopColor: C.mist },
});
