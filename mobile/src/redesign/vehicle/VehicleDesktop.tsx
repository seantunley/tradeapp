/** Submission workspace rebuilt to the supplied gallery/timeline/cover-comparison mockup. */
import React from "react";
import { Platform, Pressable, ScrollView, Text, useWindowDimensions, View } from "react-native";
import { useRouter } from "expo-router";
import ArrowLeft from "lucide-react-native/icons/arrow-left";
import Clock from "lucide-react-native/icons/clock";
import Fuel from "lucide-react-native/icons/fuel";
import Palette from "lucide-react-native/icons/palette";
import Wrench from "lucide-react-native/icons/wrench";
import Check from "lucide-react-native/icons/check";
import Svg, { Path } from "react-native-svg";
import FileText from "lucide-react-native/icons/file-text";
import { extrasText, panelsText } from "@/src/features/submit/options";
import { valueLabel } from "@/src/features/vehicle/tuAnswer";
import { EstimateTag } from "../InfoTip";
import { rand, km } from "../format";
import { TransUnionLogo } from "../TransUnionLogo";
import { Btn } from "../ui";
import { useNow } from "../useNow";
import { BuyIn, OutcomeSheets } from "./parts";
import { Overlays } from "./Overlays";
import { HistoryTab, MarketTab, ReconTab, ReportsTab, SiteButtons, type TabKey } from "./Tabs";
import { stripItems } from "./model";
import { DesktopGallery, DesktopTimeline } from "./DesktopGallery";
import { DesktopCoverTable, DesktopOutcome } from "./DesktopCovers";
import { feedCountdown } from "./desktopModel";
import { D, ds } from "./desktopStyles";
import type { VehicleScreen } from "./useVehicleScreen";
export { photoList } from "./DesktopGallery";
export const STAGE_TONE = { await: "dim", decide: "amber", done: "green", nodeal: "dim" } as const;
export function TabBody({ x }: { x: VehicleScreen }) {
  if (x.tab === "market") return <MarketTab trade={x.tu.trade} retail={x.tu.retail} note={x.tu.note} previous={x.tu.previous} estimate={x.tu.estimate} answered={x.tu.answered} sites={x.market} onOpen={(m) => x.openListings(m.site)} />;
  if (x.tab === "recon") return <ReconTab items={x.sub?.reconditioning_items || []} condition={x.condition} service={x.specs.find((sp) => sp.k === "Service history")?.v ?? null}
    extras={extrasText(x.sub)} panels={panelsText(x.sub)} />;
  if (x.tab === "reports") return <ReportsTab rows={x.reportRows} />;
  if (x.tab === "history") return <HistoryTab history={x.sub?.price_history || []} />;
  return null;
}
function VehicleFacts({ x }: { x: VehicleScreen }) {
  const spec = (key: string) => x.specs.find(s => s.k === key)?.v || "—";
  const service = spec("Service history");
  return <View style={[ds.panel, { paddingHorizontal: 16, paddingVertical: 6 }]} testID="vehicle-facts">
    <Text style={ds.heading}>Vehicle details</Text>
    <View style={[ds.row, { justifyContent: "space-between", flexWrap: "wrap", paddingVertical: 7, borderBottomWidth: 1, borderColor: D.border }]}>
      <View style={[ds.row, { gap: 10 }]}><Svg width={19} height={19} viewBox="0 0 24 24" aria-hidden><Path d="M5 3v18M12 3v18M19 3v18M5 9h14M5 15h14" stroke={D.text} strokeWidth={1.4} fill="none" /></Svg><Text style={[ds.text, { fontSize: 12 }]}>{spec("Transmission")}</Text></View>
      <View style={[ds.row, { gap: 10 }]}><Fuel size={19} color={D.text} /><Text style={[ds.text, { fontSize: 12 }]}>{spec("Fuel")}</Text></View>
      <View style={[ds.row, { gap: 10 }]}><Palette size={19} color={D.text} /><Text style={[ds.text, { fontSize: 12 }]}>{spec("Colour")}</Text></View>
      <View style={[ds.row, { gap: 10 }]} accessibilityLabel={`Service history: ${service}`}><Wrench size={19} color={D.text} /><Text style={[ds.text, { fontSize: 12 }]}>Service history</Text>{service.startsWith("Full") ? <Check size={16} color={D.green} /> : <Text style={ds.small}>{service}</Text>}</View>
    </View>
    <View style={[ds.row, { justifyContent: "space-between", flexWrap: "wrap", paddingTop: 9, gap: 0 }]}>
      <View style={{ width: 136, paddingLeft: 6 }}>{x.tu.estimate ? <View testID="spec-estimate"><EstimateTag answered={x.tu.answered} /></View> : <TransUnionLogo height={25} color={D.text} />}</View>
      <View style={{ borderLeftWidth: 1, borderColor: D.border, paddingLeft: 38, width: 204 }}><Text style={ds.small}>{valueLabel("trade", !!x.tu.estimate)}</Text><Text style={[ds.heading, { fontSize: 20, lineHeight: 24 }]}>{rand(x.tu.trade)}</Text></View>
      <View style={{ flex: 1, minWidth: 100 }}><Text style={ds.small}>{valueLabel("retail", !!x.tu.estimate)}</Text><Text style={[ds.heading, { fontSize: 20, lineHeight: 24 }]}>{rand(x.tu.retail)}</Text></View>
      <Btn small kind="primary" accessibilityLabel="Trust Report (PDF)" label={<View style={[ds.row, { gap: 8 }]}><FileText size={17} color={D.bg} /><Text style={{ color: D.bg, fontFamily: "System", fontSize: 12, fontWeight: "700" }}>{x.v.downloadingPdf ? "Preparing…" : "Trust Report (PDF)"}</Text></View>} onPress={x.v.handleDownloadPdf} disabled={!!x.v.downloadingPdf} testID="download-pdf" style={[ds.button, { width: 172 }]} textStyle={{ fontFamily: "System", fontSize: 12, fontWeight: "700" }} />
    </View>
    {!x.tu.estimate && x.tu.note ? <Text style={[ds.small, { marginTop: 6 }]} testID="spec-tu-latest">{x.tu.note}{x.tu.previous ? ` · ${x.tu.previous}` : ""}</Text> : null}
  </View>;
}
const TABS: { key: TabKey; label: string }[] = [{ key: "market", label: "Market" }, { key: "recon", label: "Recon" }, { key: "reports", label: "Reports" }, { key: "history", label: "History" }];
export function VehicleDesktop({ s: x }: { s: VehicleScreen }) {
  const router = useRouter();
  const now = useNow();
  const { width } = useWindowDimensions();
  const stacked = width < 1440;
  const currentTab = x.tab === "photos" ? "market" : x.tab;
  const stage = x.stage === "decide" ? "Ready to sell" : x.stageLabel;
  return <>
    <ScrollView style={ds.page} contentContainerStyle={ds.content} testID="vehicle-detail-desktop">
      <View style={{ gap: 3, marginHorizontal: 6 }}>
        <Pressable onPress={() => router.push("/(app)/submissions" as never)} accessibilityRole="link" testID="back" style={ds.back}><ArrowLeft size={16} color={D.text} /><Text style={[ds.text, { fontSize: 13 }]}>Back to Submissions</Text></Pressable>
        <View style={[ds.header, stacked && { alignItems: "flex-start", flexDirection: "column", gap: 12 }]}>
          <View style={{ minWidth: 0, flex: 1 }}>
            <Text accessibilityRole="header" style={ds.title}>{x.title}</Text>
            <View style={ds.meta}>
              <Text style={[ds.text, { fontSize: 16 }]}>{[x.reference, x.sub?.mileage != null ? km(x.sub.mileage) : null].filter(Boolean).join("   ·   ")}</Text>
              <View style={[ds.badge, x.stage !== "decide" && x.stage !== "done" && { backgroundColor: "#555951" }]}><Text style={[ds.badgeText, x.stage !== "decide" && x.stage !== "done" && { color: D.text }]}>{stage}</Text></View>
              {!x.committed ? <View style={ds.feed}><Clock size={13} color={D.amber} /><Text style={[ds.small, { color: D.amber, fontWeight: "600" }]}>{feedCountdown(x.sub?.feed_until, now)}</Text></View> : null}
            </View>
          </View>
          <View role="tablist" accessibilityLabel="Car details" style={[ds.tabs, !stacked && { alignSelf: "flex-start", marginTop: -2 }]}>
            {TABS.map(tab => <Pressable key={tab.key} accessibilityRole="tab" aria-selected={currentTab === tab.key} accessibilityState={{ selected: currentTab === tab.key }} {...(Platform.OS === "web" ? { tabIndex: currentTab === tab.key ? 0 : -1, onKeyDown: (e: { key: string; preventDefault: () => void; currentTarget: HTMLElement }) => {
                const index = TABS.findIndex(t => t.key === tab.key);
                const next = e.key === "ArrowRight" ? (index + 1) % TABS.length : e.key === "ArrowLeft" ? (index + TABS.length - 1) % TABS.length : e.key === "Home" ? 0 : e.key === "End" ? TABS.length - 1 : -1;
                if (next < 0) return;
                e.preventDefault(); x.setTab(TABS[next].key);
                (e.currentTarget.parentElement?.querySelectorAll('[role="tab"]')[next] as HTMLElement | undefined)?.focus();
              } } : {})}
              aria-controls="vehicle-tab-panel" testID={`tab-${tab.key}`} onPress={() => x.setTab(tab.key)} style={[ds.tab, currentTab === tab.key && ds.tabOn]}>
              <Text style={[ds.text, { fontSize: 13, color: currentTab === tab.key ? D.bg : D.text, fontWeight: currentTab === tab.key ? "700" : "400" }]}>{tab.label}</Text>
            </Pressable>)}
          </View>
        </View>
      </View>
      <View style={[ds.columns, stacked && { flexDirection: "column" }]}>
        <View style={[ds.left, stacked && { alignSelf: "stretch", flex: undefined }]}>
          <View style={ds.mediaRow}><DesktopGallery key={x.sub?.id} sub={x.sub} /><DesktopTimeline sub={x.sub} now={now} /></View>
          <VehicleFacts x={x} />
        </View>
        <View style={[ds.right, stacked && { alignSelf: "stretch", flex: undefined }]}>
          <DesktopOutcome x={x} />
          <View nativeID="vehicle-tab-panel" role="tabpanel">{currentTab === "market" ? <DesktopCoverTable x={x} /> : <View style={[ds.panel, { padding: 16 }]}><TabBody x={x} /></View>}</View>
        </View>
      </View>
      <View style={[ds.panel, { marginTop: 8, padding: 16, gap: 12 }]} testID="vehicle-additional-details">
        <Text style={ds.heading}>More vehicle information</Text>
        <View style={[ds.row, { flexWrap: "wrap", columnGap: 28, rowGap: 12 }]}>{stripItems(x.specs, x.sub).filter(sp => !["Transmission", "Fuel", "Colour", "Service history", "Mileage"].includes(sp.k)).map(sp => <View key={sp.k}><Text style={ds.small}>{sp.k}</Text><Text style={ds.text}>{sp.v}</Text></View>)}</View>
        <BuyIn x={x} inline />
        {currentTab === "market" ? <><Text style={ds.heading}>Live market listings</Text><SiteButtons sites={x.market} onOpen={site => x.openListings(site.site)} /></> : null}
      </View>
    </ScrollView>
    <OutcomeSheets x={x} which={x.sheet.which} onClose={x.sheet.close} /><Overlays v={x.v} />
  </>;
}
