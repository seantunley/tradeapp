/**
 * Since your last visit (#477), built from the prototype's `vSince` (app.js) and `.since*` (styles.css, desktop.css):
 * the covers that came in on your cars since the last visit to Home, car by car, highest first. Any cover can be chosen.
 */
import React from "react";
import { Image, Pressable, StyleSheet, Text, View } from "react-native";
import { useRouter } from "expo-router";

import { feedLine } from "../carStatus";
import { body, heading, TYPE } from "../fonts";
import { ago, dayMonthTime, rand } from "../format";
import { Page, PageHead } from "../Page";
import { C, radius, useDesk } from "../tokens";
import { Btn, Empty, Tag } from "../ui";
import { coverPlace, titleOf } from "../vehicle/model";
import { sinceList } from "./model";
import { useHome } from "./useHome";

const sand = { ...TYPE.textSm, color: C.sand };

export function SinceRedesign() {
  const h = useHome();
  const router = useRouter();
  const desk = useDesk();
  const groups = h.data ? sinceList(h.data.mine, h.data.covers, h.since) : [];
  const n = groups.reduce((a, g) => a + g.fresh.length, 0);
  const at = h.since != null ? dayMonthTime(new Date(h.since).toISOString()) : null;
  const sub = !h.data ? (h.error ? "Couldn't load your covers." : "Checking…")
    : at == null ? "New covers show here from your next visit."
      : n ? `${n} new cover${n > 1 ? "s" : ""} on ${groups.length} of your car${groups.length > 1 ? "s" : ""} since ${at}` : `No new covers since ${at}.`;
  return (
    <Page testID="since-page">
      <PageHead title="Since your last visit" sub={sub}
        right={<Btn kind="primary" label="Go to Home" onPress={() => router.push("/" as never)} testID="since-home" />} />
      {h.error ? <Btn small label="Retry" onPress={h.reload} style={{ alignSelf: "flex-start" }} testID="since-retry" /> : null}
      {h.unreadLine ? <Text style={sand} testID="since-unread">{h.unreadLine}</Text> : null}
      <View style={desk ? s.grid : null}>
        {groups.map(({ s: car, all, fresh }) => {
          const top = Math.max(...all.map((c) => c.price_zar));
          const photo = car.front_photo ?? car.thumbnail;
          return (
            <View key={car.id} style={desk ? s.card : s.phone} testID={`since-${car.id}`}>
              <Pressable onPress={() => router.push(`/vehicle/${car.id}` as never)} accessibilityRole="link" style={s.head}>
                <View style={s.thumb}>{photo ? <Image source={{ uri: photo }} style={StyleSheet.absoluteFill} resizeMode="cover" accessibilityIgnoresInvertColors /> : null}</View>
                <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
                  <Text style={[heading(600), { fontSize: 18, lineHeight: 21, color: C.white }]}>{titleOf(car)}</Text>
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
      {h.data && !groups.length && at != null ? <Empty text="Nothing new yet. Covers on your cars show here as they land." /> : null}
    </Page>
  );
}

const s = StyleSheet.create({
  grid: { flexDirection: "row", flexWrap: "wrap", gap: 20, alignItems: "flex-start", marginTop: 8 },
  card: { flexBasis: 360, flexGrow: 1, minWidth: 0, backgroundColor: C.ink, borderWidth: 1, borderColor: C.mist, borderRadius: radius.block, paddingVertical: 18, paddingHorizontal: 22, gap: 10 },
  phone: { borderTopWidth: 1, borderTopColor: C.mist, paddingVertical: 16, gap: 10 },
  head: { flexDirection: "row", alignItems: "center", gap: 12 },
  thumb: { width: 72, height: 48, borderRadius: 8, backgroundColor: C.slate, overflow: "hidden" },
  row: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 14, paddingVertical: 14 },
  line: { borderBottomWidth: 1, borderBottomColor: C.mist },
  act: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 12 },
});
