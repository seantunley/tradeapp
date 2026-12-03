/**
 * Give cover, desktop 1g (queue + focus panel) and phone 1h (one car at a time), docs/design/README.md. Fills the width
 * (this repo's rule). Covers don't expire, so the queue shows no "closes in".
 */
import React from "react";
import { ActivityIndicator, Image, ScrollView, StyleSheet, Text, View, useWindowDimensions } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { useRouter } from "expo-router";
import { Pressable } from "@/src/components/HapticButtons";
import { numberStyle, useThemeColors } from "@/src/theme";
import { formatZAR } from "@/src/utils/format";
import { kf } from "@/src/features/vehicle/trade/tradeModel";
import { PrimaryButton, SecondaryButton, Tag, useTradeStyles } from "@/src/features/vehicle/trade/TradeParts";
import { COVER_STATE, rowMeta, rowMoney, rowTitle } from "@/src/features/givecover/giveModel";
import { useGiveCover, type GiveTab } from "@/src/features/givecover/useGiveCover";
import { FocusSections } from "@/src/features/givecover/FocusSections";
import { CoverBox, TransUnionPanel } from "@/src/features/givecover/CoverBox";

const TAB_LABEL: Record<GiveTab, string> = { waiting: "Waiting", given: "Given", declined: "Declined" };
const SLOTS = ["front_quarter", "front", "driver_side", "passenger_side", "rear", "interior"];

export function GiveCoverScreen() {
  const g = useGiveCover();
  const wide = useWindowDimensions().width >= 1024;
  const c = useThemeColors();
  if (g.loading && !g.lists.waiting.length && !g.lists.given.length) {
    return <SafeAreaView style={[styles.center, { backgroundColor: c.bg }]}><ActivityIndicator color={c.text} /></SafeAreaView>;
  }
  return wide ? <Desktop g={g} /> : <Phone g={g} />;
}

function Desktop({ g }: { g: ReturnType<typeof useGiveCover> }) {
  const s = useTradeStyles();
  const c = useThemeColors();
  const rows = g.lists[g.tab];
  const sub = g.focus?.sub;
  return (
    <SafeAreaView style={{ flex: 1, backgroundColor: c.bg }} edges={["top"]} testID="give-cover-desktop">
      <View style={{ flex: 1, flexDirection: "row" }}>
        <View style={[styles.queue, { borderRightColor: c.border }]}>
          <View style={{ flexDirection: "row", borderBottomWidth: 1, borderBottomColor: c.border }} accessibilityRole="tablist">
            {(Object.keys(TAB_LABEL) as GiveTab[]).map((t) => (
              <Pressable key={t} onPress={() => g.setTab(t)} accessibilityRole="tab" accessibilityState={{ selected: g.tab === t }} testID={`give-tab-${t}`}
                style={{ flex: 1, minHeight: 44, alignItems: "center", justifyContent: "center", borderBottomWidth: 2, marginBottom: -1, borderBottomColor: g.tab === t ? c.lime : "transparent" }}>
                <Text style={{ fontSize: 13, fontWeight: "700", color: g.tab === t ? c.text : c.textSecondary }}>{`${TAB_LABEL[t]} · ${g.lists[t].length}`}</Text>
              </Pressable>
            ))}
          </View>
          <ScrollView>
            {!rows.length ? <Text style={[s.muted, { padding: 16, fontSize: 13 }]}>{g.tab === "waiting" ? "All caught up." : "Nothing here."}</Text> : null}
            {rows.map((r) => (
              <Pressable key={r.id} onPress={() => g.select(r.id)} testID={`give-row-${r.id}`}
                style={[styles.qrow, { borderBottomColor: c.border, backgroundColor: r.id === g.selectedId ? c.limeTint : "transparent" }]}>
                <Text style={{ fontSize: 14, fontWeight: "700", color: c.text }} numberOfLines={1}>{rowTitle(r)}</Text>
                <Text style={[s.muted, { fontSize: 12 }]} numberOfLines={1}>{rowMeta(r)}</Text>
                <View style={{ flexDirection: "row", justifyContent: "space-between" }}>
                  <Text style={[s.money, { fontSize: 13 }]}>{rowMoney(r)}</Text>
                  {r.my_cover?.status ? <Text style={[s.muted, { fontSize: 12 }]}>{COVER_STATE[r.my_cover.status] || ""}</Text> : null}
                  {g.tab === "declined" ? <Text onPress={() => g.restore(r.id)} style={{ fontSize: 12, color: c.text, textDecorationLine: "underline" }}>Restore</Text> : null}
                </View>
              </Pressable>
            ))}
          </ScrollView>
        </View>
        <ScrollView style={{ flex: 1 }} contentContainerStyle={{ padding: 28, gap: 16 }}>
          {!sub ? (
            <Text style={[s.muted, { fontSize: 15 }]}>{g.selectedId ? "Loading the car…" : "All caught up. No cars are waiting for your cover."}</Text>
          ) : (
            <>
              <View style={{ flexDirection: "row", justifyContent: "space-between", gap: 12 }}>
                <View style={{ flex: 1 }}>
                  {sub.reference ? <Text style={s.eyebrow}>{sub.reference}</Text> : null}
                  <Text style={s.h2}>{rowTitle(sub)}</Text>
                  <Text style={[s.muted, { fontSize: 14 }]}>{rowMeta(sub)}</Text>
                </View>
                <Tag label={g.focus?.myCover ? "Cover given" : g.tab === "declined" ? "Declined" : "Waiting"} accent={!!g.focus?.myCover} />
              </View>
              <View style={{ flexDirection: "row", gap: 8 }}>
                {SLOTS.map((k) => sub.photos?.[k] ? (
                  <Image key={k} source={{ uri: sub.photos[k] }} style={[styles.thumb, { borderColor: c.border }]} accessibilityLabel={k.replace("_", " ")} />
                ) : <View key={k} style={[styles.thumb, { borderColor: c.border }]} />)}
              </View>
              <View style={{ flexDirection: "row", gap: 20, alignItems: "flex-start" }}>
                <View style={{ flex: 1, minWidth: 0 }}><FocusSections sub={sub} /></View>
                <View style={{ width: 320, gap: 14 }}>
                  <CoverBox g={g} />
                  <TransUnionPanel sub={sub} />
                </View>
              </View>
            </>
          )}
        </ScrollView>
      </View>
    </SafeAreaView>
  );
}

/** 1h: one car at a time, a −/+ R1 000 stepper around the number, and a sticky Decline / Give cover bar. */
function Phone({ g }: { g: ReturnType<typeof useGiveCover> }) {
  const s = useTradeStyles();
  const c = useThemeColors();
  const router = useRouter();
  const sub = g.focus?.sub;
  const left = g.lists.waiting.length;
  if (!left && !sub) {
    return (
      <SafeAreaView style={[styles.center, { backgroundColor: c.bg, gap: 8 }]} testID="give-cover-phone">
        <Text style={{ fontSize: 22, fontWeight: "800", color: c.text }}>All caught up</Text>
        <Text style={[s.muted, { fontSize: 14 }]}>{"No cars are waiting for your cover."}</Text>
      </SafeAreaView>
    );
  }
  const photo = sub?.photos?.front_quarter || sub?.photos?.front;
  const shown: number | null = g.value ?? sub?.tu_values_trade ?? null; // starts at the trade value
  return (
    <SafeAreaView style={{ flex: 1, backgroundColor: c.bg }} edges={["top", "bottom"]} testID="give-cover-phone">
      <ScrollView contentContainerStyle={{ padding: 16, gap: 14 }}>
        <Text style={s.eyebrow}>{`Give cover · ${left} waiting`}</Text>
        {!sub ? <ActivityIndicator color={c.text} /> : (
          <>
            {photo ? <Image source={{ uri: photo }} style={{ width: "100%", height: 200, borderRadius: 10 }} /> : null}
            <Text style={{ fontSize: 20, fontWeight: "800", color: c.text }}>{rowTitle(sub)}</Text>
            <Text style={[s.muted, { fontSize: 13 }]}>{rowMeta(sub)}</Text>
            <View style={{ flexDirection: "row", gap: 10 }}>
              {[["Trade value", sub.tu_values_trade ? kf(sub.tu_values_trade) : "—"], ["Recon", sub.reconditioning_total_zar ? kf(sub.reconditioning_total_zar) : "—"]].map(([k, v]) => (
                <View key={k} style={[s.card, { flex: 1, padding: 12 }]}>
                  <Text style={[s.eyebrow, { fontSize: 10 }]}>{k}</Text>
                  <Text style={[s.money, { fontSize: 18 }]}>{v}</Text>
                </View>
              ))}
            </View>
            <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 18 }}>
              <SecondaryButton label="−" onPress={() => g.setValue(Math.max(0, (shown || 0) - 1000))} accessibilityLabel="Minus R1 000" style={{ width: 56 }} />
              <Text style={[numberStyle, { fontSize: 38, fontWeight: "800", color: c.text, minWidth: 170, textAlign: "center" }]} testID="give-cover-number">
                {shown ? formatZAR(shown) : "R —"}
              </Text>
              <SecondaryButton label="+" onPress={() => g.setValue((shown || 0) + 1000)} accessibilityLabel="Plus R1 000" style={{ width: 56 }} />
            </View>
            <SecondaryButton label="All details" onPress={() => router.push({ pathname: "/vehicle/[id]", params: { id: sub.id, cover: "1" } } as never)} />
          </>
        )}
      </ScrollView>
      {sub ? (
        <View style={[styles.sticky, { borderTopColor: c.border, backgroundColor: c.bg }]}>
          <SecondaryButton label="Decline" onPress={g.decline} disabled={!!g.busy || !!g.focus?.myCover} style={{ width: 110 }} testID="give-cover-decline" />
          <PrimaryButton label={shown ? `Give cover · ${kf(shown)}` : "Give cover"} style={{ flex: 1 }} testID="give-cover-give"
            onPress={() => g.give(shown)} disabled={!shown} loading={g.busy === "give"} />
        </View>
      ) : null}
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  center: { flex: 1, alignItems: "center", justifyContent: "center" },
  queue: { width: 300, borderRightWidth: 1 },
  qrow: { paddingHorizontal: 14, paddingVertical: 12, gap: 3, borderBottomWidth: StyleSheet.hairlineWidth },
  thumb: { flex: 1, aspectRatio: 4 / 3, borderRadius: 6, borderWidth: StyleSheet.hairlineWidth },
  sticky: { flexDirection: "row", gap: 10, paddingHorizontal: 16, paddingVertical: 12, borderTopWidth: StyleSheet.hairlineWidth },
});
