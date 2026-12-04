/** Give cover browse, phone (#6b): title with Help and avatar, tabs, search, quick chips, then the cars as rows. */
import React from "react";
import { Pressable, ScrollView, StyleSheet, Text, TextInput, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";

import { body, heading } from "../fonts";
import { NavIcon } from "../NavIcon";
import { HeaderActions } from "../TopBar";
import { useTokens } from "../tokens";
import { Tag } from "../ui";
import { CarRow } from "./CarCard";
import { Chip } from "./FilterSidebar";
import { ListStatus } from "./ListStatus";
import { BODY_TYPES, isNew, type GiveCar } from "./filters";
import { TABS, type GiveScreenProps } from "./shared";

export function GiveMobile({ g, open }: GiveScreenProps) {
  const t = useTokens();
  const rows = (cars: GiveCar[]) => cars.map((c) => <CarRow key={c.id} c={c} isNew={isNew(c, g.lastVisit)} onPress={() => open(c)} />);
  return (
    <SafeAreaView edges={["top"]} style={{ flex: 1, backgroundColor: t.bg }}>
      <View style={s.top}>
        <View style={s.titleRow}>
          <Text style={[heading(600), s.h2, { color: t.text }]}>Give cover</Text>
          <HeaderActions />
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
        <View style={{ justifyContent: "center" }}>
          <View style={s.searchIcon}><NavIcon name="search" size={18} color={t.muted} /></View>
          <TextInput value={g.f.q} onChangeText={(q) => g.set({ q })} placeholder="Search make or model" placeholderTextColor={t.muted}
            style={[body(400), s.search, { backgroundColor: t.surface, borderColor: t.divider, color: t.text }]} />
        </View>
        <View style={s.chips}>
          <Pressable onPress={() => g.setSort(g.sort === "km" ? "new" : "km")} style={[s.chip, { borderColor: t.text }]}>
            <Text style={[body(600), { fontSize: 13, color: t.text }]}>{g.sort === "km" ? "Sort: Lowest mileage" : "Sort: Newest"}</Text>
          </Pressable>
          <Chip big label="New only" on={g.f.newOnly} onPress={() => g.set({ newOnly: !g.f.newOnly })} />
          {BODY_TYPES.map((b) => <Chip big key={b} label={b} on={g.f.body === b} onPress={() => g.set({ body: g.f.body === b ? null : b })} />)}
        </View>
      </View>
      <ScrollView contentContainerStyle={s.list}>
        <ListStatus g={g} />
        {g.fresh.length ? (
          <>
            <View style={s.freshHead}>
              <Text style={[heading(600), { fontSize: 18, color: t.text }]}>New since your last visit</Text>
              <Tag label={String(g.fresh.length)} />
            </View>
            {rows(g.fresh)}
          </>
        ) : null}
        {g.older.length ? <Text style={[heading(600), { fontSize: 18, color: t.text }]}>{g.fresh.length ? "Earlier" : "All cars"}</Text> : null}
        {rows(g.older)}
        {!g.loading && !g.error && !g.res.length ? (
          <View style={[s.empty, { borderColor: t.divider }]}>
            <Text style={[body(400), { fontSize: 14, color: t.text }]}>No cars match.</Text>
            <Pressable onPress={g.clear}><Text style={[heading(600), { fontSize: 14, color: t.text, textDecorationLine: "underline", textDecorationColor: t.accent }]}>Clear</Text></Pressable>
          </View>
        ) : null}
      </ScrollView>
    </SafeAreaView>
  );
}

const s = StyleSheet.create({
  top: { paddingTop: 4, paddingHorizontal: 16, paddingBottom: 10, gap: 10 },
  titleRow: { flexDirection: "row", alignItems: "center", justifyContent: "space-between" },
  h2: { fontSize: 30, lineHeight: 33.6, letterSpacing: -0.45 },
  seg: { flexDirection: "row", borderWidth: 1, borderRadius: 10, overflow: "hidden" },
  segBtn: { flex: 1, alignItems: "center", paddingVertical: 9, paddingHorizontal: 4 },
  searchIcon: { position: "absolute", left: 13, zIndex: 1 },
  search: { minHeight: 46, paddingLeft: 40, paddingRight: 10, fontSize: 14, borderWidth: 1, borderRadius: 10 },
  chips: { flexDirection: "row", flexWrap: "wrap", gap: 6 },
  chip: { paddingVertical: 8, paddingHorizontal: 12, borderRadius: 999, borderWidth: 1 },
  list: { paddingTop: 4, paddingHorizontal: 16, paddingBottom: 16, gap: 12 },
  freshHead: { flexDirection: "row", alignItems: "baseline", gap: 8 },
  empty: { padding: 28, alignItems: "center", gap: 6, borderWidth: 1, borderStyle: "dashed", borderRadius: 10 },
});
