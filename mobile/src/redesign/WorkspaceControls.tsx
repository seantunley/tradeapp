import React, { useEffect, useState } from "react";
import { Image, Pressable, StyleSheet, Text, View, useWindowDimensions } from "react-native";
import { NavIcon } from "./NavIcon";
import { Btn, Field } from "./ui";
import { C, radius } from "./tokens";
import { TYPE } from "./fonts";
import type { Col } from "./Table";

export type ViewMode = "grid" | "list";

export function WorkspaceControls({ query, onQuery, placeholder, filtersOpen, onFilters, sortLabel, onSort, mode, onMode, searchID }: {
  query: string; onQuery: (v: string) => void; placeholder: string; filtersOpen: boolean; onFilters: () => void;
  sortLabel: string; onSort: () => void; mode: ViewMode; onMode: (v: ViewMode) => void; searchID: string;
}) {
  return <View style={s.toolbar}>
    <View style={s.search}><NavIcon name="search" size={20} color={C.void} /><Field value={query} onChangeText={onQuery} placeholder={placeholder} accessibilityLabel={placeholder} autoCorrect={false} testID={searchID} placeholderTextColor={C.fog} style={{ flex: 1, minWidth: 0, color: C.void, borderWidth: 0, backgroundColor: C.white, minHeight: 36, paddingHorizontal: 6 }} /></View>
    <Btn small icon="filter" label="Filter" on={filtersOpen} onPress={onFilters} testID={searchID + "-filter"} />
    <Btn small icon="down" label={sortLabel} onPress={onSort} testID={searchID + "-sort"} />
    <View style={s.views}>
      <Btn small icon="grid" label="" accessibilityLabel="Grid view" style={{ borderRadius: 6 }} on={mode === "grid"} onPress={() => onMode("grid")} testID={searchID + "-grid"} />
      <Btn small icon="list" label="" accessibilityLabel="List view" style={{ borderRadius: 6 }} on={mode === "list"} onPress={() => onMode("list")} testID={searchID + "-list"} />
    </View>
  </View>;
}

/** Reuse live list cell renderers, preserving every status, field and action. */
export function WorkspaceGrid<T>({ rows, rowKey, columns, photo, onOpen, empty }: {
  rows: T[]; rowKey: (row: T) => string; columns: Col<T>[]; photo: (row: T) => string | null | undefined;
  onOpen: (row: T) => void; empty: React.ReactNode;
}) {
  const { width } = useWindowDimensions();
  const [page, setPage] = useState(0);
  const size = 24;
  const pages = Math.max(1, Math.ceil(rows.length / size));
  const current = Math.min(page, pages - 1);
  useEffect(() => { if (page !== current) setPage(current); }, [current, page]);
  if (!rows.length) return <>{empty}</>;
  return <View style={{ gap: 12 }}><View style={s.grid}>{rows.slice(current * size, (current + 1) * size).map(row => {
    const uri = photo(row);
    const car = columns.find(c => c.key === "car");
    return <View key={rowKey(row)} style={[s.card, { width: width >= 1440 ? "32%" : width >= 960 ? "48.5%" : "100%" }]}>
      <Pressable accessibilityRole="link" accessibilityLabel="Open vehicle" onPress={() => onOpen(row)} style={({ hovered }: any) => [s.photo, hovered && { opacity: 0.85 }]}>
        {uri ? <Image source={{ uri }} style={StyleSheet.absoluteFill} resizeMode="cover" /> : null}
      </Pressable>
      <View style={s.content}>
        {car ? car.render(row) : null}
        {columns.filter(c => !["car", "photo", "th", "act", "open"].includes(c.key)).map(c => {
          const value = c.render(row);
          return <View key={c.key} style={{ gap: 3 }}>
            {c.label ? <Text style={[TYPE.textXs, { color: C.sand }]}>{c.label}</Text> : null}
            {typeof value === "string" || typeof value === "number" ? <Text style={[TYPE.textSm, { color: C.white }]}>{value}</Text> : value}
          </View>;
        })}
        {columns.filter(c => c.key === "act" || c.key === "open").map(c => <View key={c.key}>{c.render(row)}</View>)}
      </View>
    </View>;
  })}</View>{pages > 1 ? <View style={s.toolbar}>
    <Btn small label="Previous" disabled={current === 0} onPress={() => setPage(current - 1)} />
    <Text style={[TYPE.textSm, { color: C.sand }]}>{`${current * size + 1}–${Math.min(rows.length, (current + 1) * size)} of ${rows.length}`}</Text>
    <Btn small label="Next" disabled={current + 1 >= pages} onPress={() => setPage(current + 1)} />
  </View> : null}</View>;
}
const s = StyleSheet.create({
  search: { flex: 1, minWidth: 200, flexDirection: "row", alignItems: "center", backgroundColor: C.white, borderRadius: 8, paddingLeft: 12 },
  toolbar: { flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: 10 },
  views: { flexDirection: "row", gap: 4 },
  grid: { flexDirection: "row", flexWrap: "wrap", justifyContent: "flex-start", gap: 12 },
  card: { backgroundColor: C.ink, borderWidth: 1, borderColor: C.mist, borderRadius: radius.block, overflow: "hidden" },
  photo: { aspectRatio: 2.2, backgroundColor: C.slate, overflow: "hidden" },
  content: { padding: 12, gap: 8 },
});
