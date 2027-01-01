/** The controls above the phone's Give cover list (#1673): body types, then the search, Filters and Sort that stay in view. */
import React, { useRef, useState } from "react";
import { Platform, Pressable, StyleSheet, Text, TextInput, View } from "react-native";
import { LinearGradient } from "expo-linear-gradient";
import Svg, { Circle, Path } from "react-native-svg";
import { body } from "../fonts";
import { NavIcon } from "../NavIcon";
import { phone as p } from "../Phone";
import { Sheet } from "../Sheet";
import { C, CONTROL, HOME } from "../tokens";
import type { Filters, GiveSort } from "./filters";
import type { Give } from "./useGiveCover";

const SHAPES = {
  Bakkie: "M9.5 17H4v-6.5h17V5c0-.9.6-1.5 1.5-1.5h6.8L36 10l6.3 1.1c1.2.2 1.7.9 1.7 2V17h-5M16.5 17h15.5M21 10.5h15",
  SUV: "M9.5 17H5V6.2C5 4.7 5.9 3.5 7.5 3.5H28l7.2 6.5 6.8 1.1c1.3.2 2 .9 2 2.1V17h-5M16.5 17h15.5M5 10h30M15.5 3.5V10M25 3.5V10",
  Hatchback: "M9.5 17H6.5v-5.5L10 5.4c.4-.6.9-.9 1.6-.9H26l8.5 5.7 6.2 1.1c1.2.2 1.8.9 1.8 2V17h-3.5M16.5 17h15.5M8 10.2h26.5M20.5 4.5v5.7",
  Sedan: "M9.5 17H4v-4.3c0-1 .6-1.7 1.6-1.9L12 10l6-5h11l7.5 5.2 5.8 1.1c1.2.2 1.7.9 1.7 2V17h-5M16.5 17h15.5M12 10h24.5M23.5 5v5",
};

type Apply = (filters: Filters) => void;

export function BodyTypes({ g, apply }: { g: Give; apply: Apply }) {
  return (
    <View accessibilityLabel="Body type" style={s.types}>
      {Object.entries(SHAPES).map(([name, shape]) => {
        const on = g.f.body === name;
        const color = on ? CONTROL.selectedText : C.green;
        return (
          <Pressable key={name} accessibilityRole="button" accessibilityState={{ selected: on }} testID={`body-${name}`}
            onPress={() => apply({ ...g.f, body: on ? null : name })} style={({ pressed }) => [p.grow, pressed && { opacity: 0.75 }]}>
            <LinearGradient colors={on ? [C.green, C.green] : HOME.surfaces.normal} start={{ x: 0, y: 0 }} end={{ x: 1, y: 1 }}
              style={[s.type, on && { borderColor: C.green }]}>
              <Svg width={50} height={24} viewBox="0 0 48 22" fill="none" stroke={color} strokeWidth={1.6} strokeLinecap="round" strokeLinejoin="round" aria-hidden>
                <Path d={shape} /><Circle cx={13} cy={17} r={3.4} /><Circle cx={35.5} cy={17} r={3.4} />
              </Svg>
              <Text numberOfLines={1} style={[body(on ? 600 : 400), s.typeName, { color: on ? CONTROL.selectedText : HOME.muted }]}>{name}</Text>
            </LinearGradient>
          </Pressable>
        );
      })}
    </View>
  );
}

const ORDERS: [string, GiveSort][] = [
  ["Closing soonest", { key: "left", dir: 1 }],
  ["Newest first", { key: "created", dir: -1 }],
  ["Highest trade value", { key: "trade", dir: -1 }],
  ["Lowest mileage", { key: "km", dir: 1 }],
];
const same = (a: GiveSort, b: GiveSort) => a.key === b.key && a.dir === b.dir;

/** The list's own order: the dealer's picks first, where it has them. */
const ownOrder = (g: Give) => g.personalised ? "For you" : "Newest first";
const orderName = (g: Give) => g.manual ? ORDERS.find(([, order]) => same(order, g.sort))?.[0] ?? "Your order" : ownOrder(g);

/** Without the search: its own box shows it. */
const filterCount = (g: Give) => g.on - Number(!!g.f.q.trim());

export function ListTools({ g, filters, sort }: { g: Give; filters: () => void; sort: () => void }) {
  const box = useRef<TextInput>(null);
  const n = filterCount(g);
  const typed = !!g.f.q;
  const [focused, setFocused] = useState(false);
  return (
    <View style={s.tools}>
      <View style={[s.search, focused && { borderColor: C.sky }]}>
        <TextInput ref={box} value={g.f.q} onChangeText={q => g.set({ q })} placeholder="Make, model or reference"
          placeholderTextColor={HOME.hint} accessibilityLabel="Search vehicles" autoCorrect={false} autoCapitalize="none" returnKeyType="search"
          selectionColor={C.green} testID="give-search" style={s.input}
          onFocus={() => setFocused(true)} onBlur={() => setFocused(false)} />
        {g.hasData && !g.loading ? <Text accessibilityLiveRegion="polite" style={[p.meta, { paddingRight: 10 }]} testID="give-count">
          {`${g.total} car${g.total === 1 ? "" : "s"}`}
        </Text> : null}
        <Pressable accessibilityRole="button" accessibilityLabel={typed ? "Clear search" : "Search"} testID="give-search-button"
          onPress={() => { if (typed) g.set({ q: "" }); box.current?.focus(); }} style={s.find}>
          <NavIcon name={typed ? "x" : "search"} size={20} color={CONTROL.selectedText} />
        </Pressable>
      </View>
      <View style={[p.row, { justifyContent: "space-between" }]}>
        <Pressable accessibilityRole="button" onPress={filters} style={s.tool} testID="open-filters">
          <NavIcon name="filter" size={18} color={C.green} />
          <Text style={s.toolName}>{n ? `Filters · ${n}` : "Filters"}</Text>
        </Pressable>
        {g.remote ? <Pressable accessibilityRole="button" onPress={sort} style={s.tool} testID="open-sort">
          <Text style={s.toolName}><Text style={{ ...body(400), color: HOME.hint }}>Sort  </Text>{orderName(g)}</Text>
          <NavIcon name="sort" size={18} color={C.green} />
        </Pressable> : null}
      </View>
    </View>
  );
}

export function SortSheet({ g, close }: { g: Give; close: () => void }) {
  const now = orderName(g);
  const own = ownOrder(g);
  const names = ORDERS.map(([name]) => name);
  return (
    <Sheet open onClose={close} title="Sort" testID="give-sort">
      <View accessibilityRole="radiogroup" accessibilityLabel="Sort">
        {(g.personalised ? [own, ...names] : names).map(name => {
          const on = name === now;
          return (
            <Pressable key={name} accessibilityRole="radio" accessibilityState={{ checked: on }} style={[p.row, p.edge, { minHeight: 50 }]}
              onPress={() => {
                if (name === own) g.restoreOrder();
                else if (!on) g.sortTo(ORDERS.find(order => order[0] === name)![1]);
                close();
              }}>
              <Text style={[p.label, p.grow, !on && body(400), { color: on ? C.green : C.white }]}>{name}</Text>
              {on ? <NavIcon name="check" size={20} color={C.green} /> : null}
            </Pressable>
          );
        })}
      </View>
    </Sheet>
  );
}

const s = StyleSheet.create({
  types: { flexDirection: "row", gap: 8, paddingTop: 10 },
  type: { height: 58, borderRadius: 12, borderWidth: 1, borderColor: HOME.edge, alignItems: "center", justifyContent: "center", gap: 2 },
  typeName: { fontSize: 12.5, lineHeight: 18 },
  tools: { backgroundColor: HOME.canvas, paddingTop: 10 },
  search: { height: 48, flexDirection: "row", alignItems: "center", borderWidth: 1, borderColor: CONTROL.edge, borderRadius: 12, backgroundColor: C.ink, overflow: "hidden" },
  // Under 16 an iPhone zooms the page when the box is tapped.
  input: { ...body(400), flex: 1, minWidth: 0, height: "100%", fontSize: 16, color: C.white, paddingLeft: 14, paddingRight: 4,
    ...(Platform.OS === "web" ? { outlineStyle: "none" } as object : null) }, // the box's own edge shows the focus
  find: { width: 50, height: "100%", alignItems: "center", justifyContent: "center", backgroundColor: C.green },
  tool: { minHeight: 44, flexDirection: "row", alignItems: "center", gap: 8 },
  toolName: { ...body(600), fontSize: 14.5, lineHeight: 20, color: C.white },
});
