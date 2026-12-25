/** Give cover detail on a computer (owner, 25 Dec 2026, #1530): the photos beside Your cover, then everything the covering dealer
 *  may see about the car, all open. It shares its frame, photos and cards with Get cover detail (vehicle/VehicleDesktop). */
import React from "react";
import { StyleSheet, Text, View } from "react-native";
import Clock from "lucide-react-native/icons/clock";

import { manualValet } from "@/src/features/submit/options";
import { km, rand } from "../format";
import { body } from "../fonts";
import { C, CONTROL } from "../tokens";
import { TrustReportButton } from "../TrustReportButton";
import { VehicleDetailHeader } from "../VehicleDetailHeader";
import { Btn, Tag } from "../ui";
import { feedCountdown } from "../vehicle/desktopModel";
import { D, ds } from "../vehicle/desktopStyles";
import { BackLink, Card, DetailFrame, Facts, Line, Lines, ListingLines, ReportLine, Split, Thirds } from "../vehicle/detailDesktop";
import { ConditionMap } from "../vehicle/ConditionMap";
import { DesktopGallery } from "../vehicle/DesktopGallery";
import { MileageForAge } from "../vehicle/MileageForAge";
import { conditionLabel } from "../vehicle/model";
import type { SiteSummary } from "../vehicle/useMarket";
import { conditionRows } from "./DetailSections";
import { fuelOf, transOf, yearOf } from "./filters";
import type { CarDetail } from "./useCarDetail";
import { reconTotal } from "./view";

type QueueNavigation = { previous: () => void; next: () => void; position: string };
type Sub = CarDetail["sub"];

const gradeTone = (condition: string) => (condition === "Excellent" || condition === "Very good" ? "green" : "dim");
/** A car loaded as "Vehicle unseen" says only this about its condition and recon (owner, 18 Dec 2026, #1330). */
const subjectToView = <Text style={[ds.value, { paddingTop: 10 }]} testID="subject-to-view">Subject to View</Text>;

function Condition({ sub }: { sub: Sub }) {
  const condition = conditionLabel(sub);
  const scores = [["Cosmetic", sub.cosmetic_condition], ["Interior", sub.interior_condition],
    ["Mechanical", sub.mechanical_condition], ["General", sub.history_condition]].filter(([, score]) => score != null);
  return <Card title="Condition & service" right={condition && !sub.unseen ? <Tag label={condition} tone={gradeTone(condition)} /> : null}>
    {sub.unseen ? subjectToView : <>
      {/* The marked parts have their own card above (#1543). */}
      <Lines>{conditionRows(sub, true).filter(([label]) => label !== "Vehicle condition").map(([label, value]) => <Line key={label} label={label} value={value} />)}</Lines>
      {scores.length ? <View style={s.scores}>
        {scores.map(([label, score]) => <View key={label} style={s.score}>
          <Text style={ds.label}>{label}</Text>
          <Text style={[s.scoreValue, score === 10 && { color: D.green }]}>{`${score}/10`}</Text>
        </View>)}
      </View> : null}
    </>}
  </Card>;
}

function Recon({ sub }: { sub: Sub }) {
  const items: any[] = sub.reconditioning_items ?? [];
  return <Card title="Reconditioning" style={{ flexGrow: 0 }} right={sub.unseen ? null : <Text style={s.total}>{rand(reconTotal(sub))}</Text>}>
    {sub.unseen ? subjectToView : items.length ? <Lines>
      {items.map((r, i) => <Line key={i} strong label={r?.category || "Reconditioning"}
        sub={r?.area || (r?.label !== r?.category ? r?.label : undefined)} value={rand(Number(r?.amount_zar) || 0)} />)}
    </Lines> : <Text style={[ds.small, s.none]}>No items listed.</Text>}
  </Card>;
}

function Reports({ d, onReport }: { d: CarDetail; onReport: (report: any) => void }) {
  return <Card title="Reports" testID="cover-reports">
    {d.historyMessage ? <Text style={[ds.small, s.none]}>{d.historyMessage}</Text> : null}
    {d.reports.length ? <Lines fill>
      {d.reports.map((r: any) => <ReportLine key={r.id ?? r.type} title={r.name || r.type}
        sub={r.status === "delivered" ? "Ordered by the seller" : "Ordered by the seller · pending"}
        action={r.status === "delivered" ? <Btn small label="View" onPress={() => onReport(r)} testID={`report-view-${r.type}`}
          accessibilityLabel={`View ${r.name || r.type}`} style={ds.button} textStyle={ds.buttonText} /> : <Tag label="Processing" tone="dim" />} />)}
    </Lines> : <Text style={[ds.small, s.none]}>{"The seller hasn't ordered any reports."}</Text>}
  </Card>;
}

function Recalls({ sub }: { sub: Sub }) {
  const found = sub.vehicle_insights;
  const titles = (items: any[] | undefined) => (items ?? []).map(item => item.title);
  const groups = [["Recalls", titles(found?.recalls)], ["Common issues", titles(found?.common_issues)],
    ["Before you buy", found?.buying_checklist ?? []]].filter(([, items]) => items.length) as [string, string[]][];
  return <Card title="Recalls & known issues">
    {groups.length ? <>
      {groups.map(([title, items], i) => <View key={title} style={i > 0 && ds.rule}>
        <Text style={[ds.label, s.groupTitle]}>{title}</Text>
        <Lines>{items.map((item, n) => <View key={n} style={ds.row}>
          <View style={s.bullet} />
          <Text style={[ds.rowLabel, { color: C.white, flex: 1 }]}>{item}</Text>
        </View>)}</Lines>
      </View>)}
      <Text style={[ds.small, ds.rule, s.guidance]}>General guidance · confirm recall status with the manufacturer by VIN</Text>
    </> : <Text style={[ds.small, s.none]}>No report available yet.</Text>}
  </Card>;
}

export function CoverCarDesktop({ d, now, market, onBack, fromDesk, onReport, onListings, onTrustReport, queue, saved, status, cover }: {
  d: CarDetail; now: number; market: SiteSummary[];
  onBack: () => void; fromDesk: boolean; onReport: (report: any) => void; queue: QueueNavigation | null; saved: { on: boolean; toggle: () => void } | null;
  onListings: (site: SiteSummary) => void;
  onTrustReport: () => void;
  status: React.ReactNode; cover: React.ReactNode;
}) {
  const sub = d.sub;
  const condition = conditionLabel(sub);
  return <DetailFrame testID="cover-car" scrollID="cover-detail-scroll" header={
    <VehicleDetailHeader testID="cover-vehicle-header" year={yearOf(sub)}
      make={sub.make_name} model={sub.model_name} derivative={sub.derivative_name}
      back={<BackLink label={fromDesk ? "Back to Trading desk" : "Back to Give cover"} onPress={onBack} testID="cover-back" />}
      actions={<>
        {saved ? <Btn small icon="bookmark" label={saved.on ? "Saved for later" : "Save for later"} on={saved.on} accessibilityLabel={saved.on ? "Saved for later. Remove" : "Save for later"}
          onPress={saved.toggle} style={[ds.button, ds.tall]} textStyle={ds.buttonText} testID="cover-save" /> : null}
        {queue ? <View style={s.queue} accessibilityLabel="Give cover queue">
        <Btn small icon="back" label="Previous" onPress={queue.previous} style={[ds.button, ds.tall]} textStyle={ds.buttonText} testID="cover-prev" />
        <Text style={ds.text}>{queue.position}</Text>
        <Btn small icon="chevron" label="Next" onPress={queue.next} style={[ds.button, ds.tall, { flexDirection: "row-reverse" }]} textStyle={ds.buttonText} testID="cover-next" />
        </View> : null}
      </>}>
      <View style={ds.meta}>
        <Text style={ds.text}>{[sub.reference, sub.mileage != null ? km(sub.mileage) : null, sub.dealership_province].filter(Boolean).join(" · ")}</Text>
        {condition ? <Tag label={condition} tone={gradeTone(condition)} /> : null}
        {d.canPlace && d.feedUntil ? <View style={ds.feed}>
          <Clock size={13} color={D.amber} />
          <Text style={ds.feedText}>{feedCountdown(d.feedUntil, now).replace(" left open for covers", " left")}</Text>
        </View> : null}
      </View>
    </VehicleDetailHeader>}>
    <Split>
      <DesktopGallery key={sub.id} sub={sub} testID="cover-vehicle-gallery" />
      <Card title="Your cover" right={status} testID="cover-panel">
        <View style={s.cover}>{cover}</View>
        <TrustReportButton flat block certificate locked={!d.canDownloadCertificate} waiting={d.historyArriving} testID="open-trust-report" onPress={onTrustReport} />
      </Card>
    </Split>
    <Split>
      <Card title="Vehicle details" testID="cover-vehicle-details">
        <Facts items={[
          { label: "Year", value: yearOf(sub) },
          { label: "Body type", value: sub.body_type },
          { label: "Colour", value: sub.colour },
          { label: "Transmission", value: transOf(sub) },
          { label: "Fuel", value: fuelOf(sub) },
          { label: "M&M code", value: sub.tu_values_mm_code ?? sub.mm_code, code: true },
          { label: "VIN", value: sub.vin, code: true },
          { label: "Registration", value: sub.license_number, code: true },
          { label: "Engine no.", value: sub.engine_number, code: true },
        ]} />
        <MileageForAge brief sub={sub} now={now} />
      </Card>
      <Card title="Live listings" testID="cover-live-listings"><ListingLines sites={market} onOpen={onListings} /></Card>
    </Split>
    {sub.unseen ? null : <ConditionMap panels={sub.marked_panels} valet={manualValet(sub.reconditioning_items ?? [])} />}
    <Thirds testID="cover-condition-panels">
      <Condition sub={sub} />
      <><Recon sub={sub} /><Reports d={d} onReport={onReport} /></>
      <Recalls sub={sub} />
    </Thirds>
  </DetailFrame>;
}

const s = StyleSheet.create({
  queue: { flexDirection: "row", alignItems: "center", gap: 10 },
  cover: { flexGrow: 1, justifyContent: "space-between", gap: 12, paddingTop: 12, paddingBottom: 10 },
  none: { paddingTop: 10 },
  total: { ...body(700), fontSize: 17, lineHeight: 23, color: C.white },
  scores: { flexGrow: 1, flexDirection: "row", flexWrap: "wrap", alignContent: "flex-end", gap: 8, paddingTop: 8 },
  score: { flexGrow: 1, flexBasis: "40%", backgroundColor: "#0D0E10", borderWidth: 1, borderColor: D.border, borderRadius: 8, paddingVertical: 7, paddingHorizontal: 9 },
  scoreValue: { ...body(700), fontSize: 15, lineHeight: 20, color: C.white },
  groupTitle: { paddingTop: 12, paddingBottom: 2 },
  bullet: { width: 5, height: 5, backgroundColor: CONTROL.inactiveThumb },
  guidance: { marginTop: "auto", paddingTop: 10 },
});
