import React, { useState } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { useRouter } from "expo-router";
import { dayMonthTime, rand } from "../format";
import { body } from "../fonts";
import { NavIcon } from "../NavIcon";
import { Sheet } from "../Sheet";
import { C, HOME, useDesk } from "../tokens";
import { Btn } from "../ui";
import { titleOf } from "../vehicle/model";
import { age } from "./dashboardAnalytics";
import type { Row } from "./model";

export const labels = {
  gaps: "Below My Offer", waiting: "No cover after 24 hours", revisions: "Price revisions today",
};
export type FollowUp = keyof typeof labels;
const captions = {
  gaps: "Each vehicle’s highest cover compared with the amount you offered the customer.",
  waiting: "Open valuations with no cover received, longest wait first.",
  revisions: "Changes to prices on your vehicles today, newest first. Times are SAST.",
};
const columns = ["My Offer", "Highest cover", "Gap ↓"];

export function FollowUpSheet({ kind, rows, total, partial, close, count = rows.length }: {
  count?: number;
  kind: FollowUp; rows: Row[]; total: number; partial: boolean; close: () => void;
}) {
  const desk = useDesk();
  const router = useRouter();
  const [limit, more] = useState(25);
  const gaps = kind === "gaps";
  return <Sheet open width={870} title={labels[kind]} onClose={close} testID="followup-sheet">
    <Text style={s.note}>{captions[kind]}</Text>
    {partial && <Text style={[s.note, s.amber]}>Partial results. Totals are minimums.</Text>}
    {count > rows.length && <>
      <Text style={s.note}>Showing {rows.length} of {count} vehicles.</Text>
      <Btn small label="Open My Valuations" onPress={() => { close(); router.push("/submissions" as never); }} />
    </>}
    {gaps && <>
      <View style={[s.line, s.banner]}>
        <Text style={s.bold}>{count} vehicle{count === 1 ? "" : "s"} below My Offer</Text>
        <Text style={[s.bold, s.amber]}>{rand(total)} total gap</Text>
      </View>
      {desk && <View style={[s.line, { paddingBottom: 8 }]}>
        <Text style={[s.note, s.vehicle]}>Vehicle</Text>
        {columns.map(col => <Text key={col} style={[s.note, s.amount]}>{col}</Text>)}
        <View style={{ width: 18 }} />
      </View>}
    </>}
    {rows.slice(0, limit).map((row, i) => {
      const up = row.after > row.before;
      return <Pressable key={row.id + ":" + i} testID={"followup-car-" + i} accessibilityRole="button"
        onPress={() => { close(); router.push(("/vehicle/" + encodeURIComponent(row.id)) as never); }}
        style={({ pressed, hovered }) => [s.line, s.item, (pressed || hovered) && { backgroundColor: C.wash }]}>
        <View style={[s.flex, desk && s.line]}>
          <View style={desk ? s.vehicle : { marginBottom: 6 }}>
            <Text style={s.bold}>{titleOf(row)}</Text>
            <Text style={s.note}>{[row.reference, kind === "revisions" && dayMonthTime(row.at)].filter(Boolean).join(" · ")}</Text>
          </View>
          {gaps ? [row.offer, row.top, row.gap].map((price, j) =>
            <View key={j} style={desk ? s.amount : [s.line, { justifyContent: "space-between", paddingVertical: 2 }]}>
              {!desk && <Text style={s.note}>{j === 2 ? "Gap" : columns[j]}</Text>}
              <Text style={[s.bold, { textAlign: "right" }, j === 2 && s.amber]}>{rand(price)}</Text>
            </View>) : kind === "waiting" ? <Text style={s.bold}>{age(row.age)} waiting</Text> :
            <Text style={[s.bold, { color: up ? C.green : C.amber }]}>
              {up ? "↑" : "↓"} {rand(row.before)} → {rand(row.after)}
            </Text>}
        </View>
        <NavIcon name="chevron" size={18} color={HOME.muted} />
      </Pressable>;
    })}
    {!rows.length && <Text style={s.note}>No matching vehicles.</Text>}
    {rows.length > limit && <Btn small label="Show more" onPress={() => more(limit + 25)} />}
    {gaps && <Text style={[s.note, { paddingTop: 14 }]}>Only vehicles with My Offer recorded and an open cover are included.</Text>}
  </Sheet>;
}

const s = StyleSheet.create({
  line: { flexDirection: "row", alignItems: "center", gap: 10 },
  flex: { flex: 1, minWidth: 0 },
  item: { borderTopColor: HOME.divider, borderTopWidth: 1, paddingVertical: 14 },
  banner: { flexWrap: "wrap", justifyContent: "space-between", marginVertical: 16, backgroundColor: C.amberTint, padding: 12, borderRadius: 9 },
  vehicle: { flex: 1.65, minWidth: 0 },
  amount: { flex: 1, textAlign: "right" },
  bold: { ...body(600), color: C.white, fontSize: 15, fontVariant: ["tabular-nums"] },
  note: { ...body(400), color: HOME.muted, fontSize: 14 },
  amber: { color: C.amber },
});
