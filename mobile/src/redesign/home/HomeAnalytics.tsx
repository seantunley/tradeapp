import React, { useState } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { LinearGradient } from "expo-linear-gradient";
import ChartColumn from "lucide-react-native/icons/chart-column";
import { sastLocaleDateString, sastMonthStart } from "@/src/utils/sast";
import { body } from "../fonts";
import { rand } from "../format";
import { NavIcon } from "../NavIcon";
import { Reveal } from "../Reveal";
import { C, HOME } from "../tokens";
import { FOCUS_ROOM } from "../ui";
import { age, followUps, type Summary } from "./dashboardAnalytics";
import { FollowUpSheet, labels, type FollowUp } from "./FollowUpSheet";
import { MonthlyPerformance } from "./MonthlyPerformance";
import type { Row } from "./model";

function Panel({ title, sub, weight, children }: {
  title: string; sub: string; weight?: number; children: React.ReactNode;
}) {
  return <View style={weight ? [s.column, { flex: weight }] : s.panel}>
    {!weight && <LinearGradient pointerEvents="none" colors={HOME.surfaces.normal} style={StyleSheet.absoluteFill}
      start={{ x: 0, y: 0 }} end={{ x: .55, y: 1 }} />}
    <View style={[s.line, s.header, !!weight && { borderBottomWidth: 0 }]}>
      <Text accessibilityRole="header" style={s.title}>{title}</Text>
      {!!sub && <Text style={s.note}>{sub}</Text>}
    </View>
    {children}
  </View>;
}

function Makes({ list }: { list: NonNullable<Summary["makes"]> }) {
  return <>
    <Text style={[s.note, { marginTop: 8, marginBottom: 4 }]}>Cover requests across TradeApp this month</Text>
    {!list.length && <Text style={s.empty}>No requests for cover yet.</Text>}
    {list.map(({ name, count }, i) =>
      <View key={name} style={[s.line, { minHeight: 30, flexGrow: 1 }]}>
        <Text style={[s.label, { width: "32%", fontSize: 14 }]}>{name}</Text>
        <View style={[s.flex, s.track]} aria-hidden>
          <LinearGradient colors={i ? [C.sky, HOME.barBlue] : HOME.surfaces.mint}
            style={{ width: `${100 * count / list[0].count}%`, height: 8, borderRadius: 4 }} />
        </View>
        <Text style={[s.label, { minWidth: 26, textAlign: "right" }]}>{count}</Text>
      </View>)}
  </>;
}

export function HomeAnalytics({ wide, now, month, mine, ready, cut, gap, snapshot, error, reload, expanded, toggle, onOpenDetails, totals }: {
  totals?: Record<string, number | undefined>;
  wide: boolean;
  onOpenDetails?: () => void;
  now: number; month: number; mine: Row[]; ready: boolean; cut: boolean; gap: number;
  expanded: boolean | null; toggle: () => void;
  snapshot: Summary | null; error: string | null; reload: () => void;
}) {
  const [kind, show] = useState<FollowUp | null>(null);
  const { gaps, total, waiting } = followUps(mine, now);
  const full = snapshot && !snapshot.partial ? snapshot : null;
  const revisions = full?.revisions ?? [];
  const raised = revisions.filter(row => row.after > row.before).length;
  const rows = { gaps, waiting, revisions };
  const period = full ? "1–" + full.current.daily.length + " " +
    sastLocaleDateString(sastMonthStart(month), "en-GB", { month: "long" }) : "";
  const partial = (k: FollowUp) => k === "revisions" ? !!full?.revisions_partial : cut && totals?.[k] == null;
  const unavailable = error ? "Unavailable" : snapshot ? "Incomplete data" : "Loading…";
  const follow = <Panel title="Cover follow-ups" sub="My valuations" weight={wide ? 1.05 : undefined}>
    {(["gaps", "waiting", "revisions"] as const).map((k, i) => {
      const ok = k === "revisions" ? !!full : ready;
      const n = totals?.[k] ?? rows[k].length;
      return <Pressable key={k} accessibilityRole="button" testID={"analytics-" + k} disabled={!ok} {...FOCUS_ROOM}
        onPress={() => { onOpenDetails?.(); show(k); }} style={({ pressed, hovered }) =>
          [s.line, s.follow, i > 0 && s.border, (pressed || hovered) && { backgroundColor: C.wash }]}>
        <View style={[s.flex, { gap: 3 }]}>
          <Text style={s.label}>{labels[k]}</Text>
          <Text style={s.note}>{!ok ? (k === "revisions" ? unavailable : "Waiting for valuations") :
            k === "gaps" ? (partial(k) ? "At least " : "") + rand(totals?.gapTotal ?? total) + " combined gap" :
            k === "waiting" ? n ? "Oldest waiting · " + age(totals?.oldest ?? waiting[0]?.age ?? 0) : partial(k) ? "Partial results" : "No outstanding vehicles" :
            <><Text style={{ color: C.green }}>↑ {raised} raised</Text>　<Text style={{ color: C.amber }}>↓ {n - raised} reduced</Text></>}</Text>
        </View>
        <Text style={[s.count, k !== "revisions" && n > 0 && { color: C.amber }]}>{ok ? n + (partial(k) ? "+" : "") : "—"}</Text>
        <NavIcon name="chevron" size={16} color={HOME.hint} />
      </Pressable>;
    })}
  </Panel>;
  const makes = <Panel title="Most requested makes" sub="TradeApp" weight={wide ? 1 : undefined}>
    {snapshot?.makes ? <Makes list={snapshot.makes} /> : <Text style={s.empty}>{unavailable}</Text>}
  </Panel>;
  const performance = <Panel title="Monthly performance" sub={period} weight={wide ? 1.54 : undefined}>
    {full ? <MonthlyPerformance current={full.current} previous={full.previous} month={month} /> :
      <Text style={s.empty}>{unavailable}</Text>}
  </Panel>;
  return <View style={wide ? s.group : { gap: 10 }} testID="home-analytics">
    {wide && <LinearGradient pointerEvents="none" colors={HOME.surfaces.normal} style={StyleSheet.absoluteFill}
      start={{ x: 0, y: 0 }} end={{ x: .55, y: 1 }} />}
    <Pressable accessibilityRole="button" disabled={expanded === null} accessibilityState={{ expanded: !!expanded }} testID="analytics-toggle"
      onPress={toggle} style={[s.line, wide && s.toggle, { minHeight: wide ? Math.max(44, 22 + 2 * gap) : 44 }, wide && expanded && s.rule]}>
      {wide && <ChartColumn size={21} color={C.green} />}
      <Text style={[s.title, s.flex, { fontSize: 20 }]}>Analytics</Text>
      <Text style={s.note}>{expanded ? "Collapse" : "Show"} analytics</Text>
      <NavIcon name={expanded ? "chevUp" : "down"} size={17} color={HOME.muted} />
    </Pressable>
    <Reveal open={!!expanded} style={wide ? undefined : { gap: 10 }}>
      {!!error && <Pressable accessibilityRole="button" onPress={reload} style={{ paddingVertical: 8 }}>
        <Text style={[s.note, { color: C.amber }]}>{snapshot ? "Showing earlier analytics." : "Couldn’t load analytics."} Tap to retry.</Text>
      </Pressable>}
      <View style={wide ? [s.columns, { paddingVertical: gap }] : { gap }}>
        {follow}{wide && <View style={s.divider} />}{performance}{wide && <View style={s.divider} />}{makes}
      </View>
    </Reveal>
    {kind && (kind === "revisions" ? !!full : ready) &&
      <FollowUpSheet key={kind} kind={kind} rows={rows[kind]} partial={partial(kind)} count={totals?.[kind]}
        total={totals?.gapTotal ?? total} close={() => show(null)} />}
  </View>;
}

const s = StyleSheet.create({
  group: { backgroundColor: HOME.panel, borderWidth: 1, borderColor: HOME.edge, borderTopColor: HOME.light,
    borderRadius: 13, overflow: "hidden", boxShadow: HOME.panelShadow, paddingHorizontal: 6 },
  toggle: { paddingHorizontal: 15 },
  rule: { borderBottomWidth: 1, borderBottomColor: HOME.divider },
  columns: { flexDirection: "row" },
  column: { minWidth: 0, paddingHorizontal: 16 },
  divider: { width: 1, backgroundColor: HOME.divider },
  flex: { flex: 1, minWidth: 0 },
  line: { flexDirection: "row", gap: 10, alignItems: "center" },
  panel: { minWidth: 0, backgroundColor: HOME.panel, borderColor: HOME.edge, borderWidth: 1, borderTopColor: HOME.light,
    borderBottomColor: HOME.base, paddingHorizontal: 16, paddingTop: 14, paddingBottom: 10, borderRadius: 13,
    overflow: "hidden", boxShadow: HOME.panelShadow },
  header: { paddingBottom: 10, borderBottomWidth: 1, borderColor: HOME.divider, flexWrap: "wrap", justifyContent: "space-between", rowGap: 3 },
  title: { ...body(700), fontSize: 18, color: C.white, letterSpacing: -.55 },
  label: { ...body(600), fontSize: 15, color: C.white, letterSpacing: -.25 },
  note: { ...body(400), fontSize: 13, color: HOME.muted },
  empty: { ...body(400), fontSize: 14, color: HOME.muted, paddingVertical: 20 },
  count: { ...body(700), fontSize: 22, color: C.white, fontVariant: ["tabular-nums"] },
  follow: { minHeight: 58, flexGrow: 1, paddingVertical: 7 },
  border: { borderTopWidth: 1, borderColor: HOME.divider },
  track: { height: 8, backgroundColor: HOME.track, borderRadius: 4 },
});
