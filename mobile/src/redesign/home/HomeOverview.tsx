import React, { useState } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { useRouter } from "expo-router";
import Svg, { Circle, Path, Polyline } from "react-native-svg";
import TriangleAlert from "lucide-react-native/icons/triangle-alert";

import { parseTime, sastStartOfDay } from "@/src/utils/sast";
import { needsSubmissionCheck, submissionStatusOf, SUBMISSION_STATUS, type SubmissionStatus } from "../carStatus";
import { body, TYPE } from "../fonts";
import { SelectBox } from "../give/SelectBox";
import { NavIcon, type IconName } from "../NavIcon";
import { ScrollRegion } from "../ScrollRegion";
import { Sheet } from "../Sheet";
import { C, radius } from "../tokens";
import { Btn, Panel, TextLink } from "../ui";
import { titleOf } from "../vehicle/model";
import { activity, inFilter, month, when } from "./model";
import { COVER_READS, type Home } from "./useHome";

const DAY = 86_400_000;
const BORDER = "#3C4045";
const PRIORITY_YELLOW = "#F4CE65";
const marked = (value: number, partial: boolean) => partial ? `${value}+` : String(value);
const received = (h: Home) => Object.values(h.data?.covers ?? {}).flat();
const coverSample = `On up to ${COVER_READS} cars with covers to review`;

export function HomeStats({ h }: { h: Home }) {
  if (!h.data) return null;
  const { mine, given, mineCut, queueCut, givenCut } = h.data;
  const totals = month(mine, given, new Date(h.now));
  const progress = mine.filter(row => submissionStatusOf(row) === "progress").length;
  const today = sastStartOfDay(new Date(h.now)).getTime();
  const receivedToday = received(h).filter(c => (parseTime(c.created_at)?.getTime() ?? 0) >= today).length;
  const stats: { label: string; value: string; icon: IconName; note?: string }[] = [
    { label: "Vehicles with covers to review", value: marked(h.calls, mineCut), icon: "check" },
    { label: "Submissions in progress", value: marked(progress, mineCut), icon: "submissions" },
    ...(h.agent ? [{ label: "Cars available to cover", value: marked(h.gives, queueCut), icon: "giveCover" as const, note: "In your queue" }] : []),
    { label: "New covers today", value: marked(receivedToday, !!h.data.unread || mineCut), icon: "plus", note: coverSample },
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

function RecentActivity({ h, now, embedded, onInsights, onNavigate }: {
  h: Home; now: number; embedded: boolean; onInsights?: () => void; onNavigate?: () => void;
}) {
  const router = useRouter();
  const data = h.data;
  if (!data) return null;
  const recent = activity(data.mine, data.queue, data.given ?? [], data.covers, now, 24);
  return (
    <Panel style={[s.panel, embedded ? s.embeddedActivity : s.activityPanel]} testID="home-recent-activity">
      <PanelTitle title="Recent activity">
        {onInsights ? <TextLink label="Insights" onPress={onInsights} size={13} style={s.link} /> : null}
        <TextLink label="View all activity" onPress={() => { onNavigate?.(); router.push("/since"); }} size={13} style={s.link} />
      </PanelTitle>
      <ScrollRegion style={s.activityPanel} testID="home-activity-scroll" accessibilityLabel="Recent activity feed">
        {recent.length ? recent.map(event => (
          <Pressable key={event.id} accessibilityRole="link" accessibilityLabel={event.text} onPress={() => { onNavigate?.(); router.push(event.to as never); }}
            style={({ hovered }) => [s.activity, hovered && s.hover]}>
            <NavIcon name={event.kind === "cover" ? "giveCover" : event.kind === "outcome" ? "check" : "submissions"} size={16} color={event.kind === "cover" ? C.brandGreen : C.paper} />
            <View style={s.activityLabel}>
              <Text style={s.text}>{event.kind === "cover" ? (event.id.startsWith("received:") ? "Cover received" : "Cover given")
                : event.kind === "queue" ? "Car added to the queue" : event.text}</Text>
              {event.vehicle.reference ? <Text style={s.small}>{event.vehicle.reference}</Text> : null}
            </View>
            <Text style={s.small}>{when(event.at, now)}</Text>
          </Pressable>
        )) : <Text style={s.small}>No recent cover or deal activity.</Text>}
      </ScrollRegion>
    </Panel>
  );
}

function Pipeline({ h, now }: { h: Home; now: number }) {
  const router = useRouter();
  const [period, setPeriod] = useState<string | null>("30");
  const [selectedStatus, setSelectedStatus] = useState<SubmissionStatus | null>(null);
  const own = (h.data?.mine ?? []).filter(row => period !== "30" || (parseTime(row.created_at)?.getTime() ?? 0) >= now - 30 * DAY);
  const series = [
    { key: "progress", label: SUBMISSION_STATUS.progress.label, color: C.brandGreenMuted },
    { key: "done", label: SUBMISSION_STATUS.done.label, color: "#91D1B3" },
    { key: "nodeal", label: SUBMISSION_STATUS.nodeal.label, color: C.amber },
  ] as const;
  const categories = series.map(part => ({ ...part, rows: own.filter(row => submissionStatusOf(row) === part.key) }));
  const selected = categories.find(part => part.key === selectedStatus);
  const partial = !!h.data?.mineCut;
  const circumference = 2 * Math.PI * 47;
  let offset = 0;
  return (
    <Panel style={s.panel} testID="home-pipeline">
      <PanelTitle title="Submissions by status">
        <SelectBox label="Submission period" value={period} options={[{ value: "30", label: "Last 30 days" }, { value: "all", label: "All listed" }]}
          onChange={value => { if (value) setPeriod(value); }} />
      </PanelTitle>
      <View style={s.pipeline}>
        <View style={s.donut}>
          <Svg width={118} height={118} viewBox="0 0 118 118" aria-hidden>
            <Circle cx={59} cy={59} r={47} strokeWidth={18} stroke={C.mist} fill="none" />
            {categories.filter(part => part.rows.length > 0).map(part => {
              const length = part.rows.length / own.length * circumference;
              const start = offset;
              offset += length;
              return <Circle key={part.label} cx={59} cy={59} r={47} strokeWidth={18} stroke={part.color} fill="none"
                rotation={-90} originX={59} originY={59} strokeDasharray={[Math.max(length - 1, 0), circumference]} strokeDashoffset={-start} />;
            })}
          </Svg>
          <View style={s.donutCaption}>
            <Text style={s.statValue}>{marked(own.length, partial)}</Text>
            <Text style={s.small}>cars</Text>
          </View>
        </View>
        <View style={s.legend}>
          {categories.map(part => (
            <Pressable key={part.key} disabled={!part.rows.length} accessibilityRole={part.rows.length ? "button" : undefined}
              accessibilityLabel={`${part.label} · ${part.rows.length}`} onPress={() => setSelectedStatus(part.key)} style={s.pipelineRow}>
              <View style={[s.swatch, { backgroundColor: part.color }]} aria-hidden />
              <Text style={[s.text, s.activityCopy]}>{part.label}</Text>
              <Text style={s.text}>{part.rows.length}</Text>
              <Text style={[s.small, s.percent]}>{own.length ? `${Math.round(part.rows.length / own.length * 100)}%` : "—"}</Text>
            </Pressable>
          ))}
        </View>
      </View>
      {partial ? <Text style={s.small}>Percentages are of vehicles shown. Older submissions may be outside this list.</Text> : null}
      <Sheet open={!!selected} title={selected?.label ?? "Submissions"} onClose={() => setSelectedStatus(null)} testID="home-status-vehicles">
        <Text style={s.small}>{`${period === "30" ? "Last 30 days" : "All listed submissions"} · ${selected?.rows.length ?? 0} shown`}</Text>
        {selected?.rows.map(vehicle => <Btn key={vehicle.id} small kind="graphite" label={titleOf(vehicle)}
          accessibilityLabel={`Open ${titleOf(vehicle)} ${vehicle.reference ?? ""}`.trim()}
          onPress={() => { setSelectedStatus(null); router.push(`/vehicle/${vehicle.id}` as never); }} />)}
      </Sheet>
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
          <Text style={s.small}>{coverSample}</Text>
          <Text style={s.statValue}>{marked(total, !!h.data?.unread || !!h.data?.mineCut)}</Text>
        </View>
        <View style={s.spark}>
          <Svg width="100%" height={54} viewBox="0 0 180 52" aria-hidden>
            <Path d={`M4,48 L${line} L176,48 Z`} fill={C.brandGreenMuted} fillOpacity={0.12} />
            <Polyline points={line} stroke={C.brandGreenMuted} strokeWidth={2.2} strokeLinecap="round" strokeLinejoin="round" fill="none" />
            {points.map(([x, y]) => <Circle key={x} cx={x} cy={y} r={2.6} fill={C.brandGreenMuted} />)}
          </Svg>
        </View>
      </View>
      <View style={s.chartFoot}><Text style={s.small}>{days - 1} days ago</Text><Text style={s.small}>Today</Text></View>
    </Panel>
  );
}

export function HomeInsights({ h, now }: { h: Home; now: number }) {
  if (!h.data) return null;
  return <><Pipeline h={h} now={now} /><CoverActivity h={h} now={now} /></>;
}

export function HomeOverview({ h, now, onReady, onExpiring, onCheck, embedded = false, onInsights, onNavigate, showPipeline }: {
  h: Home; now: number; onReady: () => void; onExpiring: () => void; onCheck: () => void;
  embedded?: boolean; onInsights?: () => void; onNavigate?: () => void; showPipeline?: boolean;
}) {
  const router = useRouter();
  if (!h.data) return null;
  const needsAttention = h.items.filter(row => row.k === "mine" && needsSubmissionCheck(row.s)).length;
  const expiring = h.items.filter(row => inFilter("today", row, now)).length;
  const since = h.since;
  const fresh = since != null ? received(h).filter(c => (parseTime(c.created_at)?.getTime() ?? 0) > since).length : 0;
  const priorities: { label: string; hint: string; count: number; icon: IconName; color: string; background: string; action: () => void }[] = [];
  if (expiring) priorities.push({ label: "Expiring soon", hint: "Vehicles leaving the feed within 24h", count: expiring,
    icon: "clock", color: PRIORITY_YELLOW, background: "rgba(244,206,101,0.14)", action: onExpiring });
  if (fresh || h.calls) priorities.push({ label: fresh ? "Review new covers" : "Choose a cover", count: fresh || h.calls,
    hint: fresh ? "See the offers received since your last visit" : "Review offers on your vehicles",
    icon: "giveCover", color: C.green, background: C.greenTint, action: fresh ? () => { onNavigate?.(); router.push("/since"); } : onReady });
  if (needsAttention) priorities.push({ label: "Check submissions", hint: "Open vehicles that need a follow-up", count: needsAttention,
    icon: "submissions", color: C.paper, background: C.slate, action: onCheck });
  return (
    <>
      <RecentActivity h={h} now={now} embedded={embedded} onInsights={onInsights} onNavigate={onNavigate} />
      {onInsights ? (showPipeline ? <Pipeline h={h} now={now} /> : null) : <HomeInsights h={h} now={now} />}
      <Panel style={[s.panel, s.priorities]} testID="home-priorities">
        <View style={s.priorityHead}>
          <TriangleAlert size={18} color={PRIORITY_YELLOW} aria-hidden />
          <Text accessibilityRole="header" style={s.title}>Priority actions</Text>
        </View>
        {priorities.length ? priorities.map(item => (
          <Pressable key={item.label} role="button" accessibilityLabel={`${item.label}, ${item.count}`} onPress={item.action}
            style={({ hovered, pressed }) => [s.priorityRow, (hovered || pressed) && s.priorityHover]}>
            <View style={[s.priorityIcon, { backgroundColor: item.background }]}><NavIcon name={item.icon} size={17} color={item.color} /></View>
            <View style={s.activityCopy}>
              <Text style={s.priorityLabel}>{item.label}</Text>
              <Text style={s.small}>{item.hint}</Text>
            </View>
            <Text style={[s.priorityCount, { backgroundColor: item.background, color: item.color }]}>{item.count}</Text>
            <NavIcon name="chevron" size={15} color={C.sand} />
          </Pressable>
        )) : <Text style={s.small}>No priority actions right now.</Text>}
      </Panel>
    </>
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
  link: { ...body(600), color: C.brandGreen },
  activity: { flexDirection: "row", alignItems: "center", gap: 9, borderTopWidth: 1, borderColor: C.mist, paddingVertical: 6 },
  activityPanel: { flex: 1, minHeight: 0 },
  embeddedActivity: { height: 220 },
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
  priorities: { borderColor: "#987638", backgroundColor: "#1C170F", flexShrink: 0 },
  priorityHead: { flexDirection: "row", alignItems: "center", gap: 8, marginBottom: 2 },
  priorityRow: { flexDirection: "row", alignItems: "center", gap: 9, padding: 8, borderRadius: 8, backgroundColor: "#221C12",
    borderWidth: 1, borderColor: "#463721" },
  priorityHover: { borderColor: "#987638", backgroundColor: "#352A17" },
  priorityIcon: { width: 29, height: 29, borderRadius: 7, alignItems: "center", justifyContent: "center" },
  priorityLabel: { ...body(700), color: C.white, fontSize: 14, lineHeight: 19 },
  priorityCount: { ...body(700), textAlign: "center", minWidth: 24, fontSize: 13, lineHeight: 20, paddingHorizontal: 5, borderRadius: radius.pill, overflow: "hidden" },
});
