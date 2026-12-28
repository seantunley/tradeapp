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
import { DetailGroup, DetailRow, VehicleDetailTabs } from "./VehicleDetailTabs";
import { EstimateTag } from "../InfoTip";
import { valueTip } from "../keyTerms";
import { rand, reconRand } from "../format";
import { body } from "../fonts";
import { Figures, PhoneHeader, phone as p } from "../Phone";
import { C, HOME, vehicleColors } from "../tokens";
import { ActionBar } from "../TabBar";
import { TrustSeal } from "../TrustReportButton";
import { SUBMISSION_STATUS } from "../carStatus";
import { useNow } from "../useNow";
import { Overlays } from "./Overlays";
import { MyOffer, OutcomeSheets, Timeline } from "./parts";
import { ReceivedApp } from "./ReceivedApp";
import { useDetailPhotos, type DetailPhotos } from "./useDetailPhotos";
import { liveInFeed, ShareButton } from "./ShareCar";
import { reconCost, SiteButtons, VehicleRecon, type ReportRow } from "./Tabs";
import type { VehicleScreen } from "./useVehicleScreen";

export { CoverItem } from "./ReceivedApp";

function ReferenceFigures({ tu }: { tu: VehicleScreen["tu"] }) {
  const { trade, retail, estimate, answered, note, previous, guide } = tu;
  return (
    <View style={{ gap: 6, zIndex: 2 }} testID="covers-reference-figures">
      {estimate ? <EstimateTag answered={answered} wrap /> : null}
      {trade == null && retail == null ? (
        <Text style={p.small}>Reference figures unavailable</Text>
      ) : (
        <Figures bare items={[
          [estimate ? "Estimated trade" : "TransUnion trade", rand(trade)],
          [estimate ? "Estimated retail" : "TransUnion retail", rand(retail)],
        ]} tips={estimate ? undefined /* the estimate tag above explains the figures */ : { "TransUnion trade": valueTip("trade"), "TransUnion retail": valueTip("retail") }} />
      )}
      {guide ? <Text style={p.meta} testID="covers-tu-guide">{`TransUnion's ${guide}`}</Text> : null}
      {!estimate && note ? <Text style={p.small} testID="covers-tu-latest">{note}</Text> : null}
      {previous ? <Text style={p.meta}>{previous}</Text> : null}
    </View>
  );
}

function VinReports({ rows }: { rows: ReportRow[] }) {
  const { width, fontScale } = useWindowDimensions();
  const narrow = width < 360 || fontScale > 1.2;
  if (!rows.length) return <Text style={p.small}>No reports available for this vehicle.</Text>;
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

function VehicleDetails({ x, photos }: { x: VehicleScreen; photos: DetailPhotos }) {
  const items = x.sub?.reconditioning_items;
  // The Trust Report has its own button above the deal and is not a VIN order.
  const reports = x.reportRows.filter(r => r.key !== "pdf");
  const ready = reports.filter(r => r.ready && !r.disabled).length;
  const offer = x.offer.dirty ? "Unsaved" : x.offer.saved == null && x.canEdit ? "Add offer" : rand(x.offer.saved);
  return (
    <View style={p.page}>
      <DetailGroup title="Customer deal">
        <DetailRow icon={Banknote} title="My offer to customer" summary={offer}
          initiallyOpen={!!x.committed || x.sub?.deal?.done != null || !x.canEdit}>
          <MyOffer x={x} />
        </DetailRow>
        <DetailRow icon={Clock} secondary title="Timeline" summary={x.statusBadge.label}>
          <Timeline track={x.track} />
        </DetailRow>
      </DetailGroup>
      <VehicleDetailTabs
        photos={photos} requestMarket={x.requestMarket}
        market={<SiteButtons sites={x.market} onOpen={site => x.openListings(site.site)} />}
        reconSummary={x.sub?.unseen ? "" : [x.condition, items?.length ? reconRand(reconCost(items)) : null].filter(Boolean).join(" · ")}
        recon={<VehicleRecon x={x} noFacts />}
        reportSummary={reports.length ? `${ready} of ${reports.length} ready` : "None available"}
        reports={<VinReports rows={reports} />}
      />
    </View>
  );
}

export function VehicleMobile({ s: x, backToDesk }: { s: VehicleScreen; backToDesk?: () => void }) {
  const now = useNow();
  const photos = useDetailPhotos(x.sub);
  const router = useRouter();
  const { width } = useWindowDimensions();
  const compact = width < 370;
  const tightReport = width < 385;
  const canClose = !x.committed && x.canEdit && x.stage !== "await";
  const back = backToDesk ?? (() => (router.canGoBack() ? router.back() : router.replace("/submissions")));
  return (
    <SafeAreaView edges={["top"]} style={p.frame}>
      <ActionBar actions={[
        { key: "back", label: "Back", icon: "back", onPress: back, testID: "bar-back" },
        ...(canClose ? [
          { key: "done", label: SUBMISSION_STATUS.done.label, icon: "check" as const, color: C.green,
            onPress: x.sheet.record, disabled: x.outcome.saving, testID: "record-sale" },
          { key: "nodeal", label: "No deal", icon: "x" as const, color: C.amber,
            onPress: x.sheet.noDeal, disabled: x.outcome.saving, testID: "no-deal" },
        ] : []),
      ]}>
        {/* No deal log on the phone (owner, 15 Dec 2026, #1107): managers open it on the desktop car page. */}
        {/* The car's reference names the page (owner, 16 Dec 2026, #1215). */}
        <PhoneHeader title={x.sub?.reference || "Covers received"} back={back} right={
          <View style={styles.actions} testID="vehicle-header-actions">
            <Pressable accessibilityRole="button" testID="download-pdf" onPress={x.openTrustReport}
              disabled={x.historyArriving} accessibilityState={{ disabled: x.historyArriving, busy: x.historyArriving }}
              accessibilityLabel={x.historyArriving ? "Trust Report in progress" : "Open Trust Report PDF"}
              style={({ pressed }) => [styles.trust, tightReport && styles.tightReport, (pressed || x.historyArriving) && { opacity: 0.65 }]}>
              <LinearGradient colors={vehicleColors.trustAction.surface} style={StyleSheet.absoluteFill} pointerEvents="none" />
              {x.historyArriving ? <Clock size={17} color={C.reportGold} aria-hidden /> : <TrustSeal compact />}
              <Text style={[styles.trustLabel, tightReport && { fontSize: 12 }]}>{x.historyArriving ? "Preparing…" : "Trust Report"}</Text>
            </Pressable>
            {liveInFeed(x, now) ? <ShareButton sub={x.sub} compact={compact} /> : null}
          </View>
        } />
        <ScrollView
          automaticallyAdjustKeyboardInsets
          keyboardShouldPersistTaps="handled"
          contentContainerStyle={{ paddingBottom: 28 }}
        >
          <ReceivedApp gallery={photos.gallery} x={x} now={now} figures={<ReferenceFigures tu={x.tu} />} />
          <VehicleDetails key={x.sub?.id} x={x} photos={photos} />
        </ScrollView>
      </ActionBar>
      <OutcomeSheets x={x} which={x.sheet.which} onClose={x.sheet.close} />
      <Overlays v={x.v} />
    </SafeAreaView>
  );
}

const mint = HOME.tiles.get.light;
const styles = StyleSheet.create({
  actions: { flexDirection: "row", alignItems: "center", gap: 6 },
  trust: { flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 5, minHeight: 44,
    overflow: "hidden", borderColor: vehicleColors.trustAction.edge, borderWidth: 1, borderRadius: 10, paddingLeft: 7, paddingRight: 10 },
  trustLabel: { ...body(600), fontSize: 13, color: vehicleColors.trustAction.text },
  tightReport: { paddingLeft: 4, paddingRight: 6, gap: 3 },
  report: { minHeight: 65, paddingVertical: 9, gap: 9 },
  rule: { borderTopWidth: 1, borderTopColor: HOME.divider },
  target: { minHeight: 44, justifyContent: "center", maxWidth: "45%" },
  button: { minWidth: 68, minHeight: 36, paddingHorizontal: 6, borderRadius: 9, borderWidth: 1,
    borderColor: HOME.light, alignItems: "center", justifyContent: "center" },
  action: { ...body(600), fontSize: 13, lineHeight: 18, color: C.white, textAlign: "center" },
});
