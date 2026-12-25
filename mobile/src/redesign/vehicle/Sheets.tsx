/**
 * The car pages' dialogs in the Car Feed design (#621), each the app's own content in the design system's Sheet:
 * - Photos (app.js photosSheet): every photo with its label.
 * - Live listings (app.js siteSheet): the site's adverts for this car, with the app's match, year, trim and
 *   generation filters and figures (LiveListingsResults), one site at a time.
 * - A VIN report (app.js reportSheet): its result (ReportResultBody) and "Open the full report PDF".
 * - Ordering a report (app.js confirmSheet): what is ordered, for which VIN.
 * The content is the same components the classic pop-ups used, in the Car Feed's type and colour.
 */
import { OWNERSHIP_NOTICE } from "@/src/utils/ownershipSchedule";
import React from "react";
import { Image, StyleSheet, Text, View } from "react-native";

import type { CarouselPhoto } from "@/src/components/PhotoCarousel";
import { LiveListingsResults, type ListingsStyles } from "@/src/components/vehicle/LiveListingsResults";
import ReportResultBody from "@/src/components/vehicle/ReportResultBody";
import { LISTING_ORDER, SITE_META, type ListingsSite } from "@/src/features/vehicle/liveListingsNames";
import type { CartrustReport } from "@/src/features/vehicle/vehicleTypes";
import type { OwnCar } from "./CarPlace";
import { body, heading, mono, TYPE } from "../fonts";
import { Sheet } from "../Sheet";
import { C, useDesk } from "../tokens";
import { Btn, Chip, Chips, Row, Rows } from "../ui";
import { CARTRUST, reportLines } from "../vin/model";

const sand = [TYPE.textSm, { color: C.sand }];
/** The Car Feed palette under the names the shared report and listings content reads. */
export const FEED_COLORS = {
  text: C.white, textSecondary: C.sand, textDisabled: C.fog, primary: C.white, onPrimary: C.void, warning: C.amber,
  success: C.green, danger: C.red, border: C.mist, borderLight: C.mist, card: C.void, paper: C.ink, bg: C.void, neon: C.white,
};

/** app.js photosSheet: each photo with its label. */
export function PhotosSheet({ open, title, photos, onClose }: { open: boolean; title: string; photos: CarouselPhoto[]; onClose: () => void }) {
  return (
    <Sheet open={open} onClose={onClose} title="Photos" testID="photos-sheet" accent={C.sky} icon="gallery" actions={<Btn block kind="graphite" label="Close" onPress={onClose} />}>
      <View style={{ gap: 12 }}>
        <Text style={sand}>{title}</Text>
        <View style={s.pgrid}>
          {photos.map((p, i) => (
            <View key={`${p.uri}-${i}`} style={[s.fig, { width: "48%" }]}>
              <View style={s.pic}><Image source={{ uri: p.uri }} style={StyleSheet.absoluteFill} resizeMode="cover" accessibilityLabel={p.label} /></View>
              <Text style={[TYPE.textXs, body(400), { color: C.sand }]}>{p.label}</Text>
            </View>
          ))}
        </View>
      </View>
    </Sheet>
  );
}

/** app.js siteSheet: one site's adverts for this car, with the app's filters and figures. */
export function ListingsSheet({ open, site, onSite, onClose, sub, ownCar }: {
  open: boolean; site: ListingsSite; onSite: (s: ListingsSite) => void; onClose: () => void; sub: any;
  /** Only on the dealership's own car: it gets its place on the list (#1532). */
  ownCar?: OwnCar | null;
}) {
  const desk = useDesk();
  const yf = sub?.variant_manufacture_range?.min ?? null, yt = sub?.variant_manufacture_range?.max ?? null;
  const carYear = sub?.year_of_production ?? sub?.year ?? null;
  return (
    <Sheet open={open} onClose={onClose} title={SITE_META[site]?.label ?? "Live listings"} width={920} testID="listings-sheet" accent={C.sky} icon="link"
      actions={<Btn block label="Close" onPress={onClose} />}>
      <View style={{ gap: 14 }}>
        <View role="group" aria-label="Listing site">
          <Chips>{LISTING_ORDER.map((k) => <Chip key={k} label={SITE_META[k].label} on={k === site} onPress={() => onSite(k)} testID={`listings-site-${k}`} />)}</Chips>
        </View>
        {open ? (
          <LiveListingsResults key={site} site={site} make={sub?.make_name} model={sub?.model_name} derivative={sub?.derivative_name}
            fuel={sub?.fuel_type} transmission={sub?.transmission}
            // the derivative's production years when known, as the classic pop-up searched (the same cached search)
            year={yf && yt ? yf : (carYear ?? yf)} yearTo={yf && yt ? yt : null} carYear={carYear}
            submissionId={sub?.id} ownCar={ownCar} colors={FEED_COLORS} wide={desk} skin={{ styles: listingsStyles }} />
        ) : null}
      </View>
    </Sheet>
  );
}

/** app.js reportSheet: a VIN report's result, and its full PDF. */
export function ReportSheet({ report, car, vin, onClose, onOpenPdf }: {
  report: { type: string; name?: string; status?: string; result_data?: any } | null; car: string; vin?: string | null;
  onClose: () => void; onOpenPdf: (type: string) => void;
}) {
  return (
    <Sheet open={!!report} onClose={onClose} title={report?.name || "Report"} testID="report-sheet" accent={C.sky} icon="vinReports"
      actions={<>
        {report?.status === "delivered" ? <Btn block kind="info" icon="eye" label="Open the full report PDF" onPress={() => report && onOpenPdf(report.type)} testID="open-report-pdf" /> : null}
        <Btn block label="Close" onPress={onClose} testID="close-report-viewer" />
      </>}>
      <View style={{ gap: 12 }}>
        <Text style={sand}>{[car, vin].filter(Boolean).join(" · ")}</Text>
        {report?.result_data ? <ReportResultBody data={report.result_data} skin={{ colors: FEED_COLORS, styles: reportStyles }} />
          : <Text style={sand}>This report was ordered but its result isn&apos;t attached yet.</Text>}
      </View>
    </Sheet>
  );
}

export function OwnershipHistorySheet({ report, car, vin, onClose }: {
  report: CartrustReport | null; car: string; vin?: string | null; onClose: () => void;
}) {
  const desk = useDesk();
  const { blocks, notes } = reportLines({ report_type: CARTRUST, result_data: report });
  return (
    <Sheet open onClose={onClose} title="Ownership history" testID="ownership-history-sheet" accent={C.sky} icon="vinReports"
      actions={<Btn block label="Close" onPress={onClose} testID="close-ownership-history" />}>
      <View style={{ gap: 12 }}>
        <Text style={sand}>{[car, vin].filter(Boolean).join(desk ? " · " : "\n")}</Text>
        {blocks.map((block, i) => (
          <Rows key={i}>{block.rows.map(([label, value], j) => desk ? (
            <Row key={j} label={label} value={<Text style={reportStyles.reportRowValue}>{value}</Text>} />
          ) : (
            <View key={j} style={s.historyEntry}>
              <Text style={sand}>{label}</Text>
              <Text style={[reportStyles.reportRowValue, s.historyValue]}>{value}</Text>
            </View>
          ))}</Rows>
        ))}
        {notes.map(note => <Text key={note} style={sand}>{note}</Text>)}
      </View>
    </Sheet>
  );
}

/** app.js confirmSheet for an order: what is ordered and for which VIN. */
export function OrderReportSheet({ report, vin, ordering, onCancel, onConfirm }: {
  report: { type: string; name?: string } | null; vin?: string | null; ordering: boolean; onCancel: () => void; onConfirm: () => void;
}) {
  return (
    <Sheet open={!!report} onClose={() => (ordering ? null : onCancel())} title="Order report" testID="order-report-sheet" accent={C.amber} icon="vinReports"
      actions={<>
        <Btn block kind="warning" label={ordering ? "Ordering…" : "Order report"} onPress={onConfirm} disabled={ordering} testID="confirm-report-order" />
        <Btn block label="Cancel" onPress={onCancel} disabled={ordering} testID="cancel-report-order" />
      </>}>
      <View style={{ gap: 6 }}>
        <Text style={[body(700), { fontSize: 16, lineHeight: 24, color: C.white }]}>{report?.name}</Text>
        <Text style={sand}>{`The report will be run against VIN ${vin || "—"}.`}</Text>
        {report?.type === CARTRUST ? <Text style={sand}>{OWNERSHIP_NOTICE}</Text> : null}
      </View>
    </Sheet>
  );
}

const t14 = { ...body(400), fontSize: 14, lineHeight: 21 };
/** ReportResultBody's style keys in the Car Feed look (`.rows`, sand keys, white values, mist hairlines). */
export const reportStyles = StyleSheet.create({
  reportSectionHeader: { ...heading(600), fontSize: 16, lineHeight: 20, color: C.white, marginTop: 14, marginBottom: 4 },
  reportRowLabel: { ...t14, color: C.sand, flex: 1 },
  reportRowValue: { ...body(600), fontSize: 14, lineHeight: 21, color: C.white, flexShrink: 1, textAlign: "right" },
  reportRow: { flexDirection: "row", justifyContent: "space-between", gap: 14, paddingVertical: 8, borderBottomWidth: 1, borderBottomColor: C.mist },
  viewReportBody: { ...t14, color: C.sand },
  reportBullet: { ...t14, color: C.white, paddingVertical: 3 },
  damageChip: { flexDirection: "row", alignItems: "center", gap: 3, backgroundColor: C.red, paddingHorizontal: 8, paddingVertical: 2, borderRadius: 999 },
  damageChipGlass: { backgroundColor: C.amber },
  damageChipText: { ...body(600), fontSize: 11, color: C.void },
  damageRow: { flexDirection: "row", flexWrap: "wrap", gap: 6, marginTop: 4, marginBottom: 4 },
  claimCard: { borderWidth: 1, borderColor: C.mist, borderRadius: 12, padding: 12, marginTop: 8, backgroundColor: C.void },
  claimHead: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", marginBottom: 4 },
  claimDate: { ...heading(600), fontSize: 16, color: C.white },
  claimCountry: { ...body(600), fontSize: 12, color: C.sand },
  claimVehicle: { ...t14, color: C.white, marginBottom: 2 },
  claimMeta: { ...body(400), fontSize: 12, lineHeight: 18, color: C.sand, marginBottom: 6 },
  claimId: { ...mono, fontSize: 12, color: C.fog, marginTop: 4 },
  kredoClean: { flexDirection: "row", alignItems: "center", gap: 10, borderWidth: 1, borderColor: C.mist, borderRadius: 12, padding: 12, backgroundColor: C.greenTint },
  kredoCleanTitle: { ...body(700), fontSize: 16, color: C.white },
  kredoCleanSub: { ...body(400), fontSize: 12, color: C.sand, marginTop: 2 },
  serviceHistoryRow: { borderTopWidth: 1, borderTopColor: C.mist, paddingVertical: 8, gap: 2 },
  serviceHistoryHeadRow: { flexDirection: "row", justifyContent: "space-between", alignItems: "baseline" },
  serviceHistoryDate: { ...body(700), fontSize: 14, color: C.white },
  serviceHistoryOdo: { ...body(400), fontSize: 13, color: C.sand, fontVariant: ["tabular-nums"] },
  serviceHistoryRepairer: { ...t14, color: C.white, marginTop: 2 },
  serviceHistoryMetaRow: { flexDirection: "row", justifyContent: "space-between", alignItems: "flex-start", gap: 8 },
  serviceHistoryJob: { ...body(600), fontSize: 12, color: C.sand },
  serviceHistoryDetails: { ...body(400), fontSize: 12, color: C.sand, flex: 1, textAlign: "right" },
  bimmerOptionsList: { paddingTop: 10, borderTopWidth: 1, borderTopColor: C.mist, marginTop: 6 },
  bimmerOptionRow: { flexDirection: "row", alignItems: "center", gap: 10, paddingVertical: 7, borderBottomWidth: 1, borderBottomColor: C.mist },
  bimmerOptionRowBare: { flexDirection: "row", alignItems: "center", gap: 10, paddingVertical: 7, borderBottomWidth: 1, borderBottomColor: C.mist },
  bimmerOptionKindBadge: { paddingHorizontal: 8, paddingVertical: 2, borderRadius: 999, backgroundColor: C.mist },
  bimmerOptionKindText: { ...body(600), fontSize: 11, color: C.white },
  bimmerOptionCodeStrong: { ...mono, fontSize: 14, color: C.white },
  bimmerOptionDesc: { ...t14, color: C.white, flex: 1 },
  bimmerOptionDescMuted: { ...t14, color: C.sand, flex: 1 },
});

/** LiveListingsResults' style keys in the Car Feed look (`.lcards`: ink cards on mist, sand details, white figures). */
export const listingsStyles = (wide: boolean): ListingsStyles => {
  const photoW = wide ? 168 : 112;
  return StyleSheet.create({
    block: { gap: 12 },
    loading: { alignItems: "center", gap: 8, paddingVertical: 28 },
    header: { flexDirection: "row", alignItems: "center", gap: 12 },
    headerLogo: { width: 44, height: 44, borderRadius: 10, backgroundColor: C.white },
    filterLabel: { ...body(600), fontSize: 13, color: C.sand, alignSelf: "center", marginRight: 2 },
    viewOnSite: { flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 8, minHeight: 36, paddingHorizontal: 16, borderRadius: 999, borderWidth: 1.5, backgroundColor: "transparent", alignSelf: "flex-start" },
    viewOnSiteLogo: { width: 20, height: 20, borderRadius: 4, backgroundColor: C.white },
    viewOnSiteTxt: { ...body(600), fontSize: 14, color: C.white },
    heading: { ...heading(600), fontSize: wide ? 22 : 18, lineHeight: wide ? 26 : 22, color: C.white },
    sub: { ...body(400), fontSize: 13, color: C.sand, marginTop: 2 },
    sectionTitle: { ...heading(600), fontSize: 16, color: C.white, marginTop: 8 },
    note: { ...body(400), fontSize: 13, lineHeight: 19, color: C.sand },
    scopeRow: { flexDirection: "row", gap: 8, flexWrap: "wrap" },
    chip: { minHeight: 32, paddingHorizontal: 14, justifyContent: "center", borderRadius: 999, borderWidth: 1.5, borderColor: C.mist },
    chipActive: { borderColor: C.white, backgroundColor: C.white },
    chipTxt: { ...body(600), fontSize: 13, color: C.white },
    chipTxtActive: { color: C.void },
    priceBand: { flexDirection: "row", borderRadius: 14, borderWidth: 1, borderColor: C.mist, backgroundColor: C.void, paddingVertical: 14 },
    bandStat: { flex: 1, alignItems: "center", gap: 4 },
    bandLabel: { ...body(400), fontSize: 13, color: C.sand },
    bandValue: { ...heading(600), fontSize: wide ? 22 : 18, color: C.white },
    bandValueStrong: { fontSize: wide ? 28 : 22 },
    grid: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
    stat: { flexGrow: 1, flexBasis: wide ? "30%" : "45%", minWidth: 130, padding: 12, borderRadius: 12, borderWidth: 1, borderColor: C.mist, backgroundColor: C.void },
    statHead: { flexDirection: "row", alignItems: "center", gap: 5 },
    statLabel: { ...body(400), fontSize: 13, color: C.sand },
    statValue: { ...heading(600), fontSize: 18, color: C.white, marginTop: 3 },
    card: { flexDirection: "row", gap: 12, padding: 10, borderRadius: 12, borderWidth: 1, borderColor: C.mist, backgroundColor: C.void },
    photoWrap: { width: photoW, height: Math.round(photoW * 0.75), borderRadius: 8, overflow: "hidden", backgroundColor: C.slate, alignItems: "center", justifyContent: "center" },
    photo: { width: "100%", height: "100%" },
    badge: { position: "absolute", left: 6, bottom: 6, paddingHorizontal: 8, paddingVertical: 2, borderRadius: 999, backgroundColor: C.green, color: C.void, ...body(600), fontSize: 10 },
    badgeWider: { backgroundColor: C.amber },
    wider: { ...body(600), fontSize: 13, lineHeight: 19, color: C.amber },
    cardBody: { flex: 1, gap: 6, minWidth: 0 },
    cardTop: { flexDirection: wide ? "row" : "column", justifyContent: "space-between", gap: wide ? 12 : 2 },
    cardTitle: { flex: wide ? 1 : undefined, ...body(700), fontSize: 15, lineHeight: 21, color: C.white },
    cardPrice: { ...heading(600), fontSize: wide ? 22 : 18, color: C.white },
    specRow: { flexDirection: "row", flexWrap: "wrap", gap: 6 },
    spec: { ...body(400), fontSize: 12, color: C.sand, paddingHorizontal: 8, paddingVertical: 2, borderRadius: 999, borderWidth: 1, borderColor: C.mist, overflow: "hidden" },
    seller: { ...body(400), fontSize: 13, color: C.sand },
    noteLine: { ...body(400), fontSize: 13, color: C.white, fontStyle: "italic", opacity: 0.85 },
    siteLink: { flexDirection: "row", alignItems: "center", gap: 6, alignSelf: "flex-start", paddingVertical: 6 },
    siteLinkTxt: { ...body(600), fontSize: 14, color: C.white, textDecorationLine: "underline" },
  }) as unknown as ListingsStyles;
};

const s = StyleSheet.create({
  historyEntry: { gap: 4, paddingVertical: 10, minWidth: 0 },
  historyValue: { textAlign: "left", fontSize: 16, lineHeight: 23 },
  pgrid: { flexDirection: "row", flexWrap: "wrap", gap: 12 },
  fig: { gap: 6 },
  pic: { aspectRatio: 4 / 3, borderRadius: 10, overflow: "hidden", backgroundColor: C.slate },
});
