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
import { C, radius } from "../tokens";
import { HeaderActions } from "../TopBar";
import { Back, Btn, Panel, Tag } from "../ui";
import { feedCountdown } from "../vehicle/desktopModel";
import { conditionLabel } from "../vehicle/model";
import type { SiteSummary } from "../vehicle/useMarket";
import { ConditionService, Listings, Recalls, Recon, Section } from "./DetailSections";
import { BAND_LABELS, bandOf, fuelOf, transOf, yearOf } from "./filters";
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

function VehicleDetails({ sub }: { sub: CarDetail["sub"] }) {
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
    <Section compact title="Vehicle details" testID="cover-vehicle-details">
      <View style={s.specs}>
        {[identities, specs].map((rows, i) => (
          <View key={i} style={[s.specColumn, i === 1 && s.specDivider]}>
            {rows.map(({ Icon, label, value, code }) => (
              <View key={label} style={s.fact}>
                <Icon size={15} color={C.paper} aria-hidden />
                <Text style={s.factLabel}>{label}</Text>
                <Text style={[s.factValue, code && s.code]}>{value || "—"}</Text>
              </View>
            ))}
          </View>
        ))}
      </View>
      <View style={s.mileage}>
        <Gauge size={20} color={C.paper} aria-hidden />
        <Text style={s.mileageLabel}>Mileage</Text>
        <Text style={s.value}>{km(sub.mileage)}</Text>
        {sub.mileage != null && yearOf(sub) ? <Tag label={BAND_LABELS[bandOf(sub)]} tone="dim" /> : null}
      </View>
    </Section>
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
    <Page testID="cover-car" style={s.page}>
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
      <View style={[s.columns, stacked && s.stacked]}>
        <View style={[s.column, !stacked && s.galleryColumn]}>
          <View style={s.gallery} testID="cover-vehicle-gallery">
            <Gallery sub={sub} title={title} aspectRatio={16 / 9} preview={{ open: photosOpen, setOpen: setPhotosOpen, arrowsOnPhoto: true }} />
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
          <VehicleDetails sub={sub} />
        </View>
      </View>
      <View style={[s.columns, stacked && s.stacked]} testID="cover-condition-panels">
        <View style={!stacked && s.equalColumn}><ConditionService sub={sub} compact /></View>
        <View style={!stacked && s.equalColumn}><Recon sub={sub} compact /></View>
        <View style={!stacked && s.equalColumn}><Recalls sub={sub} compact /></View>
      </View>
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
  specColumn: { flex: 1, minWidth: 0, gap: 7 },
  specDivider: { borderLeftWidth: 1, borderColor: C.mist, paddingLeft: 10 },
  fact: { flexDirection: "row", alignItems: "flex-start", gap: 6 },
  factLabel: { ...body(400), color: C.paper, fontSize: 13, lineHeight: 18, flex: 0.8, minWidth: 0 },
  factValue: { ...body(500), color: C.white, fontSize: 13, lineHeight: 18, flex: 1, minWidth: 0, textAlign: "right" },
  code: { ...mono, letterSpacing: 0.3 },
  mileage: { flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: 8, borderWidth: 1, borderColor: C.fog, borderRadius: 8, padding: 9, marginTop: 3 },
  mileageLabel: { ...TYPE.textSm, ...body(700), color: C.white, flex: 1 },
});
