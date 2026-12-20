/** The two phone vehicle pages share navigation and layout. Each supplies only its own allowed data and actions. */
import React from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { LinearGradient } from "expo-linear-gradient";
import Chart from "lucide-react-native/icons/chart-no-axes-combined";
import ClipboardCheck from "lucide-react-native/icons/clipboard-check";
import Images from "lucide-react-native/icons/images";
import ScanLine from "lucide-react-native/icons/scan-line";

import { PHOTO_ORDER } from "@/src/types/vehicle";
import { resolvePhoto } from "@/src/utils/vehicle-detail";
import { body } from "../fonts";
import { phone as p } from "../Phone";
import { NavIcon } from "../NavIcon";
import { Reveal } from "../Reveal";
import { TabsBar } from "../ui";
import { C, HOME } from "../tokens";
import { PhotosTab } from "./Tabs";

function Heading({ title }: { title: string }) {
  return <View style={p.row}>
    <Text accessibilityRole="header" style={p.sub}>{title}</Text>
    <View style={[p.grow, p.edge]} />
  </View>;
}

export function DetailGroup({ title, children }: { title: string; children: React.ReactNode }) {
  return <>
    <Heading title={title} />
    <LinearGradient colors={HOME.surfaces.normal} style={styles.group}>{children}</LinearGradient>
  </>;
}

export function DetailRow({ title, summary, icon: Icon, secondary, initiallyOpen = false, children }: {
  title: string; summary?: string | null;
  icon: React.ComponentType<{ size: number; color: string }>;
  secondary?: boolean; initiallyOpen?: boolean; children: React.ReactNode;
}) {
  const [open, setOpen] = React.useState(initiallyOpen);
  return <View style={secondary && styles.rule}>
    <Pressable accessibilityRole="button" accessibilityState={{ expanded: open }} onPress={() => setOpen(!open)}
      style={({ pressed }) => [p.row, styles.detailRow, (pressed || open) && styles.highlight]}>
      <View style={styles.glyph}><Icon size={20} color={secondary ? C.sky : mint} aria-hidden /></View>
      <Text style={[p.label, p.grow, styles.detailLabel]}>{title}</Text>
      {summary ? <Text style={[styles.summary, secondary && styles.status]}>{summary}</Text> : null}
      <NavIcon name={open ? "chevUp" : "down"} color={HOME.hint} size={15} />
    </Pressable>
    <Reveal open={open} style={styles.contents}>{children}</Reveal>
  </View>;
}

const sections = [
  { key: "market", label: "Market", accessibilityLabel: "Market & listings", icon: Chart },
  { key: "recon", label: "Recon", accessibilityLabel: "Condition & recon", icon: ClipboardCheck },
  { key: "photos", label: "Photos", accessibilityLabel: "Photos", icon: Images },
  { key: "reports", label: "VIN", accessibilityLabel: "VIN reports", icon: ScanLine },
];

export function VehicleDetailTabs({ photos, onPhoto, requestMarket, market, recon, reports, reconSummary, reportSummary }: {
  photos: React.ComponentProps<typeof PhotosTab>["photos"];
  onPhoto: (uri: string) => void;
  requestMarket: () => void;
  market: React.ReactNode;
  recon: React.ReactNode;
  reports: React.ReactNode;
  reconSummary: string;
  reportSummary: string;
}) {
  const [active, select] = React.useState("recon");
  const panelID = "vehicle-panel-" + React.useId();
  const title = sections.find(section => section.key === active)!.accessibilityLabel;
  const photoCount = PHOTO_ORDER.filter(({ key, fallback }) => resolvePhoto(photos, key, fallback)).length;
  const summary = active === "market" ? "Compare"
    : active === "photos" ? `${photoCount} photo${photoCount === 1 ? "" : "s"}`
    : active === "reports" ? reportSummary : reconSummary;
  return <>
    <Heading title="Vehicle details" />
    <TabsBar mint label="Vehicle details" tabs={sections} testID="tab" panelID={panelID} value={active} onChange={key => {
      if (key === "market") requestMarket();
      select(key);
    }} />
    <LinearGradient colors={HOME.surfaces.normal} style={p.openCard} testID="vehicle-panel"
      role="tabpanel" nativeID={panelID} aria-labelledby={`${panelID}-${active}`}>
      <View style={[p.row, styles.panelHead]}>
        <Text accessibilityRole="header" style={styles.panelTitle}>{title}</Text>
        {summary ? <Text testID="vehicle-panel-summary" style={[styles.summary, styles.badge]}>{summary}</Text> : null}
      </View>
      {active === "market" ? market
        : active === "photos" ? <PhotosTab photos={photos} onOpen={onPhoto} />
        : active === "reports" ? reports : recon}
    </LinearGradient>
  </>;
}

const mint = HOME.tiles.get.light;
const styles = StyleSheet.create({
  group: { borderRadius: 14, overflow: "hidden", borderWidth: 1, borderColor: HOME.edge },
  detailRow: { minHeight: 63, paddingHorizontal: 10, paddingVertical: 8, gap: 8 },
  detailLabel: { fontSize: 14, lineHeight: 19 },
  glyph: { width: 32, height: 32, borderRadius: 10, backgroundColor: HOME.base, alignItems: "center", justifyContent: "center" },
  highlight: { backgroundColor: HOME.actions.get.surface[0] },
  contents: { padding: 12, gap: 10 },
  panelHead: { justifyContent: "space-between", flexWrap: "wrap" },
  panelTitle: { ...body(600), fontSize: 16, lineHeight: 22, color: C.white },
  summary: { ...body(600), fontSize: 12, lineHeight: 18, color: mint, flexShrink: 1, maxWidth: "43%" },
  badge: { backgroundColor: HOME.tiles.get.inset, borderRadius: 7, paddingVertical: 3, paddingHorizontal: 7, maxWidth: "100%" },
  status: { color: C.sky, backgroundColor: HOME.tiles.give.inset, borderRadius: 7, paddingVertical: 3, paddingHorizontal: 7 },
  rule: { borderTopWidth: 1, borderTopColor: HOME.divider },
});
