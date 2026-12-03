/**
 * My submissions as a pipeline board: desktop 1e (four columns) and phone 1f (three tabs), docs/design/README.md.
 * Replaces both the submissions list and Deal outcomes under the flag. Fills the width (this repo's rule).
 */
import React, { useState } from "react";
import { ActivityIndicator, Image, ScrollView, StyleSheet, Text, TextInput, View, useWindowDimensions } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { useRouter } from "expo-router";
import { Pressable } from "@/src/components/HapticButtons";
import { radius, useThemeColors } from "@/src/theme";
import { useAuth } from "@/src/context/AuthContext";
import { formatZAR } from "@/src/utils/format";
import { PrimaryButton, SecondaryButton, useTradeStyles } from "@/src/features/vehicle/trade/TradeParts";
import {
  boardStage, cardTitle, COLUMNS, contextLine, matches, needLine, phoneCells, phoneTabMatch, topCoverLine, type BoardSub, type PhoneTab,
} from "@/src/features/board/boardModel";
import { useBoard, type Board } from "@/src/features/board/useBoard";

export function SubmissionsBoard() {
  const b = useBoard();
  const wide = useWindowDimensions().width >= 1024;
  const c = useThemeColors();
  const s = useTradeStyles();
  const router = useRouter();
  const [tab, setTab] = useState<PhoneTab>("decide");
  const list = b.subs.filter((x) => matches(x, b.query));
  const decideN = b.subs.filter((x) => boardStage(x) === "decide").length;
  if (b.loading && !b.subs.length) return <SafeAreaView style={[styles.center, { backgroundColor: c.bg }]}><ActivityIndicator color={c.text} /></SafeAreaView>;

  const header = (
    <View style={{ flexDirection: wide ? "row" : "column", alignItems: wide ? "flex-end" : "stretch", gap: wide ? 16 : 10 }}>
      <View style={{ flex: wide ? 1 : undefined }}>
        <Text style={s.h2}>My submissions</Text>
        <Text style={[s.muted, { fontSize: 14 }]} testID="board-need">{needLine(b.subs)}</Text>
      </View>
      <TextInput value={b.query} onChangeText={b.setQuery} placeholder="Search vehicle, reference or VIN" placeholderTextColor={c.textSecondary}
        accessibilityLabel="Search submissions" style={[styles.search, { width: wide ? 300 : "100%", color: c.text, borderColor: c.border, backgroundColor: c.inputBg }]} />
      {wide ? <PrimaryButton label="New submission" onPress={() => router.push("/(app)/submit" as never)} style={{ paddingHorizontal: 18 }} /> : null}
    </View>
  );

  return (
    <SafeAreaView style={{ flex: 1, backgroundColor: c.bg }} edges={["top"]} testID="submissions-board">
      <ScrollView contentContainerStyle={{ padding: wide ? 28 : 16, gap: 16 }}>
        {header}
        {b.error ? <Text style={{ color: c.tradeDanger }}>{b.error}</Text> : null}
        {wide ? (
          <View style={{ flexDirection: "row", gap: 14, alignItems: "flex-start" }}>
            {COLUMNS.map((col) => {
              const cards = list.filter((x) => boardStage(x) === col.stage);
              return (
                <View key={col.stage} testID={`board-col-${col.stage}`}
                  style={[styles.col, { borderColor: c.border, backgroundColor: col.stage === "decide" ? c.limeTint : "transparent" }]}>
                  <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "baseline" }}>
                    <Text style={{ fontSize: 15, fontWeight: "800", color: c.text }}>{col.label}</Text>
                    <Text style={[s.money, { fontSize: 15 }]}>{cards.length}</Text>
                  </View>
                  <Text style={[s.muted, { fontSize: 12, marginBottom: 6 }]}>{col.hint}</Text>
                  {cards.map((x) => <Card key={x.id} s={x} b={b} />)}
                </View>
              );
            })}
          </View>
        ) : (
          <>
            <View style={[styles.seg, { borderColor: c.border }]} accessibilityRole="tablist">
              {([["decide", `Your call · ${decideN}`], ["await", "Valuing"], ["closed", "Closed"]] as [PhoneTab, string][]).map(([k, l]) => (
                <Pressable key={k} onPress={() => setTab(k)} accessibilityRole="tab" accessibilityState={{ selected: tab === k }} testID={`board-tab-${k}`}
                  style={{ flex: 1, minHeight: 44, alignItems: "center", justifyContent: "center", backgroundColor: tab === k ? c.lime : "transparent" }}>
                  <Text style={{ fontSize: 13, fontWeight: "700", color: tab === k ? c.onLime : c.text }}>{l}</Text>
                </Pressable>
              ))}
            </View>
            {list.filter((x) => phoneTabMatch(x, tab)).map((x) => <Card key={x.id} s={x} b={b} phone />)}
            {!list.some((x) => phoneTabMatch(x, tab)) ? <Text style={[s.muted, { fontSize: 14 }]}>Nothing here.</Text> : null}
            <PrimaryButton label="New submission" onPress={() => router.push("/(app)/submit" as never)} />
          </>
        )}
      </ScrollView>
    </SafeAreaView>
  );
}

function Card({ s: sub, b, phone }: { s: BoardSub; b: Board; phone?: boolean }) {
  const s = useTradeStyles();
  const c = useThemeColors();
  const router = useRouter();
  const { user } = useAuth();
  const canRecord = !!(user?.is_manager ?? user?.is_pricing_agent);
  const decide = boardStage(sub) === "decide";
  // The card opens the vehicle; its action buttons sit beside that link, not inside it (no button inside a button on web).
  return (
    <View style={[styles.card, { borderColor: c.border, backgroundColor: c.card }]}>
      <Pressable onPress={() => router.push(`/vehicle/${sub.id}` as never)} accessibilityRole="link" testID={`board-card-${sub.id}`} style={{ gap: 8 }}>
      <View style={{ flexDirection: "row", gap: 10 }}>
        {sub.front_photo ? <Image source={{ uri: sub.front_photo }} style={styles.thumb} /> : <View style={[styles.thumb, { backgroundColor: c.cardElev }]} />}
        <View style={{ flex: 1, minWidth: 0 }}>
          <Text style={{ fontSize: 14, fontWeight: "800", color: c.text }} numberOfLines={1}>{cardTitle(sub)}</Text>
          <Text style={[s.muted, { fontSize: 12 }]} numberOfLines={1}>{[sub.derivative_name, sub.reference].filter(Boolean).join(" · ")}</Text>
        </View>
      </View>
      {phone ? (
        <View style={[styles.cells, { borderColor: c.border }]}>
          {phoneCells(sub).map(([k, v], i) => (
            <View key={k} style={{ flex: 1, padding: 7, borderLeftWidth: i ? 1 : 0, borderLeftColor: c.border }}>
              <Text style={[s.eyebrow, { fontSize: 9 }]}>{k}</Text>
              <Text style={[s.money, { fontSize: 15 }]}>{v}</Text>
            </View>
          ))}
        </View>
      ) : (
        <View style={{ flexDirection: "row", justifyContent: "space-between", gap: 8 }}>
          <Text style={{ fontSize: 12, color: c.text, flexShrink: 1 }} numberOfLines={1}>{topCoverLine(sub)}</Text>
          <Text style={[s.money, { fontSize: 13 }]}>{sub.highest_cover_zar ? formatZAR(sub.highest_cover_zar) : "—"}</Text>
        </View>
      )}
      <Text style={[s.muted, { fontSize: 12 }]} numberOfLines={2}>{contextLine(sub)}</Text>
      </Pressable>
      {decide && canRecord ? (
        <View style={{ flexDirection: "row", gap: 8 }}>
          <PrimaryButton label="Deal done" onPress={() => b.quickDone(sub)} disabled={!sub.top_cover_id || b.busyId === sub.id}
            accessibilityLabel={sub.top_cover_id ? `Deal done with ${sub.top_cover_name || "the top cover"}` : "Deal done (no cover yet)"}
            style={{ flex: 1, minHeight: 40 }} testID={`board-done-${sub.id}`} />
          <SecondaryButton label="No deal" onPress={() => b.quickNo(sub)} disabled={b.busyId === sub.id} style={{ flex: 1, minHeight: 40 }} testID={`board-nodeal-${sub.id}`} />
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  center: { flex: 1, alignItems: "center", justifyContent: "center" },
  search: { minHeight: 44, borderWidth: 1, borderRadius: radius.md, paddingHorizontal: 12, fontSize: 14 },
  col: { flex: 1, minWidth: 0, borderWidth: 1, borderRadius: radius.md, padding: 12, gap: 8 },
  card: { borderWidth: StyleSheet.hairlineWidth, borderRadius: radius.md, padding: 10, gap: 8 },
  thumb: { width: 56, height: 42, borderRadius: 4 },
  cells: { flexDirection: "row", borderWidth: 1, borderRadius: radius.sm },
  seg: { flexDirection: "row", borderWidth: 1, borderRadius: radius.md, overflow: "hidden" },
});
