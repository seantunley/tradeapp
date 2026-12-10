import React from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { useRouter } from "expo-router";

import { statusOf } from "../carStatus";
import { body, TYPE } from "../fonts";
import { NavIcon, type IconName } from "../NavIcon";
import { C, radius } from "../tokens";
import { Panel, TextLink } from "../ui";
import { activity, inFilter, month, when } from "./model";
import type { Home } from "./useHome";

export const waitingForCovers = (h: Home) => h.items.filter(row => row.k === "mine" && statusOf(row.s) === "decide").length;

export function HomeStats({ h }: { h: Home }) {
  if (!h.data) return null;
  const { mine, given, mineCut, queueCut, givenCut } = h.data;
  const totals = month(mine, given, new Date(h.now));
  const stats: { label: string; value: string | number; icon: IconName }[] = [
    { label: "Ready to sell", value: marked(h.calls, mineCut), icon: "check" },
    { label: "Waiting for covers", value: marked(waitingForCovers(h), mineCut), icon: "clock" },
    ...(h.agent ? [
      { label: "Cars to cover", value: marked(h.gives, queueCut), icon: "giveCover" as const },
      { label: "Covers given this month", value: marked(totals.given ?? 0, givenCut), icon: "submissions" as const },
    ] : []),
    { label: "Deals done this month", value: marked(totals.done, mineCut), icon: "history" },
  ];
  return (
    <View style={s.stats} testID="home-stats">
      {stats.map(({ label, value, icon }) => (
        <View key={label} style={s.stat}>
          <NavIcon name={icon} size={18} color={C.green} />
          <View style={s.statCopy}>
            <Text style={s.small}>{label}</Text>
            <Text style={s.statValue}>{value}</Text>
          </View>
        </View>
      ))}
    </View>
  );
}

const marked = (value: number, partial: boolean) => partial ? `${value}+` : String(value);

export function HomeOverview({ h, now, onReady, onExpiring, onCheck }: {
  h: Home; now: number; onReady: () => void; onExpiring: () => void; onCheck: () => void;
}) {
  const router = useRouter();
  const data = h.data;
  if (!data) return null;
  const recent = activity(data.mine, data.queue, data.given ?? [], data.covers, now, 5);
  const inProgress = h.items.filter(row => row.k === "mine" && statusOf(row.s) === "await").length;
  const needsAttention = h.items.filter(row => row.k === "mine" && statusOf(row.s) === "none").length;
  const pipeline = [
    { label: "Ready to sell", value: h.calls, color: C.green },
    { label: "Waiting for covers", value: waitingForCovers(h), color: C.amber },
    { label: "In progress", value: inProgress, color: C.paper },
    ...(needsAttention ? [{ label: "Check submission", value: needsAttention, color: C.fog }] : []),
  ];
  const expiring = h.items.filter(row => inFilter("today", row, now)).length;
  return (
    <>
      <Panel style={s.panel} testID="home-recent-activity">
        <View style={s.panelHead}>
          <Text accessibilityRole="header" style={s.title}>Recent activity</Text>
          <TextLink label="View activity" onPress={() => router.push("/since")} size={13} style={s.link} />
        </View>
        {recent.length ? recent.map(event => (
          <Pressable key={event.id} accessibilityRole="link" onPress={() => router.push(event.to as never)}
            style={({ hovered }) => [s.activity, hovered && s.hover]}>
            <NavIcon name={event.kind === "cover" ? "giveCover" : event.kind === "outcome" ? "check" : "submissions"} size={16} color={C.green} />
            <View style={s.activityCopy}>
              <Text style={s.text}>{event.text}</Text>
              {event.vehicle.reference ? <Text style={s.small}>{event.vehicle.reference}</Text> : null}
            </View>
            <Text style={s.small}>{when(event.at, now)}</Text>
          </Pressable>
        )) : <Text style={s.small}>No recent cover or deal activity.</Text>}
      </Panel>
      <Panel style={s.panel}>
        <Text accessibilityRole="header" style={s.title}>Cover pipeline</Text>
        <View style={s.track} aria-hidden>
          {pipeline.filter(part => part.value > 0).map(part => <View key={part.label} style={{ flex: part.value, backgroundColor: part.color }} />)}
        </View>
        {pipeline.map(part => (
          <View key={part.label} style={s.pipelineRow}>
            <View style={[s.swatch, { backgroundColor: part.color }]} aria-hidden />
            <Text style={[s.text, s.activityCopy]}>{part.label}</Text>
            <Text style={s.text}>{marked(part.value, data.mineCut)}</Text>
          </View>
        ))}
      </Panel>
      <Panel style={s.panel}>
        <Text accessibilityRole="header" style={s.title}>Priority actions</Text>
        {expiring ? <TextLink size={14} style={s.link} label={`Vehicles leaving the feed within 24h · ${expiring}`} onPress={onExpiring} /> : null}
        {h.calls ? <TextLink size={14} style={s.link} label={`Choose a cover · ${h.calls}`} onPress={onReady} /> : null}
        {needsAttention ? <TextLink size={14} style={s.link} label={`Check submissions · ${needsAttention}`} onPress={onCheck} /> : null}
        {!expiring && !h.calls && !needsAttention ? <Text style={s.small}>No priority actions right now.</Text> : null}
      </Panel>
    </>
  );
}

const s = StyleSheet.create({
  stats: { flexDirection: "row", flexWrap: "wrap", gap: 10 },
  stat: { flex: 1, minWidth: 126, flexDirection: "row", alignItems: "flex-start", gap: 8, padding: 11, borderWidth: 1, borderColor: C.mist, borderRadius: radius.block, backgroundColor: C.ink },
  statCopy: { flex: 1, minWidth: 0, gap: 3 },
  statValue: { ...body(700), color: C.white, fontSize: 25, lineHeight: 29, fontVariant: ["tabular-nums"] },
  small: { ...TYPE.textXs, color: C.sand },
  text: { ...TYPE.textSm, color: C.white },
  panel: { paddingHorizontal: 12, paddingVertical: 11, gap: 8 },
  panelHead: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", justifyContent: "space-between", gap: 6 },
  title: { ...body(700), color: C.white, fontSize: 16, lineHeight: 22 },
  link: { color: C.green },
  activity: { flexDirection: "row", alignItems: "center", gap: 8, borderTopWidth: 1, borderColor: C.mist, paddingTop: 7, paddingBottom: 3 },
  hover: { backgroundColor: C.slate },
  activityCopy: { flex: 1, minWidth: 0 },
  track: { height: 8, borderRadius: 4, overflow: "hidden", backgroundColor: C.slate, flexDirection: "row" },
  pipelineRow: { flexDirection: "row", alignItems: "center", gap: 8 },
  swatch: { width: 8, height: 8, borderRadius: 2 },
});
