/** My submissions (06): a 4-column board on the desktop (#1e), tabbed cards on the phone (#1f). A card opens the car. */
import React, { useState } from "react";
import { Image, Platform, Pressable, ScrollView, StyleSheet, Text, TextInput, useWindowDimensions, View } from "react-native";
import { useRouter } from "expo-router";
import { SafeAreaView } from "react-native-safe-area-context";

import { body, heading } from "../fonts";
import { Hatch } from "../Hatch";
import { COLUMN, useTokens } from "../tokens";
import { Btn, Label, Tag } from "../ui";
import { COLUMNS, needLine, SHORT_STAGE, type Card } from "./board";
import { useBoard, type Board } from "./useBoard";

function Thumb({ uri, w, h }: { uri: string | null; w: number; h: number }) {
  const t = useTokens();
  return (
    <View style={{ width: w, height: h, borderWidth: 1, borderColor: t.divider, overflow: "hidden" }}>
      {uri ? <Image source={{ uri }} style={StyleSheet.absoluteFill} resizeMode="cover" /> : <Hatch />}
    </View>
  );
}

function Quick({ c, b, tall }: { c: Card; b: Board; tall?: boolean }) {
  return (
    <View style={{ flexDirection: "row", gap: tall ? 8 : 6 }}>
      <View style={{ flex: 1 }}><Btn label="Deal done" size={tall ? 14 : 13} onPress={() => b.quick(c.raw, true)} style={tall && { minHeight: 44 }} testID={`quick-done-${c.id}`} /></View>
      <View style={{ flex: 1 }}><Btn label="No deal" size={tall ? 14 : 13} onPress={() => b.quick(c.raw, false)} style={tall && { minHeight: 44 }} testID={`quick-no-${c.id}`} /></View>
    </View>
  );
}

function Desktop({ b }: { b: Board }) {
  const t = useTokens();
  const router = useRouter();
  return (
    <ScrollView style={{ flex: 1, backgroundColor: t.bg }}>
      <View style={s.head}>
        <View style={{ flex: 1 }}>
          <Text style={[heading(600), s.h2, { color: t.text }]}>My submissions</Text>
          <Text style={[body(400), { fontSize: 14, lineHeight: 21.7, color: t.text65 }]}>{needLine(b.cards)}</Text>
        </View>
        <TextInput value={b.q} onChangeText={b.setQ} placeholder="Search vehicle, reference or VIN" placeholderTextColor={t.muted}
          style={[body(400), s.search, { backgroundColor: t.surface, borderColor: t.divider, color: t.text }]} />
        <Btn kind="primary" label="New submission" onPress={() => router.push("/submit" as never)} style={{ paddingVertical: 9, paddingHorizontal: 16 }} />
      </View>
      <View style={s.board}>
        {COLUMNS.map((col) => {
          const cards = b.shown.filter((c) => c.stage === col.key);
          return (
            <View key={col.key} style={[s.col, { borderColor: t.divider, backgroundColor: col.key === "decide" ? t.selected : "transparent" }]}>
              <View style={{ flexDirection: "row", alignItems: "baseline", gap: 8, paddingTop: 2, paddingHorizontal: 2, paddingBottom: 4 }}>
                <Text style={[heading(600), { fontSize: 18, color: t.text }]}>{col.label}</Text>
                <Text style={[heading(600), { fontSize: 18, color: t.mode === "dark" ? "rgba(244,244,242,0.5)" : "rgba(12,12,12,0.5)" }]}>{cards.length}</Text>
              </View>
              <Text style={[body(400), { fontSize: 12, lineHeight: 18.6, marginTop: -8, paddingHorizontal: 2, color: t.muted }]}>{col.hint}</Text>
              {cards.map((c) => (
                <Pressable key={c.id} onPress={() => router.push(`/vehicle/${c.id}` as never)} testID={`board-${c.id}`}
                  style={({ hovered }: any) => [s.card, { borderColor: hovered ? t.text : t.divider, backgroundColor: t.bg }]}>
                  <View style={{ flexDirection: "row", gap: 10 }}>
                    <Thumb uri={c.thumbnail} w={54} h={40} />
                    <View style={{ minWidth: 0, flex: 1 }}>
                      <Text style={[heading(600), { fontSize: 15, lineHeight: 17.25, color: t.text }]}>{c.title}</Text>
                      <Text numberOfLines={1} style={[body(400), { fontSize: 11, lineHeight: 17.05, color: t.muted }]}>{`${c.deriv} · ${c.ref}`}</Text>
                    </View>
                  </View>
                  <View style={[s.best, { borderTopColor: t.divider }]}>
                    <Text style={[body(400), { fontSize: 12, color: t.muted }]}>{c.bestKey}</Text>
                    <Text style={[heading(600), { fontSize: 19, color: t.text }]}>{c.best}</Text>
                  </View>
                  <Text style={[body(400), { fontSize: 12, lineHeight: 18.6, color: t.text65 }]}>{c.line2}</Text>
                  {c.stage === "decide" ? <Quick c={c} b={b} /> : null}
                </Pressable>
              ))}
            </View>
          );
        })}
      </View>
    </ScrollView>
  );
}

function Mobile({ b }: { b: Board }) {
  const t = useTokens();
  const router = useRouter();
  const [tab, setTab] = useState<"decide" | "await" | "closed">("decide");
  const need = b.cards.filter((c) => c.stage === "decide").length;
  const tabs: [typeof tab, string][] = [["decide", `Your call · ${need}`], ["await", "Valuing"], ["closed", "Closed"]];
  const list = b.cards.filter((c) => (tab === "closed" ? c.stage === "done" || c.stage === "nodeal" : c.stage === tab));
  return (
    <SafeAreaView edges={["top"]} style={{ flex: 1, backgroundColor: t.bg }}>
      <Text style={[heading(600), s.h2, { paddingTop: 8, paddingHorizontal: 16, paddingBottom: 12, color: t.text }]}>My submissions</Text>
      <View style={{ paddingHorizontal: 16, paddingBottom: 12 }}>
        <View style={[s.seg, { borderColor: t.divider }]}>
          {tabs.map(([k, l], i) => (
            <Pressable key={k} onPress={() => setTab(k)} testID={`subs-tab-${k}`}
              style={[s.segBtn, i < 2 && { borderRightWidth: 1, borderRightColor: t.divider }, { backgroundColor: tab === k ? t.accent : "transparent" }]}>
              <Text style={[heading(600), { fontSize: 14, color: tab === k ? t.onAccent : t.text }]}>{l}</Text>
            </Pressable>
          ))}
        </View>
      </View>
      <ScrollView contentContainerStyle={{ paddingHorizontal: 16, paddingBottom: 16, gap: 12 }}>
        {list.map((c) => (
          <Pressable key={c.id} onPress={() => router.push(`/vehicle/${c.id}` as never)} style={[s.mcard, { borderColor: t.divider }]} testID={`board-${c.id}`}>
            <View style={{ flexDirection: "row", gap: 10, alignItems: "center" }}>
              <Thumb uri={c.thumbnail} w={64} h={48} />
              <View style={{ flex: 1, minWidth: 0 }}>
                <Text style={[heading(600), { fontSize: 16, lineHeight: 18.4, color: t.text }]}>{c.title}</Text>
                <Text numberOfLines={1} style={[body(400), { fontSize: 12, lineHeight: 18.6, color: t.muted }]}>{c.meta}</Text>
              </View>
              <Tag label={SHORT_STAGE[c.stage]} style={{ alignSelf: "center" }} />
            </View>
            <View style={[s.stats, { borderColor: t.divider }]}>
              {[["Valuation", c.valuation], ["Top cover", c.topCover], ["Covers", c.covers]].map(([k, v], i) => (
                <View key={k} style={[s.stat, i < 2 && { borderRightWidth: 1, borderRightColor: t.divider }]}>
                  <Label size={9} style={{ color: t.mode === "dark" ? "rgba(244,244,242,0.55)" : "rgba(12,12,12,0.55)" }}>{k}</Label>
                  <Text style={[heading(600), { fontSize: 15, color: t.text }]}>{v}</Text>
                </View>
              ))}
            </View>
            <Text style={[body(400), { fontSize: 12, lineHeight: 18.6, color: t.text65 }]}>{c.line2}</Text>
            {c.stage === "decide" ? <Quick c={c} b={b} tall /> : null}
          </Pressable>
        ))}
        {!b.loading && !list.length ? <Text style={[body(400), { paddingVertical: 30, textAlign: "center", fontSize: 14, color: t.muted }]}>Nothing here right now.</Text> : null}
      </ScrollView>
    </SafeAreaView>
  );
}

export function SubmissionsRedesign() {
  const b = useBoard();
  const { width } = useWindowDimensions();
  return Platform.OS === "web" && width >= COLUMN.wideFrom ? <Desktop b={b} /> : <Mobile b={b} />;
}

const s = StyleSheet.create({
  head: { flexDirection: "row", alignItems: "flex-end", gap: 16, paddingTop: 24, paddingHorizontal: 28, paddingBottom: 12 },
  h2: { fontSize: 32, lineHeight: 35.84, letterSpacing: -0.48 },
  search: { width: 300, minHeight: 36, paddingVertical: 6, paddingHorizontal: 10, fontSize: 14, borderWidth: 1 },
  board: { flexDirection: "row", gap: 14, paddingTop: 12, paddingHorizontal: 28, paddingBottom: 28, alignItems: "flex-start" },
  col: { flex: 1, minWidth: 0, gap: 10, minHeight: 420, padding: 10, borderWidth: 1 },
  card: { padding: 12, gap: 8, borderWidth: 1, borderRadius: 12 },
  best: { flexDirection: "row", justifyContent: "space-between", alignItems: "baseline", borderTopWidth: 1, paddingTop: 8 },
  seg: { flexDirection: "row", borderWidth: 1, borderRadius: 10, overflow: "hidden" },
  segBtn: { flex: 1, alignItems: "center", paddingVertical: 10, paddingHorizontal: 4 },
  mcard: { padding: 12, gap: 10, borderWidth: 1, borderRadius: 12 },
  stats: { flexDirection: "row", borderWidth: 1 },
  stat: { flex: 1, paddingVertical: 7, paddingHorizontal: 8 },
});
