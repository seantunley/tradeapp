/**
 * Page frames (Car Feed, #476). Phone: the logo bar, then content in the 18px gutter, scrolling as one page.
 * Desktop: content in the 40px gutter under the top bar. A `fit` page fills the window and never scrolls itself:
 * its lists scroll inside their own bordered block (Panel `scroll`, DTable). Under 640 high it scrolls as a page
 * again, as the prototype does.
 */
import React from "react";
import { ScrollView, StyleSheet, Text, useWindowDimensions, View, type StyleProp, type ViewStyle } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";

import { useScopedScroll } from "./useScopedScroll";
import { heading, TYPE } from "./fonts";
import { HeaderActions, Logo } from "./TopBar";
import { C, LAYOUT, railWidth, useDesk } from "./tokens";

type PageProps = {
  children: React.ReactNode;
  /** Desktop: fill the window, no page scroll (Home, Give cover, Submissions, History, My car, Get cover, VIN reports). */
  fit?: boolean;
  /** Phone: the logo bar with Help and the profile button on top (`.mhead`). Off for pages with their own header. */
  head?: boolean;
  style?: StyleProp<ViewStyle>;
  testID?: string;
  scrollScope?: string;
  scrollReady?: boolean;
};

export function Page({ children, fit, head = true, style, testID, scrollScope, scrollReady = false }: PageProps) {
  const desk = useDesk();
  const { height } = useWindowDimensions();
  const scroll = useScopedScroll(scrollScope, testID ? `page:${testID}` : undefined, scrollReady && !(desk && fit && height >= 640));
  if (desk && fit && height >= 640) return <View testID={testID} style={[s.desk, s.fit, style]}>{children}</View>;
  if (desk) return <ScrollView {...scroll} testID={testID} style={s.fill} contentContainerStyle={[s.desk, { paddingBottom: 48 }, style]}>{children}</ScrollView>;
  return (
    <SafeAreaView edges={["top"]} style={s.phoneFrame}>
      <ScrollView {...scroll} testID={testID} style={s.fill} contentContainerStyle={{ paddingBottom: 28 }}>
        {head ? <PhoneHead /> : null}
        <View style={[s.phone, style]}>{children}</View>
      </ScrollView>
    </SafeAreaView>
  );
}

/**
 * Desktop columns inside a `fit` Page: they take the height left under the page head, and each column handles its
 * own overflow. Main holds blocks stacked 16 apart (give the list block `scroll`, or use a DTable, so it takes the
 * rest); Rail is a column of blocks that scrolls inside itself, 380/300/260 wide by window (railWidth).
 */
export function Columns({ children, style }: { children: React.ReactNode; style?: StyleProp<ViewStyle> }) {
  return <View style={[s.columns, style]}>{children}</View>;
}

export function Main({ children, style }: { children: React.ReactNode; style?: StyleProp<ViewStyle> }) {
  return <View style={[s.main, style]}>{children}</View>;
}

export function Rail({ children, width }: { children: React.ReactNode; width?: number }) {
  const w = useWindowDimensions().width;
  return <ScrollView style={[s.rail, { width: width ?? railWidth(w) }]} contentContainerStyle={{ gap: 16 }}>{children}</ScrollView>;
}

/** `.mhead`: the phone's logo bar, with Help and the profile button. */
export function PhoneHead() {
  return (
    <View style={s.mhead}>
      <Logo height={22} />
      <HeaderActions />
    </View>
  );
}

/**
 * A page title (`.h1`, Antonio 40) with a sand line under it, and actions on the right, aligned to the title's
 * foot on desktop (`.dh-head`, `.gd-head`).
 */
export function PageHead({ title, sub, right, style }: { title: string; sub?: React.ReactNode; right?: React.ReactNode; style?: StyleProp<ViewStyle> }) {
  const desk = useDesk();
  return (
    <View style={[desk ? s.headDesk : s.headPhone, style]}>
      <View style={{ flexShrink: 1, minWidth: 0 }}>
        <Text accessibilityRole="header" style={[heading(700), { fontSize: 40, lineHeight: 39, color: C.white }]}>{title}</Text>
        {sub == null ? null : typeof sub === "string"
          ? <Text style={[TYPE.textMd, { color: C.sand, marginTop: 6 }]}>{sub}</Text>
          : <View style={{ marginTop: 6 }}>{sub}</View>}
      </View>
      {right ? <View style={s.headRight}>{right}</View> : null}
    </View>
  );
}

const s = StyleSheet.create({
  fill: { flex: 1 },
  desk: { paddingHorizontal: LAYOUT.gutterDesk, paddingTop: LAYOUT.pageTop, gap: 16 },
  fit: { flex: 1, minHeight: 0, overflow: "hidden", paddingBottom: LAYOUT.pageBottom },
  phoneFrame: { flex: 1, backgroundColor: C.void },
  phone: { paddingHorizontal: LAYOUT.gutter, paddingTop: 8, gap: 16 },
  mhead: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 10, paddingVertical: 14, paddingHorizontal: LAYOUT.gutter },
  headDesk: { flexDirection: "row", justifyContent: "space-between", alignItems: "flex-end", gap: 24 },
  headPhone: { gap: 14 },
  headRight: { flexDirection: "row", alignItems: "center", gap: 10 },
  columns: { flex: 1, minHeight: 0, flexDirection: "row", gap: 20 },
  main: { flex: 1, minWidth: 0, minHeight: 0, gap: 16 },
  rail: { flexGrow: 0, flexShrink: 0, minHeight: 0 },
});
