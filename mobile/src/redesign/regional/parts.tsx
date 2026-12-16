/** What the regional screens share: the page, a panel in the look of Home, and their text and row styles. */
import React from "react";
import { StyleSheet, Text, View, type StyleProp, type ViewStyle } from "react-native";
import { LinearGradient } from "expo-linear-gradient";

import { body } from "../fonts";
import { Page } from "../Page";
import { C, HOME, useDesk } from "../tokens";
import { Logo } from "../TopBar";

export const count = (n: number, one: string, many = one + "s") => `${n.toLocaleString("en-ZA")} ${n === 1 ? one : many}`;

/** The phone page: a dealer keeps the dealer header; a regional manager has the logo only (no dealer pages to open). */
export function RegionalPage({ dealer, fit, children, testID }: { dealer?: boolean; fit?: boolean; children: React.ReactNode; testID: string }) {
  const desk = useDesk();
  return (
    <Page fit={fit} head={!!dealer} testID={testID} style={[s.page, desk ? s.pageDesk : s.pagePhone]}>
      {desk || dealer ? null : <Logo height={22} />}
      {children}
    </Page>
  );
}

/** A panel of Home: gunmetal, lit from the top edge. */
export function Panel({ title, sub, children, style }: { title: string; sub?: string; children: React.ReactNode; style?: StyleProp<ViewStyle> }) {
  return (
    <View style={[s.panel, style]}>
      <LinearGradient pointerEvents="none" colors={HOME.surfaces.normal} style={StyleSheet.absoluteFill} start={{ x: 0, y: 0 }} end={{ x: 0.55, y: 1 }} />
      <View style={s.head}>
        <Text accessibilityRole="header" style={s.title}>{title}</Text>
        {sub ? <Text style={s.note}>{sub}</Text> : null}
      </View>
      {children}
    </View>
  );
}

export const s = StyleSheet.create({
  page: { backgroundColor: HOME.canvas },
  pageDesk: { paddingHorizontal: 14, paddingTop: 12, paddingBottom: 20, gap: 10 },
  pagePhone: { paddingHorizontal: 12, gap: 12 },
  fill: { flex: 1, minWidth: 0 },
  fillGap: { gap: 12, paddingTop: 12, paddingBottom: 6 },
  row: { flexDirection: "row", alignItems: "center", gap: 10 },
  wrap: { flexDirection: "row", flexWrap: "wrap", gap: 10 },
  columns: { flexDirection: "row", gap: 10 },
  stack: { flexDirection: "column" },
  column: { flex: 1 },
  centre: { alignItems: "center", justifyContent: "center" },
  panel: { minWidth: 0, backgroundColor: HOME.panel, borderColor: HOME.edge, borderWidth: 1, borderTopColor: HOME.light, borderBottomColor: HOME.base,
    paddingHorizontal: 16, paddingTop: 12, paddingBottom: 8, borderRadius: 13, overflow: "hidden", boxShadow: HOME.panelShadow },
  head: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", justifyContent: "space-between", columnGap: 10, rowGap: 2, paddingBottom: 9, borderBottomWidth: 1, borderColor: HOME.divider },
  tile: { flexGrow: 1, gap: 3, paddingHorizontal: 12, paddingTop: 11, paddingBottom: 9 },
  title: { ...body(700), fontSize: 17, lineHeight: 23, color: C.white, letterSpacing: -0.5, flexShrink: 1 },
  strong: { ...body(700), fontSize: 15, lineHeight: 21, color: C.white, letterSpacing: -0.3 },
  label: { ...body(500), fontSize: 14, lineHeight: 20, color: C.paper, letterSpacing: -0.2 },
  note: { ...body(400), fontSize: 12.5, lineHeight: 18, color: HOME.muted },
  figure: { ...body(700), fontSize: 28, lineHeight: 34, color: C.white, letterSpacing: -0.8, fontVariant: ["tabular-nums"] },
  number: { ...body(700), fontSize: 16, lineHeight: 22, color: C.white, letterSpacing: -0.4, fontVariant: ["tabular-nums"] },
  line: { flexDirection: "row", alignItems: "center", gap: 9, paddingVertical: 7 },
  rule: { borderTopWidth: 1, borderColor: HOME.divider },
  swatch: { width: 10, height: 10, borderRadius: 3 },
  track: { flex: 1, height: 6, borderRadius: 3, backgroundColor: HOME.track, overflow: "hidden" },
  bar: { height: 6, borderRadius: 3 },
});
