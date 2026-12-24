/**
 * Since your last visit (#477), built from the prototype's `vSince` (app.js) and `.since*` (styles.css, desktop.css):
 * the covers that came in on your cars since the last visit to Home, car by car, highest first. Any cover can be chosen.
 */
import React, { useState } from "react";
import { Image, Pressable, StyleSheet, Text, View } from "react-native";
import { useRouter } from "expo-router";

import { feedLine } from "../carStatus";
import { body, heading, TYPE } from "../fonts";
import { ListPhoto, listPicture } from "../ListPhoto";
import { ago, dayMonthTime, parseRand, rand } from "../format";
import { Page, PageControls, PageHead } from "../Page";
import { DTable, type Col } from "../Table";
import { C, useDesk } from "../tokens";
import { Btn, Chips, Chip, Empty, Tag } from "../ui";
import { vehicleIdentityColumns } from "../VehicleIdentityColumns";
import { VehicleListName } from "../VehicleListName";
import { coverPlace, titleOf } from "../vehicle/model";
import { activity, sinceList, type Activity } from "./model";
import { useHome, type Home } from "./useHome";

const sand = { ...TYPE.textSm, color: C.sand };
const activityFilters = [["all", "All activity"], ["cover", "Covers"], ["outcome", "Outcomes"]] as const;

function RecentActivity({ h }: { h: Home }) {
  const router = useRouter();
  const [filter, setFilter] = useState<(typeof activityFilters)[number][0]>("all");
  const rows = h.data ? activity(h.data.mine, h.data.queue, h.data.given ?? [], h.data.covers, h.now, 60) : [];
  const open = (event: Activity) => router.push(event.to as never);
  const columns: Col<Activity>[] = [
    { key: "vehicle", label: "Vehicle", flex: 1.5, minWidth: 140, sortValue: ({ vehicle }) => titleOf(vehicle), render: ({ vehicle }) => (
      <VehicleListName vehicle={vehicle} small />
    ) },
    ...vehicleIdentityColumns<Activity>(event => event.vehicle),
    { key: "activity", label: "Activity", flex: 1.6, minWidth: 140, sortValue: event => event.text, render: event => event.text },
    { key: "amount", label: "Amount", width: 85, align: "right", sortValue: event => parseRand(event.value), render: event => event.value || "—" },
    { key: "time", label: "Recorded (SAST)", width: 103, sortValue: event => event.at, render: event => dayMonthTime(new Date(event.at).toISOString()) },
    { key: "open", label: "Action", width: 67, align: "right", render: event => <Btn small label="Open" onPress={() => open(event)} /> },
  ];
  return (
    <Page fit testID="since-page">
      <PageControls>
        <PageHead title="Recent activity" sub={h.dealership || "Cover and deal activity"}
          right={<Btn small label="Home" onPress={() => router.push("/")} testID="since-home" />} />
        <Chips>{activityFilters.map(([id, label]) => <Chip key={id} label={label} on={filter === id} onPress={() => setFilter(id)} />)}</Chips>
        {h.unreadLine ? <Text style={sand} testID="since-unread">{h.unreadLine}</Text> : null}
      </PageControls>
      <DTable label="Recent activity" defaultSort={{ key: "time", dir: -1 }} columns={columns} rows={rows.filter(event => filter === "all" || event.kind === filter)}
        rowKey={event => event.id} onOpen={open} testID="since-table" empty={<Empty text={h.error ? "Couldn't load recent activity." : h.loading ? "Loading activity…" : "No activity matches this view."}>
          {h.error ? <Btn small label="Retry" onPress={h.reload} testID="since-retry" /> : null}
        </Empty>} />
    </Page>
  );
}

export function SinceRedesign() {
  const h = useHome();
  const router = useRouter();
  const desk = useDesk();
  if (desk) return <RecentActivity h={h} />;
  const groups = h.data ? sinceList(h.data.mine, h.data.covers, h.since) : [];
  const n = groups.reduce((a, g) => a + g.fresh.length, 0);
  const at = h.since != null ? dayMonthTime(new Date(h.since).toISOString()) : null;
  const sub = !h.data ? (h.error ? "Couldn't load your covers." : "Checking…")
    : h.data.detailsPending ? "Checking cover activity…" : at == null ? "New covers show here from your next visit."
      : n ? `${n} new cover${n > 1 ? "s" : ""} on ${groups.length} of your car${groups.length > 1 ? "s" : ""} since ${at}`
        : h.data.unread ? "Some received covers are unavailable." : `No new covers since ${at}.`;
  return (
    <Page testID="since-page">
      <PageHead title="Recent activity" sub={sub}
        right={<Btn kind="primary" label="Go to Home" onPress={() => router.push("/" as never)} testID="since-home" />} />
      {h.error ? <Btn small label="Retry" onPress={h.reload} style={{ alignSelf: "flex-start" }} testID="since-retry" /> : null}
      {h.unreadLine ? <Text style={sand} testID="since-unread">{h.unreadLine}</Text> : null}
      <View>
        {groups.map(({ s: car, all, fresh }) => {
          const top = Math.max(...all.map((c) => c.price_zar));
          return (
            <View key={car.id} style={s.phone} testID={`since-${car.id}`}>
              <Pressable onPress={() => router.push(`/vehicle/${car.id}` as never)} accessibilityRole="link" style={s.head}>
                <View style={s.thumb}><ListPhoto photo={listPicture(car)}>
                  {uri => uri ? <Image source={{ uri }} style={StyleSheet.absoluteFill} resizeMode="cover" accessibilityIgnoresInvertColors /> : null}
                </ListPhoto></View>
                <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
                  <VehicleListName vehicle={car} small />
                  <Text style={sand}>{[car.reference, `${fresh.length} new of ${all.length}`, `highest ${rand(top)}`].filter(Boolean).join(" · ")}</Text>
                </View>
              </Pressable>
              <View>
                {fresh.map((c, i) => (
                  <View key={c.id} style={[s.row, i < fresh.length - 1 && s.line]}>
                    <View style={{ flex: 1, minWidth: 0 }}>
                      <View style={{ flexDirection: "row", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
                        <Text style={[body(700), { fontSize: 16, lineHeight: 24, color: C.white }]}>{c.agent_name || "A dealer"}</Text>
                        {c.price_zar === top ? <Tag label="Highest" /> : null}
                      </View>
                      <Text style={sand}>{[coverPlace(c), ago(c.created_at, h.now)].filter(Boolean).join(" · ")}</Text>
                    </View>
                    <Text style={[heading(600), { fontSize: 18, lineHeight: 27, color: C.white }]}>{rand(c.price_zar)}</Text>
                  </View>
                ))}
              </View>
              <View style={s.act}>
                <Text style={[sand, { flex: 1 }]}>{feedLine(car, h.now)}</Text>
                <Btn small label="Choose a cover" onPress={() => router.push(`/vehicle/${car.id}` as never)} accessibilityLabel={`Choose a cover for ${titleOf(car)}`} />
              </View>
            </View>
          );
        })}
      </View>
      {h.data && !h.unreadLine && !groups.length && at != null ? <Empty text="Nothing new yet. Covers on your cars show here as they land." /> : null}
    </Page>
  );
}

const s = StyleSheet.create({
  phone: { borderTopWidth: 1, borderTopColor: C.mist, paddingVertical: 16, gap: 10 },
  head: { flexDirection: "row", alignItems: "center", gap: 12 },
  thumb: { width: 72, height: 48, borderRadius: 8, backgroundColor: C.slate, overflow: "hidden" },
  row: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 14, paddingVertical: 14 },
  line: { borderBottomWidth: 1, borderBottomColor: C.mist },
  act: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 12 },
});
