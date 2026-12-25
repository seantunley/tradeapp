import React, { useState } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { useAuth } from "@/src/context/AuthContext";
import { useRouter } from "expo-router";
import { dayMonth, dayMonthTime, km, rand, vehicleMatchesSearch } from "../format";
import { body, TYPE } from "../fonts";
import { ListSearch } from "../ListToolbar";
import { NavIcon } from "../NavIcon";
import { Sheet } from "../Sheet";
import { C, HOME } from "../tokens";
import { Btn, Seg } from "../ui";
import { titleOf } from "../vehicle/model";
import { dealTime, outcome, type Filter } from "./dashboardModel";
import { coversLine, type Row } from "./model";

export function DashboardDetails({ filter, title, rows, partial, active, standingCut, onClose }: {
  filter: Filter; title: string; rows: Row[]; partial: boolean; active: Set<string>; standingCut: boolean; onClose: () => void;
}) {
  const router = useRouter();
  const { user } = useAuth();
  const [query, search] = useState("");
  const [tab, setTab] = useState("all");
  const [limit, setLimit] = useState(25);
  const queue = filter === "available" || filter === "today" || filter === "queueDue" || filter === "unseen" || filter === "viewed";
  const mine = filter === "mine" || filter === "mineDue" || filter === "hasCover" || filter === "needsCover";
  const covered = filter === "covered";
  const other = queue || covered;
  const matches = rows.filter(row => (!covered || tab === "all" || active.has(row.id) === (tab === "active"))
    && vehicleMatchesSearch(query, titleOf(row), row));
  const go = (path: string) => { onClose(); router.push(path as never); };
  return <Sheet open title={title} onClose={onClose} testID="dashboard-details">
    <View style={{ gap: 12 }}>
      {filter === "outside" && user?.role === "dealer" && (user.is_manager ?? user.is_pricing_agent) &&
        <Btn label="Monthly outside sales & confirmations" onPress={() => go("/external-dealers?view=sales")} />}
      {partial && <Text style={s.note}>{covered ? "Showing loaded vehicles. See History → Covers given for earlier records." : "Showing a preview. Search applies to the vehicles shown here."}</Text>}
      {partial && (queue || mine) && <Btn small label={queue ? "Open Give Cover" : "Open My Valuations"}
        onPress={() => go(queue ? "/cover" : "/submissions")} />}
      {covered && !standingCut && <Seg options={[{ key: "all", label: "All" }, { key: "active", label: "Active" }, { key: "closed", label: "Closed" }]}
        value={tab} onChange={v => { setTab(v); setLimit(25); }} testID="dashboard-status" />}
      <ListSearch fluid placeholder="Search vehicle or reference" value={query} onChangeText={v => { search(v); setLimit(25); }} testID="dashboard-search" />
      {!matches.length && <Text style={s.note}>{partial ? "No matches in this preview." : rows.length ? "No matching vehicles." : "No vehicles in this list yet."}</Text>}
      {matches.slice(0, limit).map(row => {
        const status = active.has(row.id) ? "Active" : standingCut ? "Status unavailable" : "Closed";
        const detail = queue ? row.queueLabel : covered ? `${status} · ${rand(row.my_cover?.price_zar)}` : mine ? coversLine(row)
          : [outcome(row).label, dayMonth(dealTime(row))].filter(Boolean).join(" · ");
        const deadline = row.deadline && "Closes " + dayMonthTime(new Date(row.deadline).toISOString()) + " SAST";
        return <Pressable key={row.id} testID={`dashboard-car-${row.id}`} accessibilityRole="button"
          onPress={() => go(`/${other ? "cover" : "vehicle"}/${encodeURIComponent(row.id)}`)}
          style={({ pressed }) => [s.item, pressed && { backgroundColor: C.wash }]}>
          <View style={{ flex: 1, gap: 3 }}>
            <Text style={s.title}>{titleOf(row)}</Text>
            <Text style={s.note}>{[row.reference, row.mileage != null && km(row.mileage), detail, deadline].filter(Boolean).join(" · ")}</Text>
          </View>
          <NavIcon name="chevron" color={C.green} size={18} />
        </Pressable>;
      })}
      {matches.length > limit && <Btn small label="Show more" onPress={() => setLimit(limit + 25)} />}
      {covered && <Btn small label="Open history" onPress={() => go("/history")} />}
    </View>
  </Sheet>;
}

const s = StyleSheet.create({
  item: { flexDirection: "row", alignItems: "center", gap: 12, borderBottomColor: C.mist, borderBottomWidth: 1, paddingVertical: 10 },
  title: { ...body(600), fontSize: 16, color: C.white },
  note: { ...TYPE.textSm, color: HOME.muted },
});
