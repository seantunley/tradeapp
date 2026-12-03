/**
 * History 2a (docs/design/README.md): search, five filter pills with counts, and a table (thumbnail, vehicle and km,
 * reference, submitted, valuation, top cover, status) that becomes cards on a phone. Rows open the vehicle. Export
 * CSV downloads the filtered rows (web). Same data as today's History (`/api/history`, searched on the server).
 */
import React, { useCallback, useEffect, useMemo, useState } from "react";
import { FlatList, Image, Platform, StyleSheet, Text, View, useWindowDimensions } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { useFocusEffect, useRouter } from "expo-router";
import { Pressable } from "@/src/components/HapticButtons";
import { radius, useThemeColors } from "@/src/theme";
import { apiFetch } from "@/src/api";
import { useLoadOnOpen } from "@/src/hooks/useLoadOnOpen";
import { useBottomTabBarHeight } from "@/src/utils/useSafeTabBarHeight";
import { SecondaryButton, Tag, TradeInput, useTradeStyles } from "@/src/features/vehicle/trade/TradeParts";
import {
  applyFilter, dateOf, filterPills, historyCsv, historyStatus, kmOf, titleOf, topCoverOf, valuationOf,
  type FilterKey, type HistoryRow,
} from "./historyModel";

export function TradeHistory() {
  const c = useThemeColors();
  const s = useTradeStyles();
  const router = useRouter();
  const wide = useWindowDimensions().width >= 1024;
  const tabBar = useBottomTabBarHeight();
  const [q, setQ] = useState("");
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<FilterKey>("All");
  const [rows, setRows] = useState<HistoryRow[]>([]);
  const [visits, setVisits] = useState(0);
  useEffect(() => { const t = setTimeout(() => setQuery(q.trim()), 300); return () => clearTimeout(t); }, [q]);
  useFocusEffect(useCallback(() => { setVisits((n) => n + 1); }, []));
  const request = useCallback(async () => {
    const r = await apiFetch(`/api/history${query ? `?q=${encodeURIComponent(query)}` : ""}`);
    return ((r?.submissions as HistoryRow[]) || []);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `visits` reloads on each return to the tab
  }, [query, visits]);
  const loading = useLoadOnOpen(request, { apply: setRows });
  const pills = useMemo(() => filterPills(rows), [rows]);
  const shown = useMemo(() => applyFilter(rows, filter), [rows, filter]);
  const open = (id: string) => router.push({ pathname: "/(app)/vehicle/[id]", params: { id, from: "/(app)/history" } } as never);
  const exportCsv = () => {
    const url = URL.createObjectURL(new Blob([historyCsv(shown)], { type: "text/csv" }));
    const a = document.createElement("a");
    a.href = url; a.download = `tradeapp-history-${new Date().toISOString().slice(0, 10)}.csv`; a.click();
    URL.revokeObjectURL(url);
  };

  const header = (
    <View style={{ gap: 14, paddingBottom: 8 }}>
      <View style={{ flexDirection: "row", alignItems: "flex-end", gap: 16 }}>
        <Text style={[s.h2, { flex: 1, fontSize: wide ? 34 : 26 }]}>History</Text>
        {Platform.OS === "web" ? <SecondaryButton label="Export CSV" onPress={exportCsv} testID="history-export" /> : null}
      </View>
      <TradeInput label="Search" value={q} onChangeText={setQ} placeholder="Search reference, make, model or VIN" autoCapitalize="none" testID="history-search" />
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
        {pills.map((p) => {
          const on = p.key === filter;
          return (
            <Pressable key={p.key} onPress={() => setFilter(p.key)} accessibilityRole="tab" accessibilityState={{ selected: on }} testID={`history-pill-${p.key}`}
              style={[styles.pill, { borderColor: on ? c.text : c.border, backgroundColor: on ? c.text : "transparent" }]}>
              <Text style={{ color: on ? c.bg : c.text, fontSize: 14 }}>{p.label}</Text>
            </Pressable>
          );
        })}
      </View>
      {wide ? (
        <View style={[styles.tr, { borderBottomColor: c.border }]}>
          {["", "Vehicle", "Reference", "Submitted", "Valuation", "Top cover", "Status"].map((h, i) => (
            <Text key={h || i} style={[s.eyebrow, COLS[i]]}>{h}</Text>
          ))}
        </View>
      ) : null}
    </View>
  );

  return (
    <SafeAreaView style={{ flex: 1, backgroundColor: c.bg }} edges={wide ? [] : ["top"]} testID="trade-history">
      <FlatList
        data={shown}
        keyExtractor={(r) => r.id}
        ListHeaderComponent={header}
        contentContainerStyle={{ paddingHorizontal: wide ? 40 : 16, paddingTop: wide ? 36 : 16, paddingBottom: tabBar + 24, gap: wide ? 0 : 10 }}
        ListEmptyComponent={<Text style={[s.muted, { textAlign: "center", padding: 24 }]}>{loading ? "Loading…" : "No vehicles match."}</Text>}
        renderItem={({ item }) => (wide ? <Row r={item} onPress={() => open(item.id)} /> : <Card r={item} onPress={() => open(item.id)} />)}
        initialNumToRender={20}
        windowSize={7}
      />
    </SafeAreaView>
  );
}

const COLS = [{ width: 80 }, { flex: 3 }, { flex: 1.3 }, { flex: 1.2 }, { flex: 1.2, textAlign: "right" as const }, { flex: 1.2, textAlign: "right" as const }, { flex: 1.2, paddingLeft: 16 }];

function Thumb({ uri }: { uri?: string | null }) {
  const c = useThemeColors();
  return uri ? <Image source={{ uri }} style={styles.thumb} /> : <View style={[styles.thumb, { borderWidth: 1, borderColor: c.border }]} />;
}

function StatusTag({ r }: { r: HistoryRow }) {
  const st = historyStatus(r);
  return <Tag label={st} accent={st === "Valued"} />;
}

function Row({ r, onPress }: { r: HistoryRow; onPress: () => void }) {
  const c = useThemeColors();
  const s = useTradeStyles();
  return (
    <Pressable onPress={onPress} accessibilityRole="link" testID={`history-row-${r.id}`} style={[styles.tr, { borderBottomColor: c.border, minHeight: 64 }]}>
      <View style={COLS[0]}><Thumb uri={r.front_photo} /></View>
      <View style={COLS[1]}>
        <Text style={{ color: c.text, fontSize: 16, fontWeight: "700" }} numberOfLines={1}>{titleOf(r)}</Text>
        <Text style={[s.muted, { fontSize: 12 }]}>{kmOf(r)}</Text>
      </View>
      <Text style={[COLS[2], { color: c.text, fontFamily: "monospace", fontSize: 13 }]}>{r.reference}</Text>
      <Text style={[COLS[3], { color: c.text }]}>{dateOf(r.created_at)}</Text>
      <Text style={[COLS[4], s.money]}>{valuationOf(r)}</Text>
      <Text style={[COLS[5], s.money]}>{topCoverOf(r)}</Text>
      <View style={[COLS[6], { alignItems: "flex-start" }]}><StatusTag r={r} /></View>
    </Pressable>
  );
}

function Card({ r, onPress }: { r: HistoryRow; onPress: () => void }) {
  const c = useThemeColors();
  const s = useTradeStyles();
  return (
    <Pressable onPress={onPress} accessibilityRole="link" testID={`history-row-${r.id}`} style={[s.card, { flexDirection: "row", gap: 12, padding: 12, alignItems: "center" }]}>
      <Thumb uri={r.front_photo} />
      <View style={{ flex: 1, gap: 2 }}>
        <Text style={{ color: c.text, fontWeight: "700" }} numberOfLines={1}>{titleOf(r)}</Text>
        <Text style={[s.muted, { fontSize: 12 }]}>{[r.reference, kmOf(r), dateOf(r.created_at)].filter(Boolean).join(" · ")}</Text>
        <Text style={[s.muted, { fontSize: 12 }]}>{`Valuation ${valuationOf(r)} · Top cover ${topCoverOf(r)}`}</Text>
      </View>
      <StatusTag r={r} />
    </Pressable>
  );
}

const styles = StyleSheet.create({
  pill: { minHeight: 36, paddingHorizontal: 16, justifyContent: "center", borderRadius: radius.pill, borderWidth: 1 },
  tr: { flexDirection: "row", alignItems: "center", gap: 8, paddingVertical: 10, borderBottomWidth: StyleSheet.hairlineWidth },
  thumb: { width: 64, height: 44, borderRadius: 6 },
});
