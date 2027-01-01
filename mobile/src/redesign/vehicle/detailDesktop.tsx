/**
 * What the two desktop car pages share: Get cover detail (VehicleDesktop) and Give cover detail (give/CoverCarDesktop).
 *
 * The page is the same picture on every screen (owner, 25 Dec 2026, #1530): one arrangement, drawn for a 1280 window and
 * scaled as a whole, text included, so a laptop and a wide screen differ in size only. No part of either page may switch
 * its columns, its photo shape or its text on the window's width. Everything is on show: no tabs and no fold-outs.
 */
import React from "react";
import { Image, Pressable, StyleSheet, Text, useWindowDimensions, View, type StyleProp, type ViewStyle } from "react-native";
import ArrowLeft from "lucide-react-native/icons/arrow-left";

import { body } from "../fonts";
import { rand } from "../format";
import { InfoTip, PageScale } from "../InfoTip";
import type { TermTip } from "../keyTerms";
import { NavIcon } from "../NavIcon";
import { ScrollRegion } from "../ScrollRegion";
import { SIDEBAR_WIDTH, useSidebarWidth } from "../sidebarWidth";
import { C } from "../tokens";
import { TransUnionMark } from "../TransUnionLogo";
import { FOCUS_ROOM } from "../ui";
import { D, ds } from "./desktopStyles";
import { LOGOS } from "./Tabs";
import { countText, type SiteSummary } from "./useMarket";

/** The page's own width in a 1280 window, beside the dealer menu, which keeps its size. */
const BASE = 1280 - SIDEBAR_WIDTH;
/** 1 in a 1280 window with the menu open; the page grows into the room a collapsed menu leaves. Text stays readable in a small window and stops growing past a 1920 one. */
export const detailScale = (windowWidth: number, menu = SIDEBAR_WIDTH) => Math.min(1.6, Math.max(0.85, (windowWidth - menu) / BASE));

export function DetailFrame({ testID, scrollID, header, children }: {
  testID: string; scrollID: string; header: React.ReactNode; children: React.ReactNode;
}) {
  const scale = detailScale(useWindowDimensions().width, useSidebarWidth());
  return <PageScale.Provider value={scale}>
    {/* CSS zoom lays the page out again at the new size, so text and lines stay sharp. A browser without it shows the base size. */}
    <View style={[d.frame, { zoom: scale } as ViewStyle]} testID={testID}>
      {header}
      <ScrollRegion style={d.scroll} contentContainerStyle={d.content} testID={scrollID}>{children}</ScrollRegion>
    </View>
  </PageScale.Provider>;
}

export function BackLink({ label, onPress, testID }: { label: string; onPress: () => void; testID: string }) {
  return <Pressable onPress={onPress} accessibilityRole="link" testID={testID} {...FOCUS_ROOM} style={d.back}>
    <ArrowLeft size={15} color={C.paper} /><Text style={ds.text}>{label}</Text>
  </Pressable>;
}

/** Two cards side by side, the first a third wider, as tall as each other. They stack only where they can't fit. */
export function Split({ children, testID }: { children: [React.ReactNode, React.ReactNode]; testID?: string }) {
  return <View style={d.split} testID={testID}>
    <View style={d.wide}>{children[0]}</View>
    <View style={d.slim}>{children[1]}</View>
  </View>;
}

/** Three equal columns, each as tall as what it holds: a list opened in one leaves the others alone (#1589). */
export function Thirds({ children, testID }: { children: React.ReactNode[]; testID?: string }) {
  return <View style={d.thirds} testID={testID}>{children.map((child, i) => <View key={i} style={d.third}>{child}</View>)}</View>;
}

export function Card({ title, after, right, children, testID, style }: {
  title: string; after?: React.ReactNode; right?: React.ReactNode; children: React.ReactNode; testID?: string; style?: StyleProp<ViewStyle>;
}) {
  return <View style={[ds.panel, d.card, style]} testID={testID}>
    <View style={d.head}>
      <Text accessibilityRole="header" style={ds.heading}>{title}</Text>
      {after}
      {right ? <View style={d.right}>{right}</View> : null}
    </View>
    {children}
  </View>;
}

/** Ruled rows. `fill` shares a taller card's height between them. */
export function Lines({ children, fill, testID }: { children: React.ReactNode; fill?: boolean; testID?: string }) {
  return <View style={fill && d.grow} testID={testID}>
    {React.Children.toArray(children).map((child, i) => <View key={i} style={[i > 0 && ds.rule, fill && d.fill]}>{child}</View>)}
  </View>;
}

/** One ruled row: "Tyres · Front pair" and its value. */
export function Line({ label, sub, strong, value }: { label: string; sub?: string; strong?: boolean; value: React.ReactNode }) {
  return <View style={ds.row}>
    <Text style={[ds.rowLabel, strong && ds.rowName]}>{label}{sub ? <Text style={d.sub}>{` · ${sub}`}</Text> : null}</Text>
    {typeof value === "string" ? <Text style={ds.rowValue}>{value}</Text> : value}
  </View>;
}

/** One figure: its label, with the TransUnion mark and an ⓘ where it has them, over the amount. */
export function Figure({ label, value, color, source, tip, labelID, valueID }: {
  label: string; value: string; color?: string; source?: boolean; tip?: TermTip; labelID?: string; valueID?: string;
}) {
  return <View style={{ minWidth: 0 }}>
    <View style={d.label} testID={labelID}>
      {source ? <View aria-hidden testID="valuation-source-logo"><TransUnionMark size={13} color={C.sand} /></View> : null}
      <Text style={ds.label}>{label}</Text>
      {/* `below`: the row can be the first in the scroll area, which cuts off a tooltip that opens upwards (#726). */}
      {tip ? <View style={d.tip}><InfoTip {...tip} below start /></View> : null}
    </View>
    <Text testID={valueID} style={[ds.figure, color ? { color } : null]}>{value}</Text>
  </View>;
}

export type Fact = { label: string; value?: string | number | null; span?: 1 | 2; color?: string; code?: boolean; testID?: string };

/** The car's facts, three to a line. A missing one shows a dash. */
export function Facts({ items, testID }: { items: Fact[]; testID?: string }) {
  return <View style={d.facts} testID={testID}>
    {items.map(({ label, value, span, color, code, testID: id }) => <View key={label} style={[d.fact, span === 2 && d.factWide]} testID={id}>
      <Text style={ds.label}>{label}</Text>
      <Text selectable style={[ds.value, code && d.code, color ? { color } : null]}>{value || "—"}</Text>
    </View>)}
  </View>;
}

/** A report: its name, what it is, and its button or state. */
export function ReportLine({ title, sub, action }: { title: string; sub: string; action: React.ReactNode }) {
  return <View style={d.item}>
    <View style={d.itemText}>
      <Text style={ds.value}>{title}</Text>
      <Text style={ds.small}>{sub}</Text>
    </View>
    {action}
  </View>;
}

/** Live listings: each site opens its adverts. */
export function ListingLines({ sites, onOpen }: { sites: SiteSummary[]; onOpen: (site: SiteSummary) => void }) {
  return <Lines fill>
    {sites.map(x => <Pressable key={x.site} onPress={() => onOpen(x)} testID={`market-${x.site}`} accessibilityRole="button"
      accessibilityLabel={`${x.label} listings`} style={({ hovered }: any) => [d.item, d.grow, hovered && d.hover]}>
      <Image source={LOGOS[x.site]} style={d.logo} resizeMode="cover" accessibilityIgnoresInvertColors />
      <View style={d.itemText}>
        <Text style={ds.value}>{x.label}</Text>
        <Text style={ds.small}>{x.loading ? "Looking…" : x.count != null ? countText(x) : x.historyCount ? `${x.historyCount} saved · last 72h` : "Open the search"}</Text>
        {x.unstated ? <Text style={ds.small} testID={`market-${x.site}-unstated`}>{`${x.unstated} of ${x.count} without every detail stated`}</Text> : null}
      </View>
      {x.price != null ? <View style={d.price}>
        <Text style={ds.small}>Median</Text>
        <Text style={[ds.rowValue, { lineHeight: 18 }]}>{rand(x.price)}</Text>
      </View> : null}
      <NavIcon name="chevron" size={16} color={C.sand} />
    </Pressable>)}
  </Lines>;
}

const d = StyleSheet.create({
  frame: { flex: 1, minHeight: 0, backgroundColor: D.bg, paddingTop: 12, paddingHorizontal: 16, gap: 12 },
  scroll: { flex: 1, minHeight: 0 },
  content: { gap: 12, paddingBottom: 16 },
  back: { flexDirection: "row", alignItems: "center", gap: 6, alignSelf: "flex-start" },
  // The bases keep the 1.34 to 1 split at every width and stack the cards below about 1030.
  split: { flexDirection: "row", flexWrap: "wrap", alignItems: "stretch", gap: 12 },
  wide: { flexGrow: 1.34, flexShrink: 1, flexBasis: 536, minWidth: 0 },
  slim: { flexGrow: 1, flexShrink: 1, flexBasis: 400, minWidth: 0 },
  thirds: { flexDirection: "row", alignItems: "flex-start", gap: 12 },
  third: { flex: 1, minWidth: 0, gap: 12 },
  card: { flexGrow: 1, minWidth: 0, paddingVertical: 14, paddingHorizontal: 16 },
  // Above the rows below it, so its ⓘ opens over them.
  head: { flexDirection: "row", alignItems: "center", gap: 8, minHeight: 42, paddingBottom: 9, borderBottomWidth: 1, borderColor: D.border, zIndex: 3 },
  right: { marginLeft: "auto", flexDirection: "row", alignItems: "center", gap: 8 },
  sub: { ...body(400), color: C.sand },
  label: { flexDirection: "row", alignItems: "center", gap: 5, minHeight: 20, zIndex: 1 }, // its explanation opens over the amount
  tip: { margin: -4, marginLeft: -7 }, // the ⓘ is pressed on more than it shows
  grow: { flexGrow: 1 },
  fill: { flexGrow: 1, justifyContent: "center" },
  facts: { flexDirection: "row", flexWrap: "wrap", rowGap: 10, marginRight: -14, paddingTop: 11, paddingBottom: 12 },
  fact: { width: "33.333%", paddingRight: 14, gap: 1 },
  factWide: { width: "66.666%" },
  code: { letterSpacing: 0.27 },
  item: { flexDirection: "row", alignItems: "center", gap: 11, minHeight: 40, paddingVertical: 9 },
  itemText: { flex: 1, minWidth: 0 },
  hover: { backgroundColor: C.slate },
  logo: { width: 34, height: 34, borderRadius: 7, backgroundColor: C.white },
  price: { flexShrink: 0, alignItems: "flex-end" },
});
