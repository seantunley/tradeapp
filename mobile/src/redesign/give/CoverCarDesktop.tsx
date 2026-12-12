import React, { useState } from "react";
import { StyleSheet, Text, useWindowDimensions, View } from "react-native";
import Barcode from "lucide-react-native/icons/barcode";
import CalendarDays from "lucide-react-native/icons/calendar-days";
import Car from "lucide-react-native/icons/car";
import CarFront from "lucide-react-native/icons/car-front";
import Fuel from "lucide-react-native/icons/fuel";
import Gauge from "lucide-react-native/icons/gauge";
import Palette from "lucide-react-native/icons/palette";
import Settings2 from "lucide-react-native/icons/settings-2";

import { carValues } from "@/src/features/vehicle/tuAnswer";
import { DesktopValuation } from "../DesktopValuation";
import { dayMonth, km, rand } from "../format";
import { body, mono, TYPE } from "../fonts";
import { NavIcon } from "../NavIcon";
import { Page } from "../Page";
import { ScrollRegion } from "../ScrollRegion";
import { C, radius } from "../tokens";
import { TrustReportButton } from "../TrustReportButton";
import { VehicleDetailHeader } from "../VehicleDetailHeader";
import { Back, Btn, Panel, Plate, Tag } from "../ui";
import { feedCountdown } from "../vehicle/desktopModel";
import { conditionLabel } from "../vehicle/model";
import { SiteButtons } from "../vehicle/Tabs";
import type { SiteSummary } from "../vehicle/useMarket";
import { ConditionService, Recalls, Recon, Section } from "./DetailSections";
import { BAND_LABELS, fuelOf, mileageScale, transOf, yearOf } from "./filters";
import { Gallery } from "./OpenCar";
import type { CarDetail } from "./useCarDetail";

type QueueNavigation = { previous: () => void; next: () => void; position: string };

function ValuationStrip({ d, onReports }: { d: CarDetail; onReports: () => void }) {
  const sub = d.sub;
  const v = carValues(sub);
  const listPrice = rand(sub.tu_values_list_price);
  const updated = sub.tu_values_fetched_at ? `Updated ${dayMonth(sub.tu_values_fetched_at)}` : "";
  return (
    <Panel style={s.strip} testID="tu-strip">
      <DesktopValuation {...v} actions={
        <Btn small kind="graphite" icon="vinReports" label={`VIN reports (${d.reports.length})`} accessibilityLabel={`VIN-linked reports (${d.reports.length})`}
          onPress={onReports} style={[s.button, s.reportsButton]} textStyle={s.reportsLabel} testID="open-reports" />
      } />
      {sub.tu_values_list_price != null || updated ? (
        <View style={s.stripNote}>
          {sub.tu_values_list_price != null ? (
            <View style={s.inline}>
              <Text style={s.label}>New list price</Text>
              <Text style={s.label}>{listPrice}</Text>
            </View>
          ) : null}
          {updated ? <Text style={s.label}>{updated}</Text> : null}
        </View>
      ) : null}
    </Panel>
  );
}

type VehicleFact = { Icon: typeof CarFront; label: string; value: string | number | null | undefined; code?: boolean; plate?: boolean };

const mileageColors = [C.green, "#A9D97D", C.sand, C.amber, C.red];

function MileageHeatmap({ sub, now }: { sub: CarDetail["sub"]; now: number }) {
  const scale = mileageScale(sub, new Date(now));
  return (
    <View style={[s.specColumn, s.specDivider, s.mileage]} testID="cover-mileage-heatmap">
      <View style={s.mileageTitle}>
        <Gauge size={17} color={C.paper} aria-hidden />
        <Text style={s.mileageLabel}>Mileage</Text>
      </View>
      <Text style={s.mileageValue}>{km(sub.mileage)}</Text>
      {scale ? (
        <>
          <View style={s.heatRail} aria-hidden>
            <View style={s.heatScale}>
              {mileageColors.map((color, i) => (
                <View key={color} style={[s.heatCell, { backgroundColor: color }, scale.band !== i && s.heatDim]}>
                  <View style={s.heatHighlight} />
                </View>
              ))}
              <View style={[s.heatMarker, { left: `${Math.max(2, Math.min(98, scale.position * 100))}%` }]} />
            </View>
          </View>
          <View style={s.heatLabels} aria-hidden>
            <Text style={s.scaleLabel}>Low</Text><Text style={s.scaleLabel}>Average</Text><Text style={s.scaleLabel}>High</Text>
          </View>
          <Text style={[s.mileageBand, { color: mileageColors[scale.band], backgroundColor: `${mileageColors[scale.band]}1A` }]}>{BAND_LABELS[scale.band]} for its age</Text>
        </>
      ) : <Text style={s.label}>{sub.mileage == null ? "Mileage unavailable" : "Model year unavailable"}</Text>}
    </View>
  );
}

function VehicleDetails({ sub, now, stretch }: { sub: CarDetail["sub"]; now: number; stretch: boolean }) {
  const identities: VehicleFact[] = [
    { Icon: CarFront, label: "Make", value: sub.make_name || sub.make },
    { Icon: Car, label: "Model", value: sub.model_name || sub.model },
    { Icon: Settings2, label: "Derivative", value: sub.derivative_name || sub.derivative },
    { Icon: CalendarDays, label: "Year", value: yearOf(sub) },
    { Icon: CarFront, label: "Plate", value: sub.license_number, plate: true },
    { Icon: Settings2, label: "M&M code", value: sub.tu_values_mm_code ?? sub.mm_code, code: true },
    { Icon: Barcode, label: "VIN", value: sub.vin, code: true },
    { Icon: Settings2, label: "Engine no.", value: sub.engine_number, code: true },
  ];
  const specs: VehicleFact[] = [
    { Icon: Palette, label: "Colour", value: sub.colour },
    { Icon: Settings2, label: "Transmission", value: transOf(sub) },
    { Icon: Fuel, label: "Fuel", value: fuelOf(sub) },
    { Icon: CarFront, label: "Body type", value: sub.body_type },
  ];
  return (
    <View style={stretch && s.fill}>
      <Section compact title="Vehicle details" testID="cover-vehicle-details">
        <View style={s.specs}>
          {[identities, specs].map((rows, i) => (
            <View key={i} style={[s.specColumn, i === 0 ? s.identityColumn : [s.specDivider, s.equipmentColumn]]}>
              {rows.map(({ Icon, label, value, code, plate }) => (
                <View key={label} style={[s.fact, i === 1 && s.equipmentFact, plate && s.plateFact]}>
                  <Icon size={13} color={C.paper} aria-hidden />
                  <Text style={[s.factLabel, i === 1 && s.equipmentLabel]}>{label}</Text>
                  {plate && typeof value === "string" && value ? <Plate small text={value} style={s.factPlate} /> : (
                    <Text style={[s.factValue, i === 1 && s.equipmentValue, code && s.code]}>{value || "—"}</Text>
                  )}
                </View>
              ))}
            </View>
          ))}
          <MileageHeatmap sub={sub} now={now} />
        </View>
      </Section>
    </View>
  );
}

export function CoverCarDesktop({ d, title, now, market, onBack, onReports, onListings, onTrustReport, queue, status, cover }: {
  d: CarDetail; title: string; now: number; market: SiteSummary[];
  onBack: () => void; onReports: () => void; queue: QueueNavigation | null;
  onListings: (site: SiteSummary) => void;
  onTrustReport: () => void;
  status: React.ReactNode; cover: React.ReactNode;
}) {
  const { width } = useWindowDimensions();
  const stacked = width < 1120;
  const listingsBesideCover = width >= 1200;
  const [photosOpen, setPhotosOpen] = useState(false);
  const sub = d.sub;
  const condition = conditionLabel(sub);
  const metadata = [sub.reference, sub.mileage != null ? km(sub.mileage) : null, sub.dealership_province].filter(Boolean).join("  ·  ");
  return (
    <Page fit testID="cover-car" style={s.page}>
      <VehicleDetailHeader testID="cover-vehicle-header" year={yearOf(sub)}
        make={sub.make_name} model={sub.model_name} derivative={sub.derivative_name}
        back={<Back compact label="Back to Give cover" onPress={onBack} testID="cover-back" />}
        report={<TrustReportButton preview waiting={d.historyArriving} testID="open-trust-report" onPress={onTrustReport} />}
        actions={queue ? (
          <View style={s.metadata} accessibilityLabel="Give cover queue">
            <Btn small kind="graphite" icon="back" label="Previous" onPress={queue.previous} style={s.button} testID="cover-prev" />
            <Text style={s.label}>{queue.position}</Text>
            <Btn small kind="graphite" icon="chevron" label="Next" onPress={queue.next} style={[s.button, s.nextButton]} testID="cover-next" />
          </View>
        ) : null}>
        <View style={s.metadata}>
          {metadata ? <Text style={s.metaText}>{metadata}</Text> : null}
          {condition ? <Tag label={condition} tone={condition === "Excellent" || condition === "Very good" ? "green" : "dim"} /> : null}
          {d.canPlace && d.feedUntil ? (
            <View style={s.feed}>
              <NavIcon name="clock" size={14} color={C.amber} />
              <Text style={s.feedText}>{feedCountdown(d.feedUntil, now, "open-for-cover")}</Text>
            </View>
          ) : null}
        </View>
      </VehicleDetailHeader>
      <ScrollRegion style={s.fill} contentContainerStyle={s.detailContent} testID="cover-detail-scroll">
        <View style={[s.columns, stacked && s.stacked]}>
          <View style={[s.column, !stacked && s.galleryColumn]}>
            <View style={[s.gallery, !stacked && s.grow]} testID="cover-vehicle-gallery">
              <Gallery sub={sub} title={title} aspectRatio={2.25} fill={!stacked}
                preview={{ open: photosOpen, setOpen: setPhotosOpen, arrowsOnPhoto: true }} />
            </View>
            <ValuationStrip d={d} onReports={onReports} />
          </View>
          <View style={[s.column, !stacked && s.detailsColumn]}>
            <View style={[s.columns, !listingsBesideCover && s.stacked]} testID="cover-and-listings">
              <Panel style={[s.coverPanel, listingsBesideCover && s.coverWidth]} testID="cover-panel">
                <View style={s.coverHeader}>
                  <Text accessibilityRole="header" style={s.coverTitle}>Your cover</Text>
                  {status}
                </View>
                {cover}
              </Panel>
              <View style={listingsBesideCover && s.listingsWidth} testID="cover-live-listings">
                <Section title="Live listings" compact>
                  <SiteButtons sites={market} onOpen={onListings} compact />
                </Section>
              </View>
            </View>
            <VehicleDetails sub={sub} now={now} stretch={!stacked} />
          </View>
        </View>
        <View style={[s.columns, stacked && s.stacked]} testID="cover-condition-panels">
          <View style={!stacked && s.equalColumn}><ConditionService sub={sub} compact /></View>
          <View style={!stacked && s.equalColumn}><Recon sub={sub} compact /></View>
          <View style={!stacked && s.equalColumn}><Recalls sub={sub} compact /></View>
        </View>
      </ScrollRegion>
    </Page>
  );
}

const s = StyleSheet.create({
  page: { paddingTop: 12, gap: 12 },
  metadata: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 10 },
  metaText: { ...TYPE.textSm, color: C.paper },
  label: { ...TYPE.textXs, color: C.paper },
  feed: { flexDirection: "row", alignItems: "center", gap: 5, borderWidth: 1, borderColor: C.amber, borderRadius: radius.pill, paddingHorizontal: 9, paddingVertical: 3 },
  feedText: { ...TYPE.textXs, color: C.amber },
  columns: { flexDirection: "row", alignItems: "stretch", gap: 12 },
  stacked: { flexDirection: "column" },
  column: { gap: 10, minWidth: 0 },
  galleryColumn: { flex: 2 },
  detailsColumn: { flex: 3 },
  listingsWidth: { flex: 1, minWidth: 170 },
  coverWidth: { flex: 1.8, minWidth: 0 },
  equalColumn: { flex: 1, minWidth: 0 },
  fill: { flex: 1, minHeight: 0 },
  detailContent: { gap: 14, paddingBottom: 6 },
  grow: { flexGrow: 1 },
  gallery: { borderWidth: 1, borderColor: C.mist, borderRadius: radius.block, backgroundColor: C.ink, padding: 5 },
  strip: { paddingHorizontal: 14, paddingVertical: 8, gap: 5, overflow: "visible" },
  stripNote: { gap: 4, paddingHorizontal: 4 },
  reportsButton: { paddingHorizontal: 8, gap: 6 },
  reportsLabel: { fontSize: 13 },
  inline: { flexDirection: "row", alignItems: "center", gap: 6 },
  button: { borderRadius: 7 },
  nextButton: { flexDirection: "row-reverse" },
  coverPanel: { paddingHorizontal: 12, paddingVertical: 10, gap: 6, backgroundColor: C.slate },
  coverHeader: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", justifyContent: "space-between", gap: 6 },
  coverTitle: { ...body(700), fontSize: 20, lineHeight: 25, color: C.white },
  specs: { flexDirection: "row", alignItems: "stretch", gap: 10 },
  specColumn: { flex: 1, minWidth: 0, gap: 5 },
  identityColumn: { flex: 1.13 },
  equipmentColumn: { flex: 0.87 },
  specDivider: { borderLeftWidth: 1, borderColor: C.mist, paddingLeft: 10 },
  fact: { flexDirection: "row", alignItems: "flex-start", gap: 6 },
  equipmentFact: { flexWrap: "wrap", rowGap: 0 },
  plateFact: { alignItems: "center" },
  factPlate: { alignSelf: "center", marginLeft: "auto", flexShrink: 1 },
  factLabel: { ...body(400), color: C.paper, fontSize: 14, lineHeight: 19, flexShrink: 0 },
  factValue: { ...body(500), color: C.white, fontSize: 14, lineHeight: 19, flex: 1, minWidth: 0, textAlign: "right" },
  equipmentLabel: { flexShrink: 1 },
  equipmentValue: { flexBasis: 70, flexShrink: 0 },
  code: { ...mono, letterSpacing: 0.3 },
  mileage: { flex: 1.15, alignItems: "flex-start", paddingLeft: 12, gap: 4 },
  mileageTitle: { flexDirection: "row", alignItems: "center", gap: 6 },
  mileageLabel: { ...body(700), color: C.white, fontSize: 15, lineHeight: 20 },
  mileageValue: { ...body(700), color: C.white, fontSize: 27, lineHeight: 32, fontVariant: ["tabular-nums"] },
  mileageBand: { ...body(700), fontSize: 13, lineHeight: 19, paddingHorizontal: 7, paddingVertical: 2, borderRadius: 5, overflow: "hidden" },
  heatRail: { width: "100%", backgroundColor: "#0B0D10", paddingHorizontal: 4, borderWidth: 1, borderTopColor: "#101318",
    borderBottomColor: "#48515A", borderLeftColor: "#2A3038", borderRightColor: "#2A3038", borderRadius: 7 },
  heatScale: { flexDirection: "row", alignItems: "center", gap: 3, paddingVertical: 4 },
  heatCell: { flex: 1, height: 14, borderRadius: 4, borderBottomWidth: 2, borderBottomColor: "#00000055", overflow: "hidden" },
  heatHighlight: { height: 2, backgroundColor: "#FFFFFF55" },
  heatMarker: { position: "absolute", top: 1, width: 6, height: 20, backgroundColor: C.white,
    borderRadius: 3, borderWidth: 1, borderColor: "#474F54", transform: [{ translateX: -3 }] },
  heatDim: { opacity: 0.7 },
  heatLabels: { width: "100%", flexDirection: "row", justifyContent: "space-between" },
  scaleLabel: { ...TYPE.textXs, color: C.sand },
});
