/** Give cover filters (#6a): saved searches, New arrivals only, then folding sections; folds to a 64px rail. */
import React, { useState } from "react";
import { Pressable, ScrollView, StyleSheet, Text, View } from "react-native";

import { body, heading } from "../fonts";
import { NavIcon } from "../NavIcon";
import { useTokens } from "../tokens";
import { Btn } from "../ui";
import { BAND_LABELS, BODY_TYPES, CONDITIONS, FUELS, TRANSMISSIONS } from "./filters";
import { SavedSearches, type Ping } from "./SavedSearches";
import type { Give } from "./useGiveCover";

type Section = "make" | "body" | "trans" | "fuel" | "year" | "mil" | "prov" | "cond";
const LABELS: Record<Section, string> = {
  make: "Make", body: "Body type", trans: "Transmission", fuel: "Fuel", year: "Year", mil: "Mileage for its age",
  prov: "Province", cond: "Condition",
};

export function Chip({ label, on, onPress, dot, big }: { label: string; on: boolean; onPress: () => void; dot?: string; big?: boolean }) {
  const t = useTokens();
  return (
    <Pressable onPress={onPress} testID={`chip-${label}`}
      style={[s.chip, big && { paddingVertical: 8, paddingHorizontal: 12 }, { borderColor: on ? t.text : t.divider, backgroundColor: on ? t.text : "transparent" }]}>
      {dot ? <View style={[s.dot, { backgroundColor: dot }]} /> : null}
      <Text style={[body(500), { fontSize: 13, color: on ? t.bg : t.text }]}>{label}</Text>
    </Pressable>
  );
}

/** A plain list choice, standing in for the prototype's <select>. */
function Choice({ value, placeholder, options, onChange }: {
  value: string | null; placeholder: string; options: string[]; onChange: (v: string | null) => void;
}) {
  const t = useTokens();
  const [open, setOpen] = useState(false);
  return (
    <View style={{ flex: 1 }}>
      <Pressable onPress={() => setOpen(!open)} style={[s.select, { backgroundColor: t.surface, borderColor: t.divider }]}>
        <Text style={[body(400), { flex: 1, fontSize: 14, color: value ? t.text : t.muted }]}>{value ?? placeholder}</Text>
        <NavIcon name="down" size={14} color={t.muted} />
      </Pressable>
      {open ? (
        <View style={[s.menu, { borderColor: t.divider, backgroundColor: t.bg }]}>
          {[null, ...options].map((o) => (
            <Pressable key={o ?? "any"} onPress={() => { onChange(o); setOpen(false); }} style={s.menuItem}>
              <Text style={[body(400), { fontSize: 14, color: t.text }]}>{o ?? placeholder}</Text>
            </Pressable>
          ))}
        </View>
      ) : null}
    </View>
  );
}

export function FilterSidebar({ g, onPing }: { g: Give; onPing?: (p: Ping) => void }) {
  const t = useTokens();
  const [open, setOpen] = useState<Record<Section, boolean>>({
    make: true, body: true, trans: true, fuel: true, year: false, mil: true, prov: false, cond: false,
  });
  const f = g.f;
  if (g.sideShut) {
    return (
      <View style={[s.rail, { borderRightColor: t.divider }]}>
        <Pressable onPress={() => g.setSideShut(false)} accessibilityLabel="Show filters" style={[s.railBtn, { borderColor: t.divider }]}>
          <NavIcon name="filter" size={18} color={t.text} />
        </Pressable>
        {g.on ? <View style={[s.count, { minWidth: 20, height: 20, backgroundColor: t.accent }]}><Text style={[body(700), { fontSize: 11, color: t.onAccent }]}>{g.on}</Text></View> : null}
        <Text style={[body(600), s.railText, { color: t.muted }]}>Filters</Text>
      </View>
    );
  }
  const counts: Record<Section, number> = {
    make: f.make.length, body: f.body ? 1 : 0, trans: f.trans ? 1 : 0, fuel: f.fuel ? 1 : 0,
    year: (f.y0 != null ? 1 : 0) + (f.y1 != null ? 1 : 0), mil: f.mil.length, prov: f.prov ? 1 : 0, cond: f.cond ? 1 : 0,
  };
  const section = (k: Section, content: React.ReactNode) => (
    <View key={k} style={{ borderBottomWidth: 1, borderBottomColor: t.divider }}>
      <Pressable onPress={() => setOpen({ ...open, [k]: !open[k] })} style={s.sectionHead} testID={`section-${k}`}>
        <Text style={[body(600), s.sectionLabel, { color: t.muted }]}>{LABELS[k]}</Text>
        {counts[k] ? <View style={[s.count, { backgroundColor: t.accent }]}><Text style={[body(700), { fontSize: 11, lineHeight: 18, color: t.onAccent }]}>{counts[k]}</Text></View> : null}
        <View style={{ transform: [{ rotate: open[k] ? "180deg" : "0deg" }] }}><NavIcon name="down" size={14} color={t.muted} /></View>
      </Pressable>
      {open[k] ? <View style={s.sectionBody}>{content}</View> : null}
    </View>
  );
  const chips = (list: string[], cur: string | null, set: (v: string | null) => void) => (
    <View style={s.chips}>{list.map((x) => <Chip key={x} label={x} on={cur === x} onPress={() => set(cur === x ? null : x)} />)}</View>
  );
  return (
    <ScrollView style={[s.side, { borderRightColor: t.divider }]} contentContainerStyle={{ padding: 20 }}>
      <View style={s.head}>
        <Text style={[heading(600), { flex: 1, fontSize: 20, color: t.text }]}>Filters</Text>
        {g.on ? <Btn kind="ghost" size={13} label={`Clear all · ${g.on}`} onPress={g.clear} style={{ paddingVertical: 2, paddingHorizontal: 4 }} /> : null}
        <Pressable onPress={() => g.setSideShut(true)} accessibilityLabel="Hide filters" style={[s.iconBtn, { borderColor: t.divider }]}>
          <NavIcon name="back" size={16} color={t.text} />
        </Pressable>
      </View>
      <SavedSearches g={g} onPing={onPing ?? (() => {})} />
      <Pressable onPress={() => g.set({ newOnly: !f.newOnly })} style={[s.toggle, { borderColor: t.divider }]} testID="new-only">
        <Text style={[body(500), { flex: 1, fontSize: 14, color: t.text }]}>New arrivals only</Text>
        <View style={[s.track, { borderColor: t.divider, backgroundColor: f.newOnly ? t.accent : "transparent" }]}>
          <View style={[s.knob, { left: f.newOnly ? 18 : 2, backgroundColor: f.newOnly ? t.onAccent : t.text }]} />
        </View>
      </Pressable>
      {section("make", g.makes.map(({ make, n }) => {
        const on = f.make.includes(make);
        return (
          <Pressable key={make} onPress={() => g.toggleIn("make", make)} style={[s.make, { opacity: n || on ? 1 : 0.45 }]} testID={`make-${make}`}>
            <View style={[s.box, { borderColor: on ? t.accent : t.mode === "dark" ? "rgba(244,244,242,0.4)" : "rgba(12,12,12,0.4)", backgroundColor: on ? t.accent : "transparent" }]} />
            <Text style={[body(400), { flex: 1, fontSize: 14, color: t.text }]}>{make}</Text>
            <Text style={[body(400), { fontSize: 12, color: t.muted }]}>{n}</Text>
          </Pressable>
        );
      }))}
      {section("body", chips(BODY_TYPES, f.body, (v) => g.set({ body: v })))}
      {section("trans", chips(TRANSMISSIONS, f.trans, (v) => g.set({ trans: v })))}
      {section("fuel", chips(FUELS, f.fuel, (v) => g.set({ fuel: v })))}
      {section("year", (
        <View style={{ flexDirection: "row", gap: 6 }}>
          <Choice value={f.y0 != null ? String(f.y0) : null} placeholder="From" options={g.years.map(String)} onChange={(v) => g.set({ y0: v ? Number(v) : null })} />
          <Choice value={f.y1 != null ? String(f.y1) : null} placeholder="To" options={g.years.map(String)} onChange={(v) => g.set({ y1: v ? Number(v) : null })} />
        </View>
      ))}
      {section("mil", (
        <View style={s.chips}>
          {BAND_LABELS.map((l, i) => <Chip key={l} label={l} dot={t.mileage[i]} on={f.mil.includes(i)} onPress={() => g.toggleIn("mil", i)} />)}
        </View>
      ))}
      {section("prov", <Choice value={f.prov} placeholder="All provinces" options={g.provinces} onChange={(v) => g.set({ prov: v })} />)}
      {section("cond", chips(CONDITIONS, f.cond, (v) => g.set({ cond: v })))}
    </ScrollView>
  );
}

const s = StyleSheet.create({
  side: { width: 250, flexGrow: 0, borderRightWidth: 1 },
  rail: { width: 64, borderRightWidth: 1, paddingVertical: 16, paddingHorizontal: 10, alignItems: "center", gap: 10 },
  railBtn: { width: 40, height: 40, borderRadius: 20, borderWidth: 1, alignItems: "center", justifyContent: "center" },
  railText: { fontSize: 11, letterSpacing: 1.54, textTransform: "uppercase", transform: [{ rotate: "-90deg" }], marginTop: 24 },
  head: { flexDirection: "row", alignItems: "center", gap: 8, marginBottom: 12 },
  iconBtn: { width: 32, height: 32, borderRadius: 16, borderWidth: 1, alignItems: "center", justifyContent: "center" },
  toggle: { flexDirection: "row", alignItems: "center", gap: 10, paddingVertical: 10, paddingHorizontal: 12, marginBottom: 6, borderRadius: 10, borderWidth: 1 },
  track: { width: 36, height: 20, borderRadius: 999, borderWidth: 1 },
  knob: { position: "absolute", top: 2, width: 14, height: 14, borderRadius: 7 },
  sectionHead: { flexDirection: "row", alignItems: "center", gap: 8, paddingVertical: 12 },
  sectionLabel: { flex: 1, fontSize: 11, letterSpacing: 1.32, textTransform: "uppercase" },
  count: { minWidth: 18, height: 18, paddingHorizontal: 5, borderRadius: 999, alignItems: "center", justifyContent: "center" },
  sectionBody: { gap: 6, paddingBottom: 14 },
  make: { flexDirection: "row", alignItems: "center", gap: 10, paddingVertical: 5 },
  box: { width: 16, height: 16, borderRadius: 4, borderWidth: 1.5 },
  chips: { flexDirection: "row", flexWrap: "wrap", gap: 6 },
  chip: { flexDirection: "row", alignItems: "center", gap: 6, paddingVertical: 6, paddingHorizontal: 11, borderRadius: 999, borderWidth: 1 },
  dot: { width: 8, height: 8, borderRadius: 4 },
  select: { flexDirection: "row", alignItems: "center", minHeight: 36, paddingVertical: 6, paddingHorizontal: 10, borderWidth: 1, borderRadius: 8 },
  menu: { borderWidth: 1, borderRadius: 8, marginTop: 4 },
  menuItem: { paddingVertical: 6, paddingHorizontal: 10 },
});
