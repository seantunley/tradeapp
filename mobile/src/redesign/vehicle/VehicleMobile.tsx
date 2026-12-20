/** The owning dealer's phone page. Native apps, phone PWAs and narrow browser tabs share this layout. */
import React from "react";
import { Pressable, ScrollView, StyleSheet, Text, useWindowDimensions, View } from "react-native";
import { LinearGradient } from "expo-linear-gradient";
import { useRouter } from "expo-router";
import { SafeAreaView } from "react-native-safe-area-context";
import FileCheck from "lucide-react-native/icons/file-check";
import FileText from "lucide-react-native/icons/file-text";
import Banknote from "lucide-react-native/icons/banknote";
import Clock from "lucide-react-native/icons/clock";
import Chart from "lucide-react-native/icons/chart-no-axes-combined";
import ClipboardCheck from "lucide-react-native/icons/clipboard-check";
import Images from "lucide-react-native/icons/images";
import ScanLine from "lucide-react-native/icons/scan-line";

import { PHOTO_ORDER } from "@/src/types/vehicle";
import { resolvePhoto } from "@/src/utils/vehicle-detail";
import { EstimateTag } from "../InfoTip";
import { valueTip } from "../keyTerms";
import { rand, reconRand } from "../format";
import { body } from "../fonts";
import { Figures, PhoneHeader, phone as p } from "../Phone";
import { NavIcon } from "../NavIcon";
import { Reveal } from "../Reveal";
import { TabsBar } from "../ui";
import { C, HOME } from "../tokens";
import { ActionBar } from "../TabBar";
import { SUBMISSION_STATUS } from "../carStatus";
import { useNow } from "../useNow";
import { Overlays } from "./Overlays";
import { MyOffer, OutcomeSheets, Timeline } from "./parts";
import { ReceivedApp } from "./ReceivedApp";
import { liveInFeed, ShareButton } from "./ShareCar";
import { PhotosTab, reconCost, SiteButtons, VehicleRecon, type ReportRow } from "./Tabs";
import type { VehicleScreen } from "./useVehicleScreen";

export { CoverItem } from "./ReceivedApp";

function ReferenceFigures({ tu }: { tu: VehicleScreen["tu"] }) {
  const { trade, retail, estimate, answered, note, previous } = tu;
  return (
    <View style={{ gap: 6, zIndex: 2 }} testID="covers-reference-figures">
      {estimate ? <EstimateTag answered={answered} wrap /> : null}
      {trade == null && retail == null ? (
        <Text style={p.small}>Reference figures unavailable</Text>
      ) : (
        <Figures items={[
          [estimate ? "Estimated trade" : "TransUnion trade", rand(trade)],
          [estimate ? "Estimated retail" : "TransUnion retail", rand(retail)],
        ]} tips={estimate ? undefined /* the estimate tag above explains the figures */ : { "TransUnion trade": valueTip("trade"), "TransUnion retail": valueTip("retail") }} />
      )}
      {!estimate && note ? <Text style={p.small} testID="covers-tu-latest">{note}</Text> : null}
      {previous ? <Text style={p.meta}>{previous}</Text> : null}
    </View>
  );
}

function VinReports({ rows }: { rows: ReportRow[] }) {
  const { width, fontScale } = useWindowDimensions();
  const narrow = width < 360 || fontScale > 1.2;
  if (!rows.length) return <Text style={p.small}>No VIN reports available for this vehicle.</Text>;
  return (
    <View>
      {rows.map((r, i) => {
        const available = r.ready && !r.disabled;
        const Icon = available ? FileCheck : FileText;
        const datacard = r.key === "outvin_spec" && r.title.endsWith(" (OEM Datacard)");
        return (
          <View key={r.key} style={[p.row, styles.report, i > 0 && styles.rule]}>
            {!narrow ? <Icon size={18} color={available ? mint : HOME.hint} aria-hidden /> : null}
            <View style={p.grow}>
              <Text style={[p.label, { fontSize: 14, lineHeight: 19 }]}>
                {datacard ? r.title.replace(/ \(OEM Datacard\)$/, "") : r.title}
              </Text>
              <Text style={[p.meta, { fontSize: 12, lineHeight: 17 }]}>{datacard ? "OEM Datacard" : r.sub}</Text>
            </View>
            <Pressable accessibilityRole="button" accessibilityLabel={`${r.cta}: ${r.title}`}
              accessibilityState={{ disabled: !!r.disabled }} disabled={r.disabled} testID={`report-${r.key}`}
              onPress={r.onPress} style={({ pressed }) => [styles.target, { opacity: r.disabled ? 0.6 : pressed ? 0.75 : 1 }]}>
              <LinearGradient colors={available ? HOME.actions.get.surface : HOME.surfaces.dark}
                style={[styles.button, available && { borderColor: HOME.actions.get.edge }]}>
                <Text style={[styles.action, available && { color: mint }]}>{r.cta}</Text>
              </LinearGradient>
            </Pressable>
          </View>
        );
      })}
    </View>
  );
}

function Heading({ title }: { title: string }) {
  return <View style={p.row}>
    <Text accessibilityRole="header" style={p.sub}>{title}</Text>
    <View style={[p.grow, p.edge]} />
  </View>;
}

function DealRow({ title, summary, offer, initiallyOpen = false, children }: {
  title: string; summary: string; offer?: boolean; initiallyOpen?: boolean; children: React.ReactNode;
}) {
  const [open, setOpen] = React.useState(initiallyOpen);
  const Icon = offer ? Banknote : Clock;
  return <View style={!offer && styles.rule}>
    <Pressable accessibilityRole="button" accessibilityState={{ expanded: open }} onPress={() => setOpen(!open)}
      style={({ pressed }) => [p.row, styles.dealRow, (pressed || open) && styles.highlight]}>
      <View style={styles.glyph}><Icon size={20} color={offer ? mint : C.sky} aria-hidden /></View>
      <Text style={[p.label, p.grow, styles.dealLabel]}>{title}</Text>
      <Text style={[styles.summary, !offer && styles.status]}>{summary}</Text>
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

function VehicleDetails({ x }: { x: VehicleScreen }) {
  const [active, select] = React.useState("recon");
  const title = sections.find(section => section.key === active)!.accessibilityLabel;
  const photos = x.sub?.photos;
  const photoCount = PHOTO_ORDER.filter(({ key, fallback }) => resolvePhoto(photos, key, fallback)).length;
  const items = x.sub?.reconditioning_items;
  // The Trust Report has its own button above the deal and is not a VIN order.
  const reports = x.reportRows.filter(r => r.key !== "pdf");
  const ready = reports.filter(r => r.ready && !r.disabled).length;
  const summary = active === "market" ? "Compare"
    : active === "photos" ? `${photoCount} photo${photoCount === 1 ? "" : "s"}`
    : active === "reports" ? (reports.length ? `${ready} of ${reports.length} ready` : "None available")
    : x.sub?.unseen ? "" : [x.condition, items?.length ? reconRand(reconCost(items)) : null].filter(Boolean).join(" · ");
  const offer = x.offer.dirty ? "Unsaved" : x.offer.saved == null && x.canEdit ? "Add offer" : rand(x.offer.saved);
  return (
    <View style={p.page}>
      <Heading title="Customer deal" />
      <LinearGradient colors={HOME.surfaces.normal} style={styles.deal}>
        <DealRow offer title="My offer to customer" summary={offer}
          initiallyOpen={!!x.committed || x.sub?.deal?.done != null || !x.canEdit}>
          <MyOffer x={x} />
        </DealRow>
        <DealRow title="Timeline" summary={x.statusBadge.label}>
          <Timeline track={x.track} />
        </DealRow>
      </LinearGradient>
      <Heading title="Vehicle details" />
      <TabsBar mint label="Vehicle details" tabs={sections} testID="tab" value={active} onChange={key => {
        if (key === "market") x.requestMarket();
        select(key);
      }} />
      <LinearGradient colors={HOME.surfaces.normal} style={p.openCard} testID="vehicle-panel">
        <View style={[p.row, styles.panelHead]}>
          <Text accessibilityRole="header" style={styles.panelTitle}>{title}</Text>
          {summary ? <Text testID="vehicle-panel-summary" style={[styles.summary, styles.badge]}>{summary}</Text> : null}
        </View>
        {active === "market" ? <SiteButtons sites={x.market} onOpen={site => x.openListings(site.site)} />
          : active === "photos" ? <PhotosTab photos={photos} onOpen={x.openPhoto} />
          : active === "reports" ? <VinReports rows={reports} />
          : <VehicleRecon x={x} noFacts />}
      </LinearGradient>
    </View>
  );
}

export function VehicleMobile({ s: x, backToDesk }: { s: VehicleScreen; backToDesk?: () => void }) {
  const now = useNow();
  const router = useRouter();
  const canClose = !x.committed && x.canEdit && x.stage !== "await";
  const back = backToDesk ?? (() => (router.canGoBack() ? router.back() : router.replace("/submissions")));
  return (
    <SafeAreaView edges={["top"]} style={p.frame}>
      <ActionBar actions={[
        { key: "back", label: "Back", icon: "back", onPress: back, testID: "bar-back" },
        ...(canClose ? [
          { key: "done", label: SUBMISSION_STATUS.done.label, icon: "check" as const, color: C.green,
            onPress: x.sheet.record, disabled: x.outcome.saving, testID: "record-sale" },
          { key: "nodeal", label: "No Deal", icon: "x" as const, color: C.amber,
            onPress: x.sheet.noDeal, disabled: x.outcome.saving, testID: "no-deal" },
        ] : []),
      ]}>
        {/* No Deal log on the phone (owner, 15 Dec 2026, #1107): managers open it on the desktop car page. */}
        {/* The car's reference names the page (owner, 16 Dec 2026, #1215). */}
        <PhoneHeader title={x.sub?.reference || "Covers received"} back={back} right={liveInFeed(x, now) ? <ShareButton sub={x.sub} /> : undefined} />
        <ScrollView
          automaticallyAdjustKeyboardInsets
          keyboardShouldPersistTaps="handled"
          contentContainerStyle={{ paddingBottom: 28 }}
        >
          <ReceivedApp x={x} now={now} figures={<ReferenceFigures tu={x.tu} />} />
          <VehicleDetails key={x.sub?.id} x={x} />
        </ScrollView>
      </ActionBar>
      <OutcomeSheets x={x} which={x.sheet.which} onClose={x.sheet.close} />
      <Overlays v={x.v} />
    </SafeAreaView>
  );
}

const mint = HOME.tiles.get.light;
const styles = StyleSheet.create({
  deal: { borderRadius: 14, overflow: "hidden", borderWidth: 1, borderColor: HOME.edge },
  dealRow: { minHeight: 63, paddingHorizontal: 10, paddingVertical: 8, gap: 8 },
  dealLabel: { fontSize: 14, lineHeight: 19 },
  glyph: { width: 32, height: 32, borderRadius: 10, backgroundColor: HOME.base, alignItems: "center", justifyContent: "center" },
  highlight: { backgroundColor: HOME.actions.get.surface[0] },
  contents: { padding: 12, gap: 10 },
  panelHead: { justifyContent: "space-between", flexWrap: "wrap" },
  panelTitle: { ...body(600), fontSize: 16, lineHeight: 22, color: C.white },
  summary: { ...body(600), fontSize: 12, lineHeight: 18, color: mint, flexShrink: 1, maxWidth: "43%" },
  badge: { backgroundColor: HOME.tiles.get.inset, borderRadius: 7, paddingVertical: 3, paddingHorizontal: 7, maxWidth: "100%" },
  status: { color: C.sky, backgroundColor: HOME.tiles.give.inset, borderRadius: 7, paddingVertical: 3, paddingHorizontal: 7 },
  report: { minHeight: 65, paddingVertical: 9, gap: 9 },
  rule: { borderTopWidth: 1, borderTopColor: HOME.divider },
  target: { minHeight: 44, justifyContent: "center", maxWidth: "45%" },
  button: { minWidth: 68, minHeight: 36, paddingHorizontal: 6, borderRadius: 9, borderWidth: 1,
    borderColor: HOME.light, alignItems: "center", justifyContent: "center" },
  action: { ...body(600), fontSize: 13, lineHeight: 18, color: C.white, textAlign: "center" },
});
