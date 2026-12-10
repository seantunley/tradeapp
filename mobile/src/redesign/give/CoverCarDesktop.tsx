import React, { useState } from "react";
import { StyleSheet, Text, useWindowDimensions, View } from "react-native";
import Barcode from "lucide-react-native/icons/barcode";
import CalendarDays from "lucide-react-native/icons/calendar-days";
import CarFront from "lucide-react-native/icons/car-front";
import Fuel from "lucide-react-native/icons/fuel";
import Gauge from "lucide-react-native/icons/gauge";
import Palette from "lucide-react-native/icons/palette";
import Settings2 from "lucide-react-native/icons/settings-2";

import { carValues, valueLabel } from "@/src/features/vehicle/tuAnswer";
import { dayMonth, km, rand } from "../format";
import { body, mono, TYPE } from "../fonts";
import { EstimateTag } from "../InfoTip";
import { NavIcon } from "../NavIcon";
import { Page } from "../Page";
import { ScrollRegion } from "../ScrollRegion";
import { C, radius } from "../tokens";
import { HeaderActions } from "../TopBar";
import { Back, Btn, Panel, Tag } from "../ui";
import { feedCountdown } from "../vehicle/desktopModel";
import { conditionLabel } from "../vehicle/model";
import type { SiteSummary } from "../vehicle/useMarket";
import { ConditionService, Listings, Recalls, Recon, Section } from "./DetailSections";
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
      <View style={s.stripRow}>
        <View style={s.valuation}>
          <Text style={s.label}>{v.trade != null && !v.estimate ? "TransUnion trade" : valueLabel("trade", v.estimate)}</Text>
          <Text style={s.value}>{rand(v.trade)}</Text>
        </View>
        <View style={[s.valuation, s.valuationDivider]}>
          <Text style={s.label}>{v.retail != null && !v.estimate ? "TransUnion retail" : valueLabel("retail", v.estimate)}</Text>
          <Text style={s.value}>{rand(v.retail)}</Text>
        </View>
      </View>
      {v.estimate ? <View testID="tu-strip-estimate"><EstimateTag answered={v.answered} /></View> : null}
      <View style={s.stripFooter}>
        <View style={s.stripNote}>
          {sub.tu_values_list_price != null ? (
            <View style={s.inline}>
              <Text style={s.label}>New list price</Text>
              <Text style={s.label}>{listPrice}</Text>
            </View>
          ) : null}
          {updated ? <Text style={s.label}>{updated}</Text> : null}
        </View>
        <Btn small icon="vinReports" label={`VIN-linked reports (${d.reports.length})`} onPress={onReports} style={s.button} testID="open-reports" />
      </View>
    </Panel>
  );
}

type VehicleFact = { Icon: typeof CarFront; label: string; value: string | number | null | undefined; code?: boolean };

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
    { Icon: CarFront, label: "Make / Model", value: [sub.make_name || sub.make, sub.model_name || sub.model, sub.derivative_name || sub.derivative].filter(Boolean).join(" ") },
    { Icon: CalendarDays, label: "Year", value: yearOf(sub) },
    { Icon: Barcode, label: "VIN", value: sub.vin, code: true },
    { Icon: Settings2, label: "M&M code", value: sub.tu_values_mm_code ?? sub.mm_code, code: true },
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
            <View key={i} style={[s.specColumn, i === 1 && s.specDivider]}>
              {rows.map(({ Icon, label, value, code }) => (
                <View key={label} style={s.fact}>
                  <Icon size={13} color={C.paper} aria-hidden />
                  <Text style={s.factLabel}>{label}</Text>
                  <Text style={[s.factValue, code && s.code]}>{value || "—"}</Text>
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

export function CoverCarDesktop({ d, title, now, market, onBack, onReports, queue, status, cover }: {
  d: CarDetail; title: string; now: number; market: SiteSummary[];
  onBack: () => void; onReports: () => void; queue: QueueNavigation | null;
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
      <View style={s.header}>
        <View style={s.headerLine}>
          <Back label="Back to Give cover" onPress={onBack} testID="cover-back" />
          <HeaderActions activity />
        </View>
        <Text accessibilityRole="header" style={s.title}>{title}</Text>
        <View style={s.headerLine}>
          <View style={s.metadata}>
            {metadata ? <Text style={s.metaText}>{metadata}</Text> : null}
            {condition ? <Tag label={condition} tone={condition === "Excellent" || condition === "Very good" ? "green" : "dim"} /> : null}
            {d.canPlace && d.feedUntil ? (
              <View style={s.feed}>
                <NavIcon name="clock" size={14} color={C.amber} />
                <Text style={s.feedText}>{feedCountdown(d.feedUntil, now)}</Text>
              </View>
            ) : null}
          </View>
          {queue ? (
            <View style={s.metadata} accessibilityLabel="Give cover queue">
              <Btn small icon="back" label="Previous" onPress={queue.previous} style={s.button} testID="cover-prev" />
              <Text style={s.label}>{queue.position}</Text>
              <Btn small icon="chevron" label="Next" onPress={queue.next} style={s.button} testID="cover-next" />
            </View>
          ) : null}
        </View>
      </View>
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
                <Listings sites={market} compact />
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
  page: { paddingTop: 14, gap: 14 },
  header: { gap: 6 },
  headerLine: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", justifyContent: "space-between", gap: 10 },
  metadata: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 10 },
  title: { ...body(700), color: C.white, fontSize: 29, lineHeight: 36 },
  metaText: { ...TYPE.textSm, color: C.paper },
  label: { ...TYPE.textXs, color: C.paper },
  value: { ...body(700), color: C.white, fontSize: 19, lineHeight: 24, fontVariant: ["tabular-nums"] },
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
  strip: { paddingHorizontal: 14, paddingVertical: 8, gap: 5 },
  stripRow: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 9 },
  stripFooter: { flexDirection: "row", alignItems: "center", flexWrap: "wrap", justifyContent: "space-between", gap: 6 },
  stripNote: { flex: 1, minWidth: 90, paddingHorizontal: 4 },
  inline: { flexDirection: "row", alignItems: "center", gap: 6 },
  valuation: { flex: 1, minWidth: 90, paddingHorizontal: 4 },
  valuationDivider: { borderLeftWidth: 1, borderColor: C.mist, paddingLeft: 12 },
  button: { borderRadius: 7 },
  coverPanel: { paddingHorizontal: 12, paddingVertical: 10, gap: 6, backgroundColor: C.slate },
  coverHeader: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", justifyContent: "space-between", gap: 6 },
  coverTitle: { ...body(700), fontSize: 20, lineHeight: 25, color: C.white },
  specs: { flexDirection: "row", alignItems: "stretch", gap: 10 },
  specColumn: { flex: 1, minWidth: 0, gap: 5 },
  specDivider: { borderLeftWidth: 1, borderColor: C.mist, paddingLeft: 10 },
  fact: { flexDirection: "row", alignItems: "flex-start", gap: 6 },
  factLabel: { ...body(400), color: C.paper, fontSize: 12, lineHeight: 17, flexShrink: 0 },
  factValue: { ...body(500), color: C.white, fontSize: 12, lineHeight: 17, flex: 1, minWidth: 0, textAlign: "right" },
  code: { ...mono, letterSpacing: 0.3 },
  mileage: { flex: 1.45, alignItems: "flex-start", paddingLeft: 15, gap: 4 },
  mileageTitle: { flexDirection: "row", alignItems: "center", gap: 6 },
  mileageLabel: { ...body(700), color: C.white, fontSize: 15, lineHeight: 20 },
  mileageValue: { ...body(700), color: C.white, fontSize: 31, lineHeight: 36, fontVariant: ["tabular-nums"] },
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
