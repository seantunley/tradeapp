/** Give cover browse, desktop (#6a): filters on the left; tabs, search, sort, "new since your last visit" and earlier. */
import React, { useState } from "react";
import { Pressable, ScrollView, StyleSheet, Text, TextInput, View } from "react-native";

import { body, heading } from "../fonts";
import { NavIcon } from "../NavIcon";
import { useTokens } from "../tokens";
import { useNow } from "../useNow";
import { Tag } from "../ui";
import { CarCard } from "./CarCard";
import { FilterSidebar } from "./FilterSidebar";
import { ListStatus } from "./ListStatus";
import { isNew, type GiveCar } from "./filters";
import { lastOpened, TABS, type GiveScreenProps } from "./shared";

export function GiveDesktop({ g, open, flash, onFlashX, onPing }: GiveScreenProps) {
  const t = useTokens();
  const now = useNow();
  // As many ~270px cards as fit (3 at the mockup's 1180, 4 on a wide screen), at least 3, and 4 with the filters folded.
  const [mainW, setMainW] = useState(0);
  const cols = Math.max(g.sideShut ? 4 : 3, Math.floor((mainW - 56 + 14) / (270 + 14)));
  const grid = (cars: GiveCar[]) => (
    <View style={s.grid}>
      {cars.map((c) => (
        <View key={c.id} style={[s.cell, { width: `${100 / cols}%` }]}>
          <CarCard c={c} isNew={isNew(c, g.lastVisit)} now={now} onPress={() => open(c)} />
        </View>
      ))}
    </View>
  );
  return (
    <View style={[s.page, { backgroundColor: t.bg }]}>
      <FilterSidebar g={g} onPing={onPing} />
      <ScrollView style={{ flex: 1 }} contentContainerStyle={s.main} onLayout={(e) => setMainW(e.nativeEvent.layout.width)}>
        <View style={s.headRow}>
          <View style={{ flex: 1, minWidth: 240 }}>
            <Text style={[heading(600), s.h2, { color: t.text }]}>Give cover</Text>
            <Text style={[body(400), s.l14, { color: t.text65 }]}>Cars from other dealers. Your number is blind.</Text>
          </View>
          <View style={[s.seg, { borderColor: t.divider }]}>
            {TABS.map(([k, l], i) => {
              const on = g.tab === k;
              return (
                <Pressable key={k} onPress={() => g.setTab(k)} testID={`give-tab-${k}`}
                  style={[s.segBtn, i < 2 && { borderRightWidth: 1, borderRightColor: t.divider }, { backgroundColor: on ? t.accent : "transparent" }]}>
                  <Text style={[heading(600), { fontSize: 14, color: on ? t.onAccent : t.text }]}>{`${l} · ${g.counts[k]}`}</Text>
                </Pressable>
              );
            })}
          </View>
        </View>
        <View style={s.searchRow}>
          <View style={{ flex: 1, justifyContent: "center" }}>
            <View style={s.searchIcon}><NavIcon name="search" size={18} color={t.muted} /></View>
            <TextInput value={g.f.q} onChangeText={(q) => g.set({ q })} placeholder="Search make, model, derivative or reference"
              placeholderTextColor={t.muted} testID="give-search"
              style={[body(400), s.search, { backgroundColor: t.surface, borderColor: t.divider, color: t.text }]} />
          </View>
          <View style={[s.seg, { borderColor: t.divider }]}>
            {([["new", "Newest"], ["km", "Lowest mileage"]] as const).map(([k, l], i) => {
              const on = g.sort === k;
              return (
                <Pressable key={k} onPress={() => g.setSort(k)} testID={`sort-${k}`}
                  style={[s.sortBtn, i === 0 && { borderRightWidth: 1, borderRightColor: t.divider }, { backgroundColor: on ? t.text : "transparent" }]}>
                  <Text style={[body(500), { fontSize: 13, color: on ? t.bg : t.text }]}>{l}</Text>
                </Pressable>
              );
            })}
          </View>
        </View>
        {flash ? (
          <View style={[s.flash, { borderColor: t.accent, backgroundColor: t.mode === "dark" ? "rgba(201,214,163,0.1)" : "rgba(86,100,58,0.1)" }]}>
            <Text style={[body(400), { flex: 1, fontSize: 14, color: t.text }]}>{flash}</Text>
            <Pressable onPress={onFlashX}><Text style={[heading(600), { fontSize: 13, color: t.text, textDecorationLine: "underline", textDecorationColor: t.accent }]}>Dismiss</Text></Pressable>
          </View>
        ) : null}
        <Text style={[body(400), s.l13, { color: t.muted }]}>{g.countLine}</Text>
        <ListStatus g={g} />
        {g.fresh.length ? (
          <>
            <View style={s.freshHead}>
              <Text style={[heading(600), { fontSize: 20, color: t.text }]}>New since your last visit</Text>
              <Tag label={String(g.fresh.length)} />
              {g.lastVisit ? <Text style={[body(400), s.l13, { color: t.muted }]}>{`Last opened ${lastOpened(g.lastVisit)}`}</Text> : null}
            </View>
            {grid(g.fresh)}
          </>
        ) : null}
        {g.older.length ? (
          <>
            <Text style={[heading(600), { fontSize: 20, marginTop: 6, color: t.text }]}>{g.fresh.length ? "Earlier" : "All cars"}</Text>
            {grid(g.older)}
          </>
        ) : null}
        {!g.loading && !g.error && !g.res.length ? (
          <View style={[s.empty, { borderColor: t.divider }]}>
            <Text style={[heading(600), { fontSize: 20, color: t.text }]}>No cars match</Text>
            <Text style={[body(400), s.l14, { color: t.muted }]}>Try fewer filters or a different search.</Text>
            <Pressable onPress={g.clear} style={[s.clear, { borderColor: t.divider }]}><Text style={[heading(600), { fontSize: 14, color: t.text }]}>Clear filters</Text></Pressable>
          </View>
        ) : null}
      </ScrollView>
    </View>
  );
}

const s = StyleSheet.create({
  page: { flex: 1, flexDirection: "row" },
  main: { paddingTop: 22, paddingHorizontal: 28, paddingBottom: 40, gap: 16 },
  headRow: { flexDirection: "row", alignItems: "flex-end", gap: 16, flexWrap: "wrap" },
  h2: { fontSize: 32, lineHeight: 35.84, letterSpacing: -0.48 },
  l13: { fontSize: 13, lineHeight: 20.15 },
  l14: { fontSize: 14, lineHeight: 21.7 },
  seg: { flexDirection: "row", borderWidth: 1, borderRadius: 10, overflow: "hidden" },
  segBtn: { paddingVertical: 8, paddingHorizontal: 14 },
  sortBtn: { paddingVertical: 10, paddingHorizontal: 14 },
  searchRow: { flexDirection: "row", alignItems: "center", gap: 10 },
  searchIcon: { position: "absolute", left: 14, zIndex: 1 },
  search: { minHeight: 46, paddingLeft: 42, paddingRight: 10, fontSize: 15, borderWidth: 1, borderRadius: 10 },
  freshHead: { flexDirection: "row", alignItems: "baseline", gap: 10 },
  flash: { flexDirection: "row", alignItems: "center", gap: 10, paddingVertical: 10, paddingHorizontal: 14, borderRadius: 10, borderWidth: 1 },
  grid: { flexDirection: "row", flexWrap: "wrap", marginHorizontal: -7, rowGap: 14 },
  cell: { paddingHorizontal: 7 },
  empty: { paddingVertical: 48, paddingHorizontal: 20, alignItems: "center", gap: 10, borderWidth: 1, borderStyle: "dashed", borderRadius: 10 },
  clear: { borderWidth: 1, borderRadius: 10, paddingVertical: 6.8, paddingHorizontal: 12.24 },
});
