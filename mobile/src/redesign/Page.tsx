/**
 * Page frames (Car Feed, #476). Phone: the logo bar, then content in the 18px gutter, scrolling as one page.
 * Desktop: content in the 40px gutter under the top bar. A `fit` page fills the window and never scrolls itself:
 * its lists scroll inside their own bordered block. PageControls can scroll independently on short windows.
 */
import React from "react";
import { FlatList, StyleSheet, Text, useWindowDimensions, View, type StyleProp, type ViewStyle } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";

import { heading, TYPE } from "./fonts";
import { Wordmark, WORDMARK_FULL_ASPECT } from "@/src/components/brand/Wordmark";
import { HeaderActions } from "./TopBar";
import { Scroller, ScrollRegion } from "./ScrollRegion";
import { C, LAYOUT, railWidth, useDesk } from "./tokens";

type PageProps = {
  onEnd?: () => void;
  children: React.ReactNode;
  /** Desktop: fill the window, no page scroll (Home, Give cover, Submissions, History, My car, Get cover, VIN reports). */
  fit?: boolean;
  /** Phone: the logo bar with Help and the profile button on top (`.mhead`). Off for pages with their own header. */
  head?: boolean;
  style?: StyleProp<ViewStyle>;
  testID?: string;
};

export function Page({ children, fit, head = true, style, testID, onEnd }: PageProps) {
  const desk = useDesk();
  const { height } = useWindowDimensions();
  if (desk && fit) return <View testID={testID} style={[s.desk, s.fit, height < 640 && s.fitShort, style]}>{children}</View>;
  if (desk) return <ScrollRegion testID={testID} style={s.fill} contentContainerStyle={[s.desk, { paddingBottom: 48 }, style]}>{children}</ScrollRegion>;
  return (
    <SafeAreaView edges={["top"]} style={s.phoneFrame}>
      <Scroller testID={testID} onEnd={onEnd} style={s.fill} contentContainerStyle={{ paddingBottom: 28 }}>
        {head ? <PhoneHead /> : null}
        <View style={[s.phone, style]}>{children}</View>
      </Scroller>
    </SafeAreaView>
  );
}

/** One scroll owner for the phone header, filters, vehicle cards and pager.
 * Keep variable-height cards and their images near the viewport. A full data
 * page still drives the totals, actions, filters and export. */
export function PhoneListPage<T>({ testID, data, rowKey, renderRow, header, empty, footer, gap = 14, onEnd }: {
  onEnd?: () => void;
  testID: string; data: T[]; rowKey: (item: T) => string; renderRow: (item: T) => React.ReactNode;
  header: React.ReactNode; empty: React.ReactNode; footer?: React.ReactNode; gap?: number;
}) {
  return <SafeAreaView edges={["top"]} style={s.phoneFrame}>
    <FlatList testID={testID} style={s.fill} contentContainerStyle={{ paddingBottom: 28 }}
      data={data} keyExtractor={rowKey} initialNumToRender={6} maxToRenderPerBatch={5} windowSize={5}
      onEndReached={onEnd} onEndReachedThreshold={1}
      ListHeaderComponent={<><PhoneHead /><View style={{ paddingHorizontal: 16, paddingTop: 14, paddingBottom: gap, gap }}>{header}</View></>}
      renderItem={({ item, index }) => <View style={{ paddingHorizontal: 16, paddingTop: index ? 10 : 0 }}>{renderRow(item)}</View>}
      ListEmptyComponent={<View style={{ paddingHorizontal: 16 }}>{empty}</View>}
      ListFooterComponent={footer ? <View style={{ paddingHorizontal: 16, paddingTop: gap }}>{footer}</View> : null} />
  </SafeAreaView>;
}

/** Keep the controls reachable while reserving the rest of a short desktop window for its table or feed. */
export function PageControls({ children, gap = 12, fraction = 0.5, testID }: {
  children: React.ReactNode; gap?: number; fraction?: number; testID?: string;
}) {
  const { height } = useWindowDimensions();
  return (
    <ScrollRegion testID={testID} style={[s.controls, { maxHeight: Math.floor(height * fraction) }]}
      contentContainerStyle={{ gap, paddingHorizontal: 6 }} keyboardShouldPersistTaps="handled">
      {children}
    </ScrollRegion>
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
  return <ScrollRegion style={[s.rail, { width: width ?? railWidth(w) }]} contentContainerStyle={{ gap: 16 }}>{children}</ScrollRegion>;
}

/** `.mhead`: the phone's logo bar, with Help and the profile button. */
export function PhoneHead() {
  const { width, fontScale } = useWindowDimensions();
  // Reserve all three tap targets, their two gaps and the gap beside the wordmark.
  const compact = width < 460 || fontScale > 1;
  const room = width - 2 * LAYOUT.gutter - 10 - (3 * 44 + 2 * 8);
  const height = Math.max(1, Math.min(48, Math.floor(room / WORDMARK_FULL_ASPECT)));
  return (
    <View style={s.mhead}>
      <Wordmark height={height} tone="onDark" tagline />
      <HeaderActions compact={compact} />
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
        <Text accessibilityRole="header" style={[heading(700), desk ? DESK_TITLE : s.phoneTitle]}>{title}</Text>
        {sub == null ? null : typeof sub === "string"
          ? <Text style={[desk ? TYPE.textSm : TYPE.textMd, { color: C.sand, marginTop: 6 }]}>{sub}</Text>
          : <View style={{ marginTop: 6 }}>{sub}</View>}
      </View>
      {right ? <View style={s.headRight}>{right}</View> : null}
    </View>
  );
}

/** The size of a page title on desktop, for the pages that draw their own head. */
export const DESK_TITLE = { ...heading(700), fontSize: 36, lineHeight: 40, color: C.white } as const;

const s = StyleSheet.create({
  fill: { flex: 1, minHeight: 0 },
  desk: { paddingHorizontal: LAYOUT.gutterDesk, paddingTop: LAYOUT.pageTop, gap: 16 },
  fit: { flex: 1, minHeight: 0, overflow: "hidden", paddingBottom: LAYOUT.pageBottom },
  fitShort: { paddingTop: 12, paddingBottom: 12, gap: 10 },
  // 6 wider on each side than its content, so it does not clip the focus ring of a link at its edge (FOCUS_ROOM).
  // Never squeezed by a long table below it: the table scrolls, the buttons stay whole (maxHeight still bounds them).
  controls: { flexGrow: 0, flexShrink: 0, minHeight: 0, marginHorizontal: -6 },
  phoneFrame: { flex: 1, backgroundColor: C.void },
  phone: { paddingHorizontal: LAYOUT.gutter, paddingTop: 8, gap: 16 },
  mhead: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 10, paddingVertical: 14, paddingHorizontal: LAYOUT.gutter },
  headDesk: { flexDirection: "row", justifyContent: "space-between", alignItems: "flex-end", gap: 24 },
  phoneTitle: { fontSize: 40, lineHeight: 39, color: C.white },
  headPhone: { gap: 14 },
  headRight: { flexDirection: "row", alignItems: "center", gap: 10 },
  columns: { flex: 1, minHeight: 0, flexDirection: "row", gap: 20 },
  main: { flex: 1, minWidth: 0, minHeight: 0, gap: 16 },
  rail: { flexGrow: 0, flexShrink: 0, minHeight: 0 },
});
