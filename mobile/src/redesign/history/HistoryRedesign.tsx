/** History (11): timeframe, summary, search, status chips and a table on the desktop (#2a); one column of cards on the phone. */
import React from "react";
import { Image, Platform, Pressable, ScrollView, StyleSheet, Text, TextInput, useWindowDimensions, View } from "react-native";
import { useRouter } from "expo-router";
import { SafeAreaView } from "react-native-safe-area-context";

import { body, heading, mono } from "../fonts";
import { dayMonthYear, km, rand } from "../format";
import { Hatch } from "../Hatch";
import { Select } from "../submit/controls";
import { COLUMN, useTokens, type Tokens } from "../tokens";
import { Btn } from "../ui";
import { useScopeKey } from "../useScopeKey";
import { titleOf } from "../vehicle/model";
import { CoversGiven } from "./CoversGiven";
import { CHIPS, TIMEFRAMES, type Status } from "./model";
import { useHistory, type History } from "./useHistory";

type Item = History["shown"][number];

function Thumb({ uri, w = 64, h = 44 }: { uri?: string | null; w?: number; h?: number }) {
  const t = useTokens();
  return (
    <View style={{ width: w, height: h, borderRadius: 6, borderWidth: 1, borderColor: t.divider, overflow: "hidden" }}>
      {uri ? <Image source={{ uri }} style={StyleSheet.absoluteFill} resizeMode="cover" /> : <Hatch />}
    </View>
  );
}

/** Valued in the accent, Deal done in the text colour, the rest outlined (prototype statusTag). */
function StatusTag({ status }: { status: Status }) {
  const t = useTokens();
  const [bg, fg] = status === "Valued" ? [t.accent, t.onAccent] : status === "Deal done" ? [t.text, t.bg] : ["transparent", t.text];
  return (
    <View style={[s.tag, { backgroundColor: bg, borderColor: t.divider }]}>
      <Text style={[body(400), s.tagText, { color: fg }]}>{status}</Text>
    </View>
  );
}

const pick = (t: Tokens, on: boolean) => ({ backgroundColor: on ? t.text : "transparent", color: on ? t.bg : t.text });

function Timeframe({ h }: { h: History }) {
  const t = useTokens();
  const labels = h.months.map((m) => m.label);
  const toMonth = (l: string) => h.months.find((m) => m.label === l)?.m ?? h.custom[0];
  return (
    <>
      <View style={[s.seg, { borderColor: t.divider }]}>
        {TIMEFRAMES.map((o, i) => {
          const c = pick(t, h.tf === o.key);
          return (
            <Pressable key={o.key} onPress={() => h.setTf(o.key)} testID={`history-tf-${o.key}`} accessibilityRole="button"
              accessibilityState={{ selected: h.tf === o.key }}
              style={[s.segOpt, { backgroundColor: c.backgroundColor }, i < TIMEFRAMES.length - 1 && { borderRightWidth: 1, borderRightColor: t.divider }]}>
              <Text style={[body(500), { fontSize: 14, color: c.color }]}>{o.label}</Text>
            </Pressable>
          );
        })}
      </View>
      {h.tf === "custom" ? (
        <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
          <View style={{ width: 120 }}>
            <Select title="From" value={labels.find((l) => toMonth(l) === h.custom[0]) ?? null} options={labels}
              onChange={(l) => h.setCustom([toMonth(l), h.custom[1]])} testID="history-from" />
          </View>
          <Text style={[body(400), { fontSize: 15, color: t.muted }]}>to</Text>
          <View style={{ width: 120 }}>
            <Select title="To" value={labels.find((l) => toMonth(l) === h.custom[1]) ?? null} options={labels}
              onChange={(l) => h.setCustom([h.custom[0], toMonth(l)])} testID="history-to" />
          </View>
        </View>
      ) : null}
    </>
  );
}

function Filters({ h }: { h: History }) {
  const t = useTokens();
  const t15 = { borderColor: t.divider };
  return (
    <>
      {h.refreshError ? (
        <View style={{ flexDirection: "row", alignItems: "center", gap: 10 }} testID="history-refresh-error">
          <Text style={[body(400), { flex: 1, fontSize: 13, color: t.muted }]}>{"Couldn't refresh your history. Showing what loaded before."}</Text>
          <Btn label="Retry" onPress={h.reload} testID="history-refresh-retry" />
        </View>
      ) : null}
      <Text style={[heading(600), { fontSize: 20, color: t.text }]} testID="history-summary">{h.summary}</Text>
      <TextInput value={h.q} onChangeText={h.setQ} placeholder="Search reference, make, model or VIN" placeholderTextColor={t.muted}
        autoCorrect={false} testID="history-search"
        style={[body(400), s.search, t15, { backgroundColor: t.surface, color: t.text }]} />
      <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 8 }}>
        {CHIPS.map((c) => {
          const on = h.chip === c;
          const p = pick(t, on);
          return (
            <Pressable key={c} onPress={() => h.setChip(c)} testID={`history-chip-${c}`} accessibilityRole="button" accessibilityState={{ selected: on }}
              style={[s.chip, { borderColor: on ? t.text : t.divider, backgroundColor: p.backgroundColor }]}>
              <Text style={[body(500), { fontSize: 14, color: p.color }]}>{`${c} · ${h.counts[c]}`}</Text>
            </Pressable>
          );
        })}
      </ScrollView>
    </>
  );
}

const COLS: [string, number, "left" | "right"][] = [
  ["Reference", 132, "left"], ["Submitted", 131, "left"], ["Valuation", 126, "right"], ["Top cover", 125, "right"], ["Status", 124, "left"],
];

function Table({ h }: { h: History }) {
  const t = useTokens();
  const router = useRouter();
  const th = [body(600), s.th, { color: t.muted, borderBottomColor: t.divider }];
  const td = { borderBottomColor: t.rowLine };
  const money = [body(600), s.text14, { color: t.text, textAlign: "right" as const }];
  return (
    <View>
      <View style={s.tr}>
        <Text style={[...th, { width: 80 }]} />
        <Text style={[...th, { flex: 1 }]}>Vehicle</Text>
        {COLS.map(([l, w, a]) => <Text key={l} style={[...th, { width: w, textAlign: a }]}>{l}</Text>)}
      </View>
      {h.shown.map(({ raw: r, status }: Item) => (
        <Pressable key={r.id} onPress={() => router.push(`/vehicle/${r.id}` as never)} testID={`history-row-${r.id}`}
          style={({ hovered }: any) => [s.tr, hovered && { backgroundColor: t.selected }]}>
          <View style={[s.td, td, { width: 80 }]}><Thumb uri={r.front_photo} /></View>
          <View style={[s.td, td, { flex: 1, minWidth: 0 }]}>
            <Text numberOfLines={1} style={[heading(600), { fontSize: 16, lineHeight: 19, color: t.text }]}>{titleOf(r)}</Text>
            <Text style={[body(400), { fontSize: 12, lineHeight: 18.6, color: t.muted }]}>{r.mileage != null ? km(r.mileage) : ""}</Text>
          </View>
          <View style={[s.td, td, { width: 132 }]}><Text style={[mono, { fontSize: 13, lineHeight: 20.15, color: t.text }]}>{r.reference}</Text></View>
          <View style={[s.td, td, { width: 131 }]}><Text style={[body(400), s.text14, { color: t.text }]}>{dayMonthYear(r.created_at)}</Text></View>
          <View style={[s.td, td, { width: 126 }]}><Text style={money}>{r.status === "priced" ? rand(r.price) : "—"}</Text></View>
          <View style={[s.td, td, { width: 125 }]}><Text style={money}>{r.highest_cover_zar ? rand(r.highest_cover_zar) : "—"}</Text></View>
          <View style={[s.td, td, { width: 124, alignItems: "flex-start" }]}><StatusTag status={status} /></View>
        </Pressable>
      ))}
    </View>
  );
}

function Empty({ h }: { h: History }) {
  const t = useTokens();
  if (h.error) {
    return (
      <View style={{ padding: 24, alignItems: "center", gap: 10 }}>
        <Text style={[body(400), { textAlign: "center", fontSize: 15, color: t.muted }]}>{"Couldn't load your history."}</Text>
        <Btn label="Retry" onPress={h.reload} testID="history-retry" />
      </View>
    );
  }
  return h.loading || h.shown.length ? null : (
    <Text style={[body(400), { padding: 24, textAlign: "center", fontSize: 15, color: t.muted }]}>No vehicles in this timeframe match.</Text>
  );
}

function Desktop({ h }: { h: History }) {
  const t = useTokens();
  return (
    <ScrollView style={{ flex: 1, backgroundColor: t.bg }} contentContainerStyle={s.page}>
      <View style={{ flexDirection: "row", alignItems: "flex-end", gap: 16 }}>
        <Text style={[heading(600), s.h1, { flex: 1, color: t.text }]}>History</Text>
        <Btn label="Export CSV" onPress={h.exportCsv} disabled={h.loading || !!h.error} testID="history-export" />
      </View>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 12, flexWrap: "wrap" }}>
        <Text style={[body(600), s.kicker, { color: t.muted }]}>Timeframe</Text>
        <Timeframe h={h} />
      </View>
      <Filters h={h} />
      <Table h={h} />
      <Empty h={h} />
      <CoversGiven />
    </ScrollView>
  );
}

function Mobile({ h }: { h: History }) {
  const t = useTokens();
  const router = useRouter();
  return (
    <SafeAreaView edges={["top"]} style={{ flex: 1, backgroundColor: t.bg }}>
      <ScrollView contentContainerStyle={{ padding: 16, gap: 14 }}>
        <View style={{ flexDirection: "row", alignItems: "center", gap: 12 }}>
          <Text style={[heading(600), s.h2, { flex: 1, color: t.text }]}>History</Text>
          <Btn label="Export CSV" onPress={h.exportCsv} disabled={h.loading || !!h.error} style={{ minHeight: 44 }} testID="history-export" />
        </View>
        <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 8, alignItems: "center" }}>
          <Timeframe h={h} />
        </ScrollView>
        <Filters h={h} />
        {h.shown.map(({ raw: r, status }: Item) => (
          <Pressable key={r.id} onPress={() => router.push(`/vehicle/${r.id}` as never)} testID={`history-row-${r.id}`}
            style={[s.card, { borderColor: t.divider }]}>
            <View style={{ flexDirection: "row", gap: 10, alignItems: "center" }}>
              <Thumb uri={r.front_photo} w={64} h={48} />
              <View style={{ flex: 1, minWidth: 0 }}>
                <Text style={[heading(600), { fontSize: 16, lineHeight: 18.4, color: t.text }]}>{titleOf(r)}</Text>
                <Text numberOfLines={1} style={[body(400), { fontSize: 12, lineHeight: 18.6, color: t.muted }]}>
                  {[r.reference, dayMonthYear(r.created_at), r.mileage != null ? km(r.mileage) : null].filter(Boolean).join(" · ")}
                </Text>
              </View>
              <StatusTag status={status} />
            </View>
            <View style={[s.stats, { borderColor: t.divider }]}>
              {[["Valuation", r.status === "priced" ? rand(r.price) : "—"], ["Top cover", r.highest_cover_zar ? rand(r.highest_cover_zar) : "—"]].map(([k, v], i) => (
                <View key={k} style={[s.stat, i === 0 && { borderRightWidth: 1, borderRightColor: t.divider }]}>
                  <Text style={[body(600), { fontSize: 9, letterSpacing: 0.9, textTransform: "uppercase", color: t.muted }]}>{k}</Text>
                  <Text style={[heading(600), { fontSize: 15, color: t.text }]}>{v}</Text>
                </View>
              ))}
            </View>
          </Pressable>
        ))}
        <Empty h={h} />
        <CoversGiven />
      </ScrollView>
    </SafeAreaView>
  );
}

function Screen() {
  const h = useHistory();
  const { width } = useWindowDimensions();
  return Platform.OS === "web" && width >= COLUMN.wideFrom ? <Desktop h={h} /> : <Mobile h={h} />;
}

/** Keyed by user and acting dealership: a change starts the screen afresh (filters, search, the old rows). */
export function HistoryRedesign() {
  return <Screen key={useScopeKey()} />;
}

const s = StyleSheet.create({
  page: { paddingTop: 36, paddingHorizontal: 40, paddingBottom: 44, gap: 16 },
  h1: { fontSize: 42, lineHeight: 47.04, letterSpacing: -0.63 },
  h2: { fontSize: 32, lineHeight: 35.84, letterSpacing: -0.48 },
  kicker: { fontSize: 11, letterSpacing: 1.32, textTransform: "uppercase" },
  seg: { flexDirection: "row", borderWidth: 1, borderRadius: 10, overflow: "hidden" },
  segOpt: { paddingVertical: 9, paddingHorizontal: 14, justifyContent: "center" },
  search: { minHeight: 46, paddingVertical: 6, paddingHorizontal: 10, fontSize: 15, borderWidth: 1, borderRadius: 8 },
  chip: { paddingVertical: 8, paddingHorizontal: 16, borderRadius: 999, borderWidth: 1 },
  tr: { flexDirection: "row", alignItems: "stretch" },
  th: { fontSize: 11, lineHeight: 17.05, letterSpacing: 0.88, textTransform: "uppercase", padding: 6.8, borderBottomWidth: 1 },
  td: { padding: 6.8, borderBottomWidth: 1, justifyContent: "center" },
  text14: { fontSize: 14, lineHeight: 21.7 },
  tag: { borderWidth: 1, borderRadius: 999, paddingVertical: 3, paddingHorizontal: 10 },
  tagText: { fontSize: 11, lineHeight: 17.05, letterSpacing: 0.22 },
  card: { padding: 12, gap: 10, borderWidth: 1, borderRadius: 12 },
  stats: { flexDirection: "row", borderWidth: 1 },
  stat: { flex: 1, paddingVertical: 7, paddingHorizontal: 8 },
});
