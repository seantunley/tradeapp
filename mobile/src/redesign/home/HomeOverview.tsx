import React, { useState } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { useRouter } from "expo-router";
import Svg, { Circle, Path, Polyline } from "react-native-svg";

import { parseTime, sastMonth, sastStartOfDay } from "@/src/utils/sast";
import { statusOf } from "../carStatus";
import { body, TYPE } from "../fonts";
import { SelectBox } from "../give/SelectBox";
import { NavIcon, type IconName } from "../NavIcon";
import { C, radius } from "../tokens";
import { Panel, TextLink } from "../ui";
import { activity, inFilter, month, when } from "./model";
import type { Home } from "./useHome";

const DAY = 86_400_000;
const MARK = C.lime;
const BORDER = "#3C4045";
const marked = (value: number, partial: boolean) => partial ? `${value}+` : String(value);
const isThisMonth = (value: unknown, now: number) => {
  const d = parseTime(value);
  return d != null && sastMonth(d) === sastMonth(new Date(now));
};
const received = (h: Home) => Object.values(h.data?.covers ?? {}).flat();

export function HomeStats({ h }: { h: Home }) {
  if (!h.data) return null;
  const { mine, given, mineCut, queueCut, givenCut } = h.data;
  const totals = month(mine, given, new Date(h.now));
  const progress = h.items.filter(row => row.k === "mine" && statusOf(row.s) === "await").length;
  const today = sastStartOfDay(new Date(h.now)).getTime();
  const receivedToday = received(h).filter(c => (parseTime(c.created_at)?.getTime() ?? 0) >= today).length;
  const stats: { label: string; value: string; icon: IconName; note?: string }[] = [
    { label: "Ready to sell", value: marked(h.calls, mineCut), icon: "check", note: "Covers to review" },
    { label: "Submissions in progress", value: marked(progress, mineCut), icon: "submissions" },
    ...(h.agent ? [{ label: "Cars needing cover", value: marked(h.gives, queueCut), icon: "giveCover" as const, note: "In your queue" }] : []),
    { label: "New covers today", value: marked(receivedToday, !!h.data.unread || mineCut), icon: "plus", note: "On ready-to-sell cars" },
    ...(h.agent ? [{ label: "Covers given this month", value: marked(totals.given ?? 0, givenCut), icon: "clock" as const, note: "By your account" }] : []),
    { label: "Deals done this month", value: marked(totals.done, mineCut), icon: "history", note: "From listed submissions" },
  ];
  return (
    <View style={s.stats} testID="home-stats">
      {stats.map(({ label, value, icon, note }) => (
        <View key={label} style={s.stat}>
          <NavIcon name={icon} size={21} color={icon === "giveCover" ? C.amber : C.paper} />
          <View style={s.statCopy}>
            <Text style={s.text}>{label}</Text>
            <Text style={s.statValue}>{value}</Text>
            {note ? <Text style={s.small}>{note}</Text> : null}
          </View>
        </View>
      ))}
    </View>
  );
}

function PanelTitle({ title, children }: { title: string; children?: React.ReactNode }) {
  return (
    <View style={s.panelHead}>
      <Text accessibilityRole="header" style={s.title}>{title}</Text>
      {children}
    </View>
  );
}

function RecentActivity({ h, now }: { h: Home; now: number }) {
  const router = useRouter();
  const data = h.data;
  if (!data) return null;
  const recent = activity(data.mine, data.queue, data.given ?? [], data.covers, now, 5);
  return (
    <Panel style={s.panel} testID="home-recent-activity">
      <PanelTitle title="Recent activity"><TextLink label="View history →" onPress={() => router.push("/since")} size={13} style={s.link} /></PanelTitle>
      {recent.length ? recent.map(event => (
        <Pressable key={event.id} accessibilityRole="link" accessibilityLabel={event.text} onPress={() => router.push(event.to as never)}
          style={({ hovered }) => [s.activity, hovered && s.hover]}>
          <NavIcon name={event.kind === "cover" ? "giveCover" : event.kind === "outcome" ? "check" : "submissions"} size={16} color={event.kind === "cover" ? MARK : C.paper} />
          <View style={s.activityLabel}>
            <Text style={s.text}>{event.kind === "cover" ? (event.id.startsWith("received:") ? "Cover received" : "Cover given")
              : event.kind === "queue" ? "Car added to the queue" : event.text}</Text>
            {event.vehicle.reference ? <Text style={s.small}>{event.vehicle.reference}</Text> : null}
          </View>
          <Text style={s.small}>{when(event.at, now)}</Text>
        </Pressable>
      )) : <Text style={s.small}>No recent cover or deal activity.</Text>}
    </Panel>
  );
}

function Pipeline({ h, now }: { h: Home; now: number }) {
  const [period, setPeriod] = useState<string | null>("30");
  const own = h.items.filter(row => row.k !== "give" && (period !== "30" || (parseTime(row.s.created_at)?.getTime() ?? 0) >= now - 30 * DAY));
  const covered = own.filter(row => row.k === "call").length;
  const waiting = own.filter(row => row.k === "mine" && statusOf(row.s) === "decide").length;
  const progress = own.filter(row => row.k === "mine" && statusOf(row.s) === "await").length;
  const series = [
    { label: "Ready to sell", value: covered, color: MARK },
    { label: "Waiting for covers", value: waiting, color: "#9BCC49" },
    { label: "In progress", value: progress, color: "#648A2B" },
    { label: "Check submissions", value: own.length - covered - waiting - progress, color: C.amber },
  ];
  const circumference = 2 * Math.PI * 47;
  let offset = 0;
  return (
    <Panel style={s.panel} testID="home-pipeline">
      <PanelTitle title="Pipeline (cover funnel)">
        <SelectBox label="Pipeline period" value={period} options={[{ value: "30", label: "Last 30 days" }, { value: "all", label: "All open cars" }]}
          onChange={value => { if (value) setPeriod(value); }} />
      </PanelTitle>
      <View style={s.pipeline}>
        <View style={s.donut}>
          <Svg width={118} height={118} viewBox="0 0 118 118" aria-hidden>
            <Circle cx={59} cy={59} r={47} strokeWidth={17} stroke={C.mist} fill="none" />
            {series.filter(part => part.value > 0).map(part => {
              const length = part.value / own.length * circumference;
              const start = offset;
              offset += length;
              return <Circle key={part.label} cx={59} cy={59} r={47} strokeWidth={17} stroke={part.color} fill="none"
                rotation={-90} originX={59} originY={59} strokeDasharray={[Math.max(length - 1, 0), circumference]} strokeDashoffset={-start} />;
            })}
          </Svg>
          <View style={s.donutCaption}>
            <Text style={s.statValue}>{marked(own.length, !!h.data?.mineCut)}</Text>
            <Text style={s.small}>cars</Text>
          </View>
        </View>
        <View style={s.legend}>
          {series.map(part => (
            <View key={part.label} style={s.pipelineRow}>
              <View style={[s.swatch, { backgroundColor: part.color }]} aria-hidden />
              <Text style={[s.text, s.activityCopy]}>{part.label}</Text>
              <Text style={s.text}>{part.value}</Text>
              <Text style={[s.small, s.percent]}>{own.length ? `${Math.round(part.value / own.length * 100)}%` : "—"}</Text>
            </View>
          ))}
        </View>
      </View>
    </Panel>
  );
}

function CoverActivity({ h, now }: { h: Home; now: number }) {
  const [range, setRange] = useState<string | null>("7");
  const days = range === "14" ? 14 : 7;
  const start = sastStartOfDay(new Date(now)).getTime() - (days - 1) * DAY;
  const bins = Array<number>(days).fill(0);
  for (const cover of received(h)) {
    const at = parseTime(cover.created_at)?.getTime();
    const i = at == null ? -1 : Math.floor((at - start) / DAY);
    if (i >= 0 && i < days) bins[i] += 1;
  }
  const highest = Math.max(1, ...bins);
  const points = bins.map((count, i) => [4 + (i / (days - 1)) * 172, 46 - (count / highest) * 39]);
  const line = points.map(point => point.join(",")).join(" ");
  const total = bins.reduce((sum, count) => sum + count, 0);
  return (
    <Panel style={s.panel} testID="home-cover-activity">
      <PanelTitle title="Cover activity">
        <SelectBox label="Cover activity period" value={range} options={[{ value: "7", label: "Last 7 days" }, { value: "14", label: "Last 14 days" }]}
          onChange={value => { if (value) setRange(value); }} />
      </PanelTitle>
      <View style={s.activityChart}>
        <View style={s.activityCopy}>
          <Text style={s.small}>Received on ready-to-sell cars</Text>
          <Text style={s.statValue}>{marked(total, !!h.data?.unread || !!h.data?.mineCut)}</Text>
        </View>
        <View style={s.spark}>
          <Svg width="100%" height={54} viewBox="0 0 180 52" aria-hidden>
            <Path d={`M4,48 L${line} L176,48 Z`} fill={MARK} fillOpacity={0.12} />
            <Polyline points={line} stroke={MARK} strokeWidth={1.7} fill="none" />
            {points.map(([x, y]) => <Circle key={x} cx={x} cy={y} r={2.5} fill={MARK} />)}
          </Svg>
        </View>
      </View>
      <View style={s.chartFoot}><Text style={s.small}>{days - 1} days ago</Text><Text style={s.small}>Today</Text></View>
    </Panel>
  );
}

export function HomeOverview({ h, now, onReady, onExpiring, onCheck }: {
  h: Home; now: number; onReady: () => void; onExpiring: () => void; onCheck: () => void;
}) {
  const router = useRouter();
  if (!h.data) return null;
  const needsAttention = h.items.filter(row => row.k === "mine" && statusOf(row.s) === "none").length;
  const expiring = h.items.filter(row => inFilter("today", row, now)).length;
  const since = h.since;
  const fresh = since != null ? received(h).filter(c => (parseTime(c.created_at)?.getTime() ?? 0) > since).length : 0;
  const priorities: { label: string; icon: IconName; action: () => void }[] = [];
  if (expiring) priorities.push({ label: `${expiring} vehicle${expiring === 1 ? "" : "s"} leaving the feed within 24h`, icon: "clock", action: onExpiring });
  if (needsAttention) priorities.push({ label: `${needsAttention} submission${needsAttention === 1 ? "" : "s"} to check`, icon: "submissions", action: onCheck });
  if (fresh) priorities.push({ label: `${fresh} new cover${fresh === 1 ? "" : "s"} to review`, icon: "giveCover", action: () => router.push("/since") });
  else if (h.calls) priorities.push({ label: `Choose a cover on ${h.calls} car${h.calls === 1 ? "" : "s"}`, icon: "giveCover", action: onReady });
  return (
    <>
      <RecentActivity h={h} now={now} />
      <Pipeline h={h} now={now} />
      <CoverActivity h={h} now={now} />
      <Panel style={[s.panel, s.priorities]}>
        <PanelTitle title="Priority actions" />
        {priorities.length ? priorities.map(item => (
          <Pressable key={item.label} role="button" onPress={item.action} style={({ hovered }) => [s.activity, hovered && s.hover]}>
            <NavIcon name={item.icon} size={18} color={C.amber} />
            <Text style={[s.text, s.activityCopy]}>{item.label}</Text>
            <NavIcon name="chevron" size={15} color={C.paper} />
          </Pressable>
        )) : <Text style={s.small}>No priority actions right now.</Text>}
      </Panel>
    </>
  );
}

export function HomePerformance({ h, now }: { h: Home; now: number }) {
  const [teamRange, setTeamRange] = useState<string | null>("month");
  const router = useRouter();
  if (!h.data) return null;
  const { mine, given, mineCut, givenCut } = h.data;
  const totals = month(mine, given, new Date(now));
  const recent = mine.filter(car => isThisMonth(car.created_at, now));
  const done = recent.filter(car => car.deal?.done === true).length;
  const metrics = [
    { label: "Submitted", value: marked(totals.submitted, mineCut) },
    { label: "Deals done", value: marked(totals.done, mineCut) },
    ...(totals.given == null ? [] : [{ label: "Covers given", value: marked(totals.given, givenCut) }]),
    { label: "Submitted this month with a deal", value: !mineCut && recent.length ? `${Math.round(done / recent.length * 100)}%` : "—" },
  ];
  const names = new Map<string, { name: string; submitted: number; ready: number; done: number }>();
  for (const car of teamRange === "month" ? recent : mine) {
    if (!car.submitted_by_name) continue;
    const id = car.submitted_by_user_id ?? car.submitted_by_name;
    const member = names.get(id) ?? { name: car.submitted_by_name, submitted: 0, ready: 0, done: 0 };
    member.submitted += 1;
    if (car.deal?.done === true) member.done += 1;
    if (statusOf(car) === "decide" && (car.open_cover_count ?? car.cover_count ?? 0) > 0) member.ready += 1;
    names.set(id, member);
  }
  const team = [...names.entries()].sort(([, a], [, b]) => b.submitted - a.submitted || a.name.localeCompare(b.name)).slice(0, 3);
  return (
    <View style={s.performance} testID="home-performance">
      <Panel style={[s.panel, s.lowerPanel]}>
        <PanelTitle title="This month’s performance"><TextLink label="Deal outcomes" onPress={() => router.push("/deal-outcomes")} size={12} style={s.link} /></PanelTitle>
        <View style={s.metrics}>
          {metrics.map(metric => (
            <View key={metric.label} style={s.metric}>
              <Text style={s.statValue}>{metric.value}</Text>
              <Text style={s.small}>{metric.label}</Text>
            </View>
          ))}
        </View>
      </Panel>
      <Panel style={[s.panel, s.lowerPanel]}>
        <PanelTitle title="Team / branch activity">
          <SelectBox label="Team activity period" value={teamRange} options={[{ value: "month", label: "This month" }, { value: "all", label: "All listed" }]}
            onChange={value => { if (value) setTeamRange(value); }} />
        </PanelTitle>
        {team.length ? (
          <>
            <View style={s.teamRow}>
              <Text style={[s.small, s.activityCopy]}>Team member</Text>
              {["Submitted", "Ready", "Deals done"].map(label => <Text key={label} style={[s.small, s.teamNumber]}>{label}</Text>)}
            </View>
            {team.map(([id, member]) => (
              <View key={id} style={s.teamRow}>
                <Text style={[s.text, s.activityCopy]}>{member.name}</Text>
                {[member.submitted, member.ready, member.done].map((n, i) => <Text key={i} style={[s.text, s.teamNumber]}>{marked(n, mineCut)}</Text>)}
              </View>
            ))}
          </>
        ) : <Text style={s.small}>No named submitters on the listed vehicles for this period.</Text>}
      </Panel>
    </View>
  );
}

const s = StyleSheet.create({
  stats: { flexDirection: "row", flexWrap: "wrap", gap: 11 },
  stat: { flex: 1, minWidth: 127, minHeight: 83, flexDirection: "row", alignItems: "flex-start", gap: 11, padding: 11, borderWidth: 1, borderColor: BORDER, borderRadius: 10, backgroundColor: C.ink },
  statCopy: { flex: 1, minWidth: 0, gap: 3 },
  statValue: { ...body(700), color: C.white, fontSize: 25, lineHeight: 29, fontVariant: ["tabular-nums"] },
  small: { ...TYPE.textXs, color: C.paper },
  text: { ...body(500), color: C.white, fontSize: 13, lineHeight: 18 },
  panel: { paddingHorizontal: 12, paddingVertical: 9, gap: 6, borderColor: BORDER, borderRadius: 10 },
  panelHead: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", justifyContent: "space-between", gap: 6 },
  title: { ...body(700), color: C.white, fontSize: 17, lineHeight: 23 },
  link: { color: MARK },
  activity: { flexDirection: "row", alignItems: "center", gap: 9, borderTopWidth: 1, borderColor: C.mist, paddingVertical: 6 },
  hover: { backgroundColor: C.slate },
  activityCopy: { flex: 1, minWidth: 0 },
  activityLabel: { flex: 1, minWidth: 0, flexDirection: "row", flexWrap: "wrap", alignItems: "baseline", columnGap: 9 },
  pipeline: { flexDirection: "row", alignItems: "center", gap: 14 },
  donut: { width: 118, height: 118 },
  donutCaption: { ...StyleSheet.absoluteFill, alignItems: "center", justifyContent: "center" },
  legend: { flex: 1, gap: 5 },
  pipelineRow: { flexDirection: "row", alignItems: "center", gap: 7 },
  swatch: { width: 11, height: 11, borderRadius: 3 },
  percent: { width: 35, textAlign: "right" },
  activityChart: { flexDirection: "row", alignItems: "center", gap: 9, paddingVertical: 5 },
  spark: { flex: 1, minWidth: 80 },
  chartFoot: { flexDirection: "row", justifyContent: "space-between", paddingTop: 6, borderTopWidth: 1, borderColor: C.mist },
  priorities: { borderColor: C.amber },
  performance: { flexDirection: "row", flexWrap: "wrap", gap: 11 },
  lowerPanel: { flex: 1, minWidth: 260, flexBasis: 260 },
  metrics: { flexDirection: "row", flexWrap: "wrap", gap: 7, paddingVertical: 8 },
  metric: { flex: 1, minWidth: 56, gap: 3, borderLeftWidth: 1, borderColor: C.mist, paddingLeft: 8 },
  teamRow: { flexDirection: "row", alignItems: "center", gap: 6, paddingVertical: 3, borderTopWidth: 1, borderColor: C.mist },
  teamNumber: { width: 66, textAlign: "center" },
});
