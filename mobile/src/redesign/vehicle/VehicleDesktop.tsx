/** Get cover detail on a computer (owner, 25 Dec 2026, #1530): the values, the photos beside the covers, then the car's
 *  details, all open. The customer offer and market references remain independent of dealer covers. */
import React from "react";
import { StyleSheet, Text, View } from "react-native";
import { useRouter } from "expo-router";
import Clock from "lucide-react-native/icons/clock";
import { DealLogRow } from "./DealLog";
import { ShareButton } from "./ShareCar";
import { feedUntil } from "../carStatus";
import { valueTip } from "../keyTerms";
import { manualValet } from "@/src/features/submit/options";
import { valueLabel, estimateLine } from "@/src/features/vehicle/tuAnswer";
import { km, rand } from "../format";
import { SubmissionAttention } from "../SubmissionAttention";
import { TrustReportButton } from "../TrustReportButton";
import { VehicleDetailHeader } from "../VehicleDetailHeader";
import { useNow } from "../useNow";
import { Btn, Tag } from "../ui";
import { MyOffer, OutcomeSheets } from "./parts";
import { Overlays } from "./Overlays";
import { ConditionMap } from "./ConditionMap";
import { conditionPhotos, VehicleRecon } from "./Tabs";
import { serviceLabel, stripItems } from "./model";
import { DesktopGallery, DesktopTimeline } from "./DesktopGallery";
import { DesktopCoverTable } from "./DesktopCovers";
import { MileageForAge } from "./MileageForAge";
import { BAND_COLOR, feedCountdown, pricePosition } from "./desktopModel";
import { BackLink, Card, DetailFrame, Facts, Figure, Lines, ListingLines, ReportLine, Split, Thirds } from "./detailDesktop";
import { D, ds } from "./desktopStyles";
import type { VehicleScreen } from "./useVehicleScreen";

/** Service history tone: full is green, partial amber, none red; not recorded stays neutral. */
function serviceTone(raw: unknown) {
  const v = String(raw ?? "");
  return v.startsWith("Full") ? D.green : v.startsWith("Partial") ? D.amber : v.startsWith("No") ? D.red : undefined;
}

/** One row of figures, in the owner's order (25 Dec 2026): trade, retail, the highest cover against trade, the highest cover,
 *  then My offer. */
function Values({ x }: { x: VehicleScreen }) {
  const note = [!x.tu.estimate && x.tu.note, x.tu.previous].filter(Boolean).join(" · ");
  const against = pricePosition(x.highest, x.tu.trade);
  return <View style={[ds.panel, s.values]} testID="vehicle-valuation">
    <View style={s.cells}>
      <View style={[s.group, s.over, { flexGrow: 2.16 }]} testID="desktop-valuation">
        {x.tu.trade == null && x.tu.retail == null ? <View style={s.cell}><Text style={ds.text}>Reference figures unavailable</Text></View> :
          (["trade", "retail"] as const).map(key => <View key={key} style={[s.cell, s.over, key === "retail" ? s.next : s.first]} testID={`valuation-${key}`}>
            {/* An estimate is not TransUnion's: no mark, and its own explanation. */}
            <Figure label={x.tu.estimate ? valueLabel(key, true) : `TransUnion ${key}`} labelID={key === "trade" && x.tu.estimate ? "spec-estimate" : undefined}
              source={!x.tu.estimate} value={rand(x.tu[key])}
              tip={!x.tu.estimate ? valueTip(key) : key === "trade" ? { label: "About this estimate", text: estimateLine(x.tu.answered), testID: "estimate-info" } : undefined} />
          </View>)}
      </View>
      {x.committed ? null : <View style={[s.group, { flexGrow: 2 }]} testID="cover-summary">
        <View style={[s.cell, s.next]}>
          <Figure label={x.tu.estimate ? "vs estimated trade" : "vs trade value"} valueID="cover-percent" color={against ? BAND_COLOR[against.side] : D.muted}
            value={!against ? "—" : against.percent === 0 ? "At trade" : `${Math.abs(against.percent).toFixed(1)}% ${against.percent > 0 ? "above" : "below"}`} />
        </View>
        <View style={[s.cell, s.next]}><Figure label="Highest cover" value={rand(x.highest)} valueID="highest-cover" /></View>
      </View>}
      <View style={[s.cell, s.next, { flexGrow: 1.6 }]}><MyOffer x={x} inline /></View>
    </View>
    {note ? <Text style={[ds.small, s.note]} testID="spec-tu-latest">{note}</Text> : null}
  </View>;
}

function Details({ x, now }: { x: VehicleScreen; now: number }) {
  const spec = (key: string) => x.specs.find(sp => sp.k === key)?.v;
  const [vin, code] = ["VIN", "M&M code"].map(key => stripItems([], x.sub).find(sp => sp.k === key)?.v);
  return <Split testID="vehicle-details-block">
    <Card title="Vehicle details" testID="vehicle-facts">
      <Facts testID="vehicle-additional-details" items={[
        { label: "Service history", value: serviceLabel(x.sub) ?? "Not recorded", color: serviceTone(x.sub?.service_history), testID: "service-history" },
        ...["Year", "Province", "Transmission", "Fuel", "Colour"].map(label => ({ label, value: spec(label) })),
        ...(vin ? [{ label: "VIN", value: vin, code: true, span: 2 as const }] : []),
        ...(code ? [{ label: "M&M code", value: code, code: true }] : []),
      ]} />
      <MileageForAge sub={x.sub} now={now} />
    </Card>
    <Card title="Valuation timeline">
      <DesktopTimeline sub={x.sub} now={now} />
      <DealLogRow sub={x.sub} />
    </Card>
  </Split>;
}

/** The owner's order (25 Dec 2026): listings, condition, reports. */
function Bottom({ x }: { x: VehicleScreen }) {
  const reports = x.reportRows.filter(report => report.key !== "pdf");
  return <Thirds>
    <Card title="Live market listings" testID="vehicle-market">
      <ListingLines sites={x.market} onOpen={site => x.openListings(site.site)} />
    </Card>
    <Card title="Condition & recon" testID="vehicle-recon"><VehicleRecon x={x} compact /></Card>
    <Card title="Reports" testID="vehicle-reports">
      {reports.length ? <Lines fill>
        {reports.map(r => <ReportLine key={r.key} title={r.title} sub={r.sub} action={<Btn small label={r.cta} onPress={r.onPress} disabled={r.disabled}
          testID={`report-${r.key}`} accessibilityLabel={`${r.cta}: ${r.title}`} style={ds.button} textStyle={ds.buttonText} />} />)}
      </Lines> : <Text style={[ds.small, { paddingTop: 10 }]}>No reports available for this vehicle.</Text>}
    </Card>
  </Thirds>;
}

export function VehicleDesktop({ s: x, backToDesk }: { s: VehicleScreen; backToDesk?: () => void }) {
  const router = useRouter();
  const now = useNow();
  const live = !x.committed && !x.needsCheck && x.sub.can_place_cover !== false &&
    (x.sub.can_place_cover === true || x.sub.status === "priced") && (feedUntil(x.sub) ?? 0) > now;
  const feed = feedCountdown(x.sub?.feed_until, now).replace(" left open for covers", " left");
  return <>
    <DetailFrame testID="vehicle-detail-desktop" scrollID="vehicle-detail-scroll" header={
      <VehicleDetailHeader testID="vehicle-header" year={x.sub?.year_registered ?? x.sub?.year}
        make={x.sub?.make_name} model={x.sub?.model_name} derivative={x.sub?.derivative_name}
        back={<BackLink testID="back" label={backToDesk ? "Back to Trading desk" : "Back to My Valuations"}
          onPress={backToDesk ?? (() => router.push("/(app)/submissions" as never))} />}
        actions={<>
          {live ? <ShareButton sub={x.sub} tall /> : null}
          <TrustReportButton flat preview waiting={x.historyArriving} onPress={x.openTrustReport} testID="download-pdf" />
        </>}>
        <View style={ds.meta}>
          <Text style={ds.text}>{[x.reference, x.sub?.mileage != null ? km(x.sub.mileage) : null].filter(Boolean).join(" · ")}</Text>
          {live ? <Tag label="Open for covers" tone="green" testID="vehicle-status" /> : <Tag {...x.statusBadge} testID="vehicle-status" />}
          {x.needsCheck ? <SubmissionAttention /> : null}
          {!x.committed && (live || feed === "Covers closed") ? <View style={ds.feed}><Clock size={13} color={D.amber} /><Text style={ds.feedText}>{feed}</Text></View> : null}
        </View>
      </VehicleDetailHeader>}>
      <Values x={x} />
      <Split>
        <DesktopGallery key={x.sub.id} sub={x.sub} />
        <DesktopCoverTable key={x.sub.id} x={x} now={now} />
      </Split>
      <Details x={x} now={now} />
      {x.sub?.unseen ? null : <ConditionMap panels={x.sub?.marked_panels} valet={manualValet(x.sub?.reconditioning_items ?? [])}
        editedAt={x.sub?.body_panels_edited_at} photoIds={x.sub?.panel_photo_ids} photoSubId={conditionPhotos(x)} />}
      <Bottom x={x} />
    </DetailFrame>
    <OutcomeSheets x={x} which={x.sheet.which} onClose={x.sheet.close} /><Overlays v={x.v} />
  </>;
}

const s = StyleSheet.create({
  // Above the cards below it, so its ⓘ opens over them.
  values: { paddingVertical: 11, paddingHorizontal: 2, zIndex: 4 },
  cells: { flexDirection: "row", alignItems: "stretch" },
  group: { flexDirection: "row", flexShrink: 1, flexBasis: 0, minWidth: 0 },
  over: { zIndex: 1 }, // an open explanation lies over the figures after it
  first: { zIndex: 2 },
  cell: { flexGrow: 1, flexShrink: 1, flexBasis: 0, minWidth: 0, paddingHorizontal: 14, justifyContent: "center" },
  next: { borderLeftWidth: 1, borderColor: D.border },
  note: { paddingHorizontal: 14, paddingTop: 7 },
});
