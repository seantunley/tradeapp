import React, { useState } from "react";
import { Pressable, StyleSheet, Text, useWindowDimensions, View } from "react-native";
import Barcode from "lucide-react-native/icons/barcode";
import CalendarDays from "lucide-react-native/icons/calendar-days";
import CarFront from "lucide-react-native/icons/car-front";
import Fuel from "lucide-react-native/icons/fuel";
import Gauge from "lucide-react-native/icons/gauge";
import Palette from "lucide-react-native/icons/palette";
import Settings2 from "lucide-react-native/icons/settings-2";

import { carValues } from "@/src/features/vehicle/tuAnswer";
import { TransUnionWordmark } from "../DesktopValuation";
import { EstimateTag } from "../InfoTip";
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
      {v.estimate ? <View testID="spec-estimate"><EstimateTag answered={v.answered} wrap /></View>
        : v.trade != null || v.retail != null ? <TransUnionWordmark />
        : <Text style={s.label}>Reference figures unavailable</Text>}
      {updated ? <Text style={s.label}>{updated}</Text> : null}
      {sub.tu_values_list_price != null ? (
        <View style={s.inline}>
          <Text style={s.label}>New list price</Text>
          <Text style={s.listPrice}>{listPrice}</Text>
        </View>
      ) : null}
      <Btn small kind="graphite" icon="vinReports" label={`VIN reports (${d.reports.length})`} accessibilityLabel={`VIN-linked reports (${d.reports.length})`}
        onPress={onReports} style={[s.button, s.reportsButton]} textStyle={s.reportsLabel} testID="open-reports" />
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
          <Text style={[s.mileageBand, { color: mileageColors[scale.band], backgroundColor: `${mileageColors[scale.band]}1A` }]}>{BAND_LABELS[scale.band]} for its age</Text>
        </>
      ) : <Text style={s.label}>{sub.mileage == null ? "Mileage unavailable" : "Model year unavailable"}</Text>}
    </View>
  );
}

function VehicleDetails({ sub, now, stretch }: { sub: CarDetail["sub"]; now: number; stretch: boolean }) {
  const [expanded, setExpanded] = useState(false);
  const identities: VehicleFact[] = [
    { Icon: CarFront, label: "Plate", value: sub.license_number, plate: true },
    { Icon: Barcode, label: "VIN", value: sub.vin, code: true },
    { Icon: Settings2, label: "Engine no.", value: sub.engine_number, code: true },
  ];
  const specs: VehicleFact[] = [
    { Icon: Palette, label: "Colour", value: sub.colour },
    { Icon: Settings2, label: "Transmission", value: transOf(sub) },
    { Icon: Fuel, label: "Fuel", value: fuelOf(sub) },
    { Icon: CarFront, label: "Body type", value: sub.body_type },
    { Icon: CalendarDays, label: "Year", value: yearOf(sub) },
    { Icon: Settings2, label: "M&M code", value: sub.tu_values_mm_code ?? sub.mm_code },
    ...(expanded ? identities : []),
  ];
  return (
    <View style={stretch && s.grow}>
      <Section compact title="Vehicle details" testID="cover-vehicle-details">
        <View style={s.specs}>
          <View style={s.specColumn}>
            {specs.map(({ Icon, label, value, code, plate }) => (
              <View key={label} style={[s.fact, plate && s.plateFact]}>
                <Icon size={16} color={C.paper} aria-hidden />
                <Text style={s.factLabel}>{label}</Text>
                {plate && typeof value === "string" && value ? <Plate small text={value} style={s.factPlate} /> : (
                  <Text style={[s.factValue, code && s.code]}>{value || "—"}</Text>
                )}
              </View>
            ))}
            <Pressable testID="cover-identifiers" accessibilityRole="button" accessibilityState={{ expanded }}
              onPress={() => setExpanded(!expanded)} style={s.identifiers}>
              <NavIcon name="vinReports" size={17} color={C.paper} />
              <Text style={s.toggle}>{expanded ? "Hide identifiers" : "View identifiers"}</Text>
              <View style={expanded && { transform: [{ rotate: "180deg" }] }}><NavIcon name="down" size={18} color={C.green} /></View>
            </Pressable>
          </View>
          <MileageHeatmap sub={sub} now={now} />
        </View>
      </Section>
    </View>
  );
}

export function CoverCarDesktop({ d, title, now, market, onBack, fromDesk, onReports, onListings, onTrustReport, queue, status, cover }: {
  d: CarDetail; title: string; now: number; market: SiteSummary[];
  onBack: () => void; fromDesk: boolean; onReports: () => void; queue: QueueNavigation | null;
  onListings: (site: SiteSummary) => void;
  onTrustReport: () => void;
  status: React.ReactNode; cover: React.ReactNode;
}) {
  const { width } = useWindowDimensions();
  const stacked = width < 1280;
  const [photosOpen, setPhotosOpen] = useState(false);
  const sub = d.sub;
  const condition = conditionLabel(sub);
  const metadata = [sub.reference, sub.mileage != null ? km(sub.mileage) : null, sub.dealership_province].filter(Boolean).join("  ·  ");
  return (
    <Page fit testID="cover-car" style={s.page}>
      <VehicleDetailHeader modelInTitle testID="cover-vehicle-header" year={yearOf(sub)}
        make={sub.make_name} model={sub.model_name} derivative={sub.derivative_name}
        back={<Back compact label={fromDesk ? "Back to Trading desk" : "Back to Give cover"} onPress={onBack} testID="cover-back" />}
        report={<TrustReportButton simple certificate locked={!d.canDownloadCertificate} waiting={d.historyArriving} testID="open-trust-report" onPress={onTrustReport} />}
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
              <Text style={s.feedText}>{feedCountdown(d.feedUntil, now).replace(" left open for covers", " left")}</Text>
            </View>
          ) : null}
        </View>
      </VehicleDetailHeader>
      <ScrollRegion style={s.fill} contentContainerStyle={s.detailContent} testID="cover-detail-scroll">
        <View style={[s.columns, stacked && s.stacked]}>
          <View style={[s.column, { gap: 0 }, !stacked && s.galleryColumn]}>
            <View style={[s.gallery, !stacked && s.grow]} testID="cover-vehicle-gallery">
              <Gallery sub={sub} title={title} aspectRatio={stacked ? 2.25 : 1.7} fill={!stacked}
                preview={{ open: photosOpen, setOpen: setPhotosOpen, arrowsOnPhoto: true }} />
            </View>
            <ValuationStrip d={d} onReports={onReports} />
          </View>
          <View style={[s.column, !stacked && s.detailsColumn]}>
            <View style={s.columns} testID="cover-and-listings">
              <Panel style={[s.coverPanel, s.coverWidth]} testID="cover-panel">
                <View style={s.coverHeader}>
                  <Text accessibilityRole="header" style={s.coverTitle}>Your cover</Text>
                  {status}
                </View>
                {cover}
              </Panel>
              <View style={s.listingsWidth} testID="cover-live-listings">
                <Section title="Live listings" compact>
                  <SiteButtons sites={market} onOpen={onListings} flat />
                </Section>
              </View>
            </View>
            <VehicleDetails sub={sub} now={now} stretch={!stacked} />
          </View>
        </View>
        <View style={[s.columns, stacked && s.stacked]} testID="cover-condition-panels">
          <View style={!stacked && s.conditionColumn}><ConditionService sub={sub} compact /></View>
          <View style={!stacked && s.equalColumn}><Recon sub={sub} compact /></View>
          <View style={!stacked && s.equalColumn}><Recalls sub={sub} compact /></View>
        </View>
      </ScrollRegion>
    </Page>
  );
}

const s = StyleSheet.create({
  page: { paddingTop: 4, paddingHorizontal: 12, paddingBottom: 10, gap: 12 },
  metadata: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 10 },
  metaText: { ...TYPE.textSm, color: C.paper },
  label: { ...body(500), fontSize: 13, color: C.paper },
  feed: { flexDirection: "row", alignItems: "center", gap: 5, borderWidth: 1, borderColor: C.amber, borderRadius: radius.pill, paddingHorizontal: 9, paddingVertical: 3 },
  feedText: { ...body(600), fontSize: 14, color: C.amber },
  columns: { flexDirection: "row", alignItems: "stretch", gap: 12 },
  stacked: { flexDirection: "column" },
  column: { gap: 10, minWidth: 0 },
  galleryColumn: { flex: 2.08 },
  detailsColumn: { flex: 3 },
  listingsWidth: { flex: 1, minWidth: 230 },
  coverWidth: { flex: 1.38, minWidth: 324 },
  conditionColumn: { flex: 1.38, minWidth: 0 },
  equalColumn: { flex: 1, minWidth: 0 },
  fill: { flex: 1, minHeight: 0 },
  detailContent: { gap: 14, paddingBottom: 6 },
  grow: { flexGrow: 1 },
  gallery: { borderWidth: 1, borderBottomWidth: 0, borderColor: C.fog, borderTopLeftRadius: radius.block, borderTopRightRadius: radius.block, backgroundColor: C.ink, padding: 2 },
  strip: { flexDirection: "row", alignItems: "center", flexWrap: "wrap", justifyContent: "space-between", borderColor: C.fog,
    borderTopColor: C.mist, borderTopLeftRadius: 0, borderTopRightRadius: 0, paddingHorizontal: 12, paddingVertical: 4, gap: 8, overflow: "visible" },
  listPrice: { ...body(700), color: C.white, fontSize: 15 },
  reportsButton: { paddingHorizontal: 8, gap: 6 },
  reportsLabel: { fontSize: 13 },
  inline: { flexDirection: "row", alignItems: "center", gap: 6 },
  button: { borderRadius: 7, minHeight: 36 },
  nextButton: { flexDirection: "row-reverse" },
  coverPanel: { paddingHorizontal: 12, paddingVertical: 10, gap: 10, borderColor: C.fog, backgroundColor: C.ink },
  coverHeader: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", justifyContent: "space-between", gap: 6 },
  coverTitle: { ...body(700), fontSize: 22, lineHeight: 27, color: C.white },
  specs: { flexDirection: "row", alignItems: "stretch", gap: 10 },
  specColumn: { flex: 1, minWidth: 0, gap: 5 },
  identifiers: { flexDirection: "row", alignItems: "center", gap: 8, minHeight: 30, alignSelf: "flex-start" },
  toggle: { ...body(600), color: C.green, fontSize: 15 },
  specDivider: { borderLeftWidth: 1, borderColor: C.mist, paddingLeft: 10 },
  fact: { flexDirection: "row", alignItems: "flex-start", gap: 6 },
  plateFact: { alignItems: "center" },
  factPlate: { alignSelf: "center", marginLeft: "auto", flexShrink: 1 },
  factLabel: { ...body(400), color: C.paper, fontSize: 15, lineHeight: 20, flexShrink: 0 },
  factValue: { ...body(500), color: C.white, fontSize: 15, lineHeight: 20, flex: 1, minWidth: 0, textAlign: "right" },
  code: { ...mono, letterSpacing: 0.3 },
  mileage: { flex: 0.82, alignItems: "flex-start", paddingLeft: 20, gap: 10 },
  mileageTitle: { flexDirection: "row", alignItems: "center", gap: 6 },
  mileageLabel: { ...body(700), color: C.white, fontSize: 15, lineHeight: 20 },
  mileageValue: { ...body(700), color: C.white, fontSize: 27, lineHeight: 32, fontVariant: ["tabular-nums"] },
  mileageBand: { ...body(700), fontSize: 15, lineHeight: 20, paddingHorizontal: 9, paddingVertical: 5, borderRadius: 5, overflow: "hidden" },
  heatRail: { width: "100%", backgroundColor: "#0B0D10", paddingHorizontal: 4, borderWidth: 1, borderTopColor: "#101318",
    borderBottomColor: "#48515A", borderLeftColor: "#2A3038", borderRightColor: "#2A3038", borderRadius: 7 },
  heatScale: { flexDirection: "row", alignItems: "center", gap: 3, paddingVertical: 4 },
  heatCell: { flex: 1, height: 14, borderRadius: 4, borderBottomWidth: 2, borderBottomColor: "#00000055", overflow: "hidden" },
  heatHighlight: { height: 2, backgroundColor: "#FFFFFF55" },
  heatMarker: { position: "absolute", top: 1, width: 6, height: 20, backgroundColor: C.white,
    borderRadius: 3, borderWidth: 1, borderColor: "#474F54", transform: [{ translateX: -3 }] },
  heatDim: { opacity: 0.7 },
});
