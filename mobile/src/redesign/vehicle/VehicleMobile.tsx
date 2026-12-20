/** The owning dealer's phone page. Native apps, phone PWAs and narrow browser tabs share this layout. */
import React from "react";
import { Pressable, ScrollView, StyleSheet, Text, useWindowDimensions, View } from "react-native";
import { LinearGradient } from "expo-linear-gradient";
import { useRouter } from "expo-router";
import { SafeAreaView } from "react-native-safe-area-context";
import FileCheck from "lucide-react-native/icons/file-check";
import FileText from "lucide-react-native/icons/file-text";

import { PHOTO_ORDER } from "@/src/types/vehicle";
import { resolvePhoto } from "@/src/utils/vehicle-detail";
import { EstimateTag } from "../InfoTip";
import { valueTip } from "../keyTerms";
import { rand, reconRand } from "../format";
import { body } from "../fonts";
import { Disclosure, Figures, PhoneHeader, phone as p } from "../Phone";
import { C, HOME } from "../tokens";
import { ActionBar } from "../TabBar";
import { SUBMISSION_STATUS } from "../carStatus";
import { useNow } from "../useNow";
import { Overlays } from "./Overlays";
import { OutcomeSheets } from "./parts";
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
  // The Trust Report has its own button in the covers block and is not a VIN order.
  const reports = rows.filter(r => r.key !== "pdf");
  const ready = reports.filter(r => r.ready && !r.disabled).length;
  return (
    <Disclosure title="VIN reports" testID="tab-reports"
      summary={reports.length ? `${ready} of ${reports.length} ready` : "None available"}>
      {!reports.length ? <Text style={p.small}>No VIN reports available for this vehicle.</Text> : (
        <LinearGradient colors={HOME.surfaces.normal} start={{ x: 0, y: 0 }} end={{ x: 1, y: 1 }} style={styles.reports}>
          {reports.map((r, i) => {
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
        </LinearGradient>
      )}
    </Disclosure>
  );
}

function VehicleDetails({ x }: { x: VehicleScreen }) {
  const photos = x.sub?.photos;
  const photoCount = PHOTO_ORDER.filter(({ key, fallback }) => resolvePhoto(photos, key, fallback)).length;
  const items = x.sub?.reconditioning_items;
  return (
    <View style={p.page}>
      <View>
        <Text accessibilityRole="header" style={[p.sub, p.edge, { paddingBottom: 7 }]}>Vehicle details</Text>
        <Disclosure card title="Market & listings" summary="Compare" onExpand={x.requestMarket} testID="tab-market">
          <SiteButtons sites={x.market} onOpen={site => x.openListings(site.site)} />
        </Disclosure>
        <Disclosure card title="Condition & recon" testID="tab-recon"
          summary={x.sub?.unseen ? "Subject to View" : [x.condition, items?.length ? reconRand(reconCost(items)) : null].filter(Boolean).join(" · ")}>
          <VehicleRecon x={x} noFacts />
        </Disclosure>
        <Disclosure card title="Photos" testID="tab-photos" summary={`${photoCount} photo${photoCount === 1 ? "" : "s"}`}>
          <PhotosTab photos={photos} onOpen={x.openPhoto} />
        </Disclosure>
        <VinReports rows={x.reportRows} />
        {/* No Offer history on the phone (owner, 16 Dec 2026, #1216). Identity & mileage moved into the fact blocks under the title (#1342). */}
      </View>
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
      {/* Back | Deal Done | No Deal, in the tab bar's place (owner, 20 Dec 2026, #1399). */}
      <ActionBar actions={[
        { key: "back", label: "Back", icon: "back", onPress: back, testID: "bar-back" },
        ...(canClose ? [
          { key: "done", label: SUBMISSION_STATUS.done.label, icon: "check" as const, color: C.green,
            onPress: x.sheet.record, disabled: x.outcome.saving, testID: "record-sale" },
          { key: "nodeal", label: "No Deal", icon: "x" as const, color: C.amber,
            onPress: x.sheet.noDeal, disabled: x.outcome.saving, testID: "no-deal" },
        ] : []),
      ]} />
      <OutcomeSheets x={x} which={x.sheet.which} onClose={x.sheet.close} />
      <Overlays v={x.v} />
    </SafeAreaView>
  );
}

const mint = HOME.tiles.get.light;
const styles = StyleSheet.create({
  reports: { borderRadius: 14, borderWidth: 1, borderColor: HOME.edge },
  report: { minHeight: 65, paddingVertical: 9, paddingHorizontal: 11, gap: 9 },
  rule: { borderTopWidth: 1, borderTopColor: HOME.divider },
  target: { minHeight: 44, justifyContent: "center", maxWidth: "45%" },
  button: { minWidth: 68, minHeight: 36, paddingHorizontal: 6, borderRadius: 9, borderWidth: 1,
    borderColor: HOME.light, alignItems: "center", justifyContent: "center" },
  action: { ...body(600), fontSize: 13, lineHeight: 18, color: C.white, textAlign: "center" },
});
