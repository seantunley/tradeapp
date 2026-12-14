/**
 * My car's tabs (Car Feed #479, app.js vCar `tabBody`): Market (TransUnion values and the live-listing logo buttons),
 * Condition & recon, Photos (phone only), VIN reports and Offer history, each a list on mist hairlines.
 */
import React, { useState } from "react";
import { Image, Pressable, StyleSheet, Text, View } from "react-native";

import { valueLabel } from "@/src/features/vehicle/tuAnswer";
import { extrasText, isDetail, manualValet, type MarkedPanel } from "@/src/features/submit/options";
import { EstimateTag } from "../InfoTip";
import { PHOTO_ORDER } from "@/src/types/vehicle";
import { resolvePhoto } from "@/src/utils/vehicle-detail";
import { dayMonthTime, rand, reconRand } from "../format";
import { body, TYPE } from "../fonts";
import { Hatch } from "../Hatch";
import { NavIcon } from "../NavIcon";
import { PhotoName } from "../PhotoStage";
import { C } from "../tokens";
import { Btn, Row, Rows } from "../ui";
import { BodyPanels } from "./BodyPanels";
import { EditConditionSheet } from "./ConditionEditor";
import { countText, type SiteSummary } from "./useMarket";
import type { VehicleScreen } from "./useVehicleScreen";
import type { ConditionOwner } from "./useConditionEdit";

export type TabKey = "market" | "recon" | "photos" | "reports" | "history";
const ALL: { key: TabKey; label: string }[] = [
  { key: "market", label: "Market" }, { key: "recon", label: "Condition & recon" }, { key: "photos", label: "Photos" },
  { key: "reports", label: "VIN reports" }, { key: "history", label: "Offer history" },
];
/** Desktop shows the photos from the header's thumbnail, so it has no Photos tab. */
export const tabsFor = (desk: boolean) => (desk ? ALL.filter((t) => t.key !== "photos") : ALL);

const sand = [TYPE.textSm, { color: C.sand }];
const LOGOS: Record<string, number> = {
  autotrader: require("@/assets/images/logos/autotrader.png"),
  webuycars: require("@/assets/images/logos/webuycars.png"),
  carscoza: require("@/assets/images/logos/carscoza.png"),
};

/** `.sitebtns`: a logo button per listings site; each opens the listings dialog for that site. `flat`: ruled rows with no
 *  boxes, for the Give cover vehicle page on a computer (#877). */
export function SiteButtons({ sites, onOpen, compact, flat }: { sites: SiteSummary[]; onOpen: (s: SiteSummary) => void; compact?: boolean; flat?: boolean }) {
  return (
    <View role="group" aria-label="Live listings" style={flat ? { flexGrow: 1 } : { gap: 8 }}>
      {sites.map((x, i) => (
        <Pressable key={x.site} onPress={() => onOpen(x)} testID={`market-${x.site}`} accessibilityRole="button"
          accessibilityLabel={`${x.label} listings`} style={({ hovered }: any) => [s.site, compact && s.siteCompact, flat && s.siteFlat, flat && i > 0 && { borderTopWidth: 1 },
            hovered && (flat ? { backgroundColor: C.slate } : { borderColor: C.sand })]}>
          <Image source={LOGOS[x.site]} style={[s.logo, compact && s.logoCompact]} resizeMode="cover" />
          <View style={{ flex: 1, minWidth: 0 }}>
            <Text style={[body(600), { fontSize: compact ? 14 : 16, lineHeight: 20, color: C.white }]}>{x.label}</Text>
            <Text style={sand}>{x.loading ? "Looking…" : x.count != null ? countText(x) : "Open the search"}</Text>
            {x.price != null ? <Text style={sand}>{`Median ${rand(x.price)}`}</Text> : null}
            {x.unstated ? (
              <Text style={sand} testID={`market-${x.site}-unstated`}>{`${x.unstated} of ${x.count} without every detail stated`}</Text>
            ) : null}
          </View>
          <NavIcon name="chevron" size={compact ? 14 : 16} color={C.sand} />
        </Pressable>
      ))}
    </View>
  );
}

export function MarketTab({ trade, retail, note, previous, estimate, answered, sites, onOpen }: {
  trade: number | null; retail?: number | null; sites: SiteSummary[]; onOpen: (s: SiteSummary) => void;
  // TransUnion's latest answer had no price: its note, and the older price labelled as such (#571)
  note?: string | null; previous?: string | null;
  // trade and retail are the estimate by M&M code, year and model, not TransUnion's (#704)
  estimate?: boolean; answered?: boolean;
}) {
  return (
    <View>
      {estimate ? (
        <>
          <View style={{ marginBottom: 8, zIndex: 2 }}><EstimateTag answered={answered} /></View>
          <Rows>
            <Row label={valueLabel("trade", true)} value={<Text testID="market-estimate-trade" style={s.fig}>{rand(trade)}</Text>} />
            <Row label={valueLabel("retail", true)} value={<Text style={s.fig}>{rand(retail ?? null)}</Text>} />
          </Rows>
        </>
      ) : (
        <Rows>
          <Row label="TransUnion trade" value={<Text testID="market-tu-trade" style={s.fig}>{rand(trade)}</Text>} />
          <Row label="TransUnion retail" value={<Text style={s.fig}>{rand(retail ?? null)}</Text>} />
        </Rows>
      )}
      {note && !estimate ? <Text style={[sand, { marginTop: 8 }]} testID="market-tu-note">{note}</Text> : null}
      {previous ? <Text style={[sand, { marginTop: 4 }]} testID="market-tu-previous">{previous}</Text> : null}
      <Text style={[sand, { marginTop: 16, marginBottom: 8 }]}>Live listings</Text>
      <SiteButtons sites={sites} onOpen={onOpen} />
    </View>
  );
}

export function ReconTab({ items, condition, service, extras, panels, unseen, compact, owner, panelsEditedAt, photoIds, photoSubId }: {
  items: any[]; condition: string | null; service: string | null; extras: string;
  panels?: MarkedPanel[] | null; unseen?: boolean; compact?: boolean; owner?: ConditionOwner; panelsEditedAt?: string;
  photoIds?: string[]; photoSubId?: string;
}) {
  const total = items.reduce((a, r) => a + (Number(r?.amount_zar) || 0), 0);
  const long = (v: string) => <Text style={[s.longValue, compact && s.compactText]}>{v || "—"}</Text>;
  return (
    <Rows>
      <Row compact={compact} label="Overall" value={condition || "—"} />
      <Row compact={compact} label="Service history" value={service || "—"} />
      {!compact || (extras && extras !== "—") ? <Row compact={compact} label="Extras fitted" value={long(extras)} testID="recon-extras" /> : null}
      <BodyPanels valet={manualValet(items)} compact={compact} panels={panels} unseen={unseen} owner={owner} editedAt={panelsEditedAt}
        photoIds={photoIds} photoSubId={photoSubId} />
      {items.map((r, i) => {
        const area = r?.area || (r?.label !== r?.category && r?.label) || r?.description || "";
        return (
          <Row compact={compact} key={i} label={<Text style={[compact ? TYPE.textSm : TYPE.textMd, { color: C.white, flexShrink: 1 }]}>{isDetail(r?.body_panel) ? area : r?.category || "Reconditioning"}{area && !isDetail(r?.body_panel) ? <Text style={{ color: C.sand }}>{` · ${area}`}</Text> : null}</Text>}
            value={reconRand(Number(r?.amount_zar) || 0)} />
        );
      })}
      <Row compact={compact} label="Recon estimate" value={reconRand(total)} />
    </Rows>
  );
}

export function PhotosTab({ photos, onOpen }: { photos: Record<string, string> | null; onOpen: (uri: string) => void }) {
  return (
    <View style={s.grid}>
      {PHOTO_ORDER.map((p) => {
        const uri = resolvePhoto(photos, p.key, p.fallback);
        return (
          <Pressable key={p.key} onPress={() => uri && onOpen(uri)} disabled={!uri} accessibilityRole="button" accessibilityLabel={`Photo: ${p.label}`} style={s.photo}>
            {uri ? <Image source={{ uri }} style={StyleSheet.absoluteFill} resizeMode="cover" /> : <Hatch />}
            {uri ? <PhotoName name={p.label} /> : <Text style={[TYPE.textXs, { color: C.sand }]}>{p.label}</Text>}
          </Pressable>
        );
      })}
    </View>
  );
}

export type ReportRow = { key: string; badge: string; title: string; sub: string; cta: string; onPress?: () => void; disabled?: boolean };

export function ReportsTab({ rows, compact }: { rows: ReportRow[]; compact?: boolean }) {
  return (
    <Rows>
      {rows.map((r) => (
        <Row compact={compact} key={r.key}>
          <View style={{ flex: 1, minWidth: 0 }}>
            <Text style={[s.fig, compact && s.compactText]}>{r.title}</Text>
            <Text style={compact ? s.reportCaption : sand}>{r.sub}</Text>
          </View>
          <Btn small label={r.cta} onPress={r.onPress} disabled={r.disabled} testID={`report-${r.key}`} accessibilityLabel={`${r.cta}: ${r.title}`} />
        </Row>
      ))}
    </Rows>
  );
}

export function HistoryTab({ history }: { history: any[] }) {
  if (!history.length) return <Text style={[sand, { paddingVertical: 14 }]}>No reference figure history yet.</Text>;
  return (
    <Rows>
      {history.map((h, i) => (
        <Row key={i}>
          <View style={{ flex: 1, minWidth: 0 }}>
            <Text style={[body(700), { fontSize: 16, lineHeight: 24, color: C.white }]}>{h.comment || (h.action === "offer" ? "Initial offer" : "Price updated")}</Text>
            <Text style={sand}>{h.at ? dayMonthTime(h.at) : "—"}</Text>
          </View>
          {h.new_price != null ? <Text style={s.fig}>{rand(h.new_price)}</Text> : null}
        </Row>
      ))}
    </Rows>
  );
}

export function VehicleRecon({ x, compact, heading }: { x: VehicleScreen; compact?: boolean; heading?: React.ReactNode }) {
  const [editing, setEditing] = useState(false);
  const photoSubId = !x.v.isCoverMode && (x.v.isAdmin || x.v.isOwningDealer) ? x.sub?.id : undefined;
  const owner = photoSubId && !x.sub.retracted ? {
    id: photoSubId, setSub: x.v.setSub, admin: x.v.isAdmin,
    onCancelled: (ids: string[]) => {
      // Remove old prices from the buyer picker immediately, even if the refresh fails.
      const cancelled = new Set(ids);
      x.v.setCoverOffers((rows: typeof x.covers) => rows.map(row =>
        cancelled.has(row.id) && (!row.status || row.status === "active") ? { ...row, status: "cancelled" } : row));
      void x.v.loadCoverOffers();
    },
  } : undefined;
  return <>
    {owner || heading ? <View style={s.reconActions}>
      {heading ?? <Text style={s.editNote}>{x.sub.condition_edited_at ? `Updated ${dayMonthTime(x.sub.condition_edited_at)}` : ""}</Text>}
      {owner ? <Btn small kind="graphite" icon="edit" label={heading ? "Edit" : "Edit condition & recon"} accessibilityLabel="Edit condition & recon" onPress={() => setEditing(true)} /> : null}
    </View> : null}
    {heading && owner && x.sub.condition_edited_at ? <Text style={s.editNote}>{`Updated ${dayMonthTime(x.sub.condition_edited_at)}`}</Text> : null}
    <ReconTab compact={compact} items={x.sub?.reconditioning_items || []} condition={x.condition}
      service={x.specs.find(sp => sp.k === "Service history")?.v ?? null} extras={extrasText(x.sub)}
      panels={x.sub?.marked_panels} unseen={x.sub?.unseen} owner={owner} panelsEditedAt={x.sub?.body_panels_edited_at}
      photoIds={x.sub?.panel_photo_ids} photoSubId={photoSubId} />
    {editing && owner ? <EditConditionSheet owner={owner} onClose={() => setEditing(false)} /> : null}
  </>;
}

/** The phone uses tabs to show the same vehicle information in a smaller space. */
export function TabBody({ x }: { x: VehicleScreen }) {
  if (x.tab === "market") return <MarketTab trade={x.tu.trade} retail={x.tu.retail} note={x.tu.note} previous={x.tu.previous} estimate={x.tu.estimate}
    answered={x.tu.answered} sites={x.market} onOpen={site => x.openListings(site.site)} />;
  if (x.tab === "recon") return <VehicleRecon x={x} />;
  if (x.tab === "reports") return <ReportsTab rows={x.reportRows} />;
  if (x.tab === "history") return <HistoryTab history={x.sub?.price_history || []} />;
  return null;
}

const s = StyleSheet.create({
  reconActions: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", flexWrap: "wrap", gap: 8 },
  editNote: { ...TYPE.textSm, color: C.sand },
  fig: { ...body(700), fontSize: 16, lineHeight: 24, color: C.white, fontVariant: ["tabular-nums"] },
  longValue: { ...body(700), fontSize: 16, lineHeight: 24, color: C.white, flexShrink: 1, textAlign: "right" },
  compactText: { fontSize: 14, lineHeight: 21 },
  reportCaption: { ...body(400), fontSize: 12, lineHeight: 16, color: C.sand },
  site: { flexDirection: "row", alignItems: "center", gap: 12, paddingVertical: 10, paddingHorizontal: 12, borderWidth: 1, borderColor: C.mist, borderRadius: 12, backgroundColor: C.void },
  siteCompact: { gap: 6, paddingVertical: 6, paddingHorizontal: 7, borderRadius: 8 },
  siteFlat: { flexGrow: 1, gap: 9, paddingVertical: 6, paddingHorizontal: 0, borderWidth: 0, borderRadius: 0, backgroundColor: C.ink },
  logo: { width: 36, height: 36, borderRadius: 8, backgroundColor: C.white },
  logoCompact: { width: 26, height: 26, borderRadius: 6 },
  grid: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
  photo: { width: "48%", flexGrow: 1, aspectRatio: 4 / 3, borderRadius: 10, overflow: "hidden", justifyContent: "flex-end", padding: 8, backgroundColor: C.slate },
});
