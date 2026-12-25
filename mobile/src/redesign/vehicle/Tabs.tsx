/** Owner vehicle details shared between desktop panels and phone disclosures. */
import React from "react";
import { Image, Pressable, StyleSheet, Text, View } from "react-native";

import { valueLabel } from "@/src/features/vehicle/tuAnswer";
import { extrasText, isDetail, manualValet, type MarkedPanel } from "@/src/features/submit/options";
import { EstimateTag } from "../InfoTip";
import type { DetailPhotos } from "./useDetailPhotos";
import { InspectionAudio } from "./InspectionAudio";
import { dayMonthTime, rand, reconRand } from "../format";
import { body, TYPE } from "../fonts";
import { Hatch } from "../Hatch";
import { NavIcon } from "../NavIcon";
import { C } from "../tokens";
import { Row, Rows } from "../ui";
import { ds } from "./desktopStyles";
import { BodyPanels, captured } from "./BodyPanels";
import { ReconManagement } from "../recon/management/Entry";
import { countText, type SiteSummary } from "./useMarket";
import type { VehicleScreen } from "./useVehicleScreen";

const sand = [TYPE.textSm, { color: C.sand }];
export const LOGOS: Record<string, number> = {
  autotrader: require("@/assets/images/logos/autotrader.png"),
  webuycars: require("@/assets/images/logos/webuycars.png"),
  carscoza: require("@/assets/images/logos/carscoza.png"),
};

/** `.sitebtns`: a logo button per listings site; each opens the listings dialog for that site. */
export function SiteButtons({ sites, onOpen }: { sites: SiteSummary[]; onOpen: (s: SiteSummary) => void }) {
  return (
    <View role="group" aria-label="Live listings" style={{ gap: 8 }}>
      {sites.map((x) => (
        <Pressable key={x.site} onPress={() => onOpen(x)} testID={`market-${x.site}`} accessibilityRole="button"
          accessibilityLabel={`${x.label} listings`} style={({ hovered }: any) => [s.site, hovered && { borderColor: C.sand }]}>
          <Image source={LOGOS[x.site]} style={s.logo} resizeMode="cover" />
          <View style={{ flex: 1, minWidth: 0 }}>
            <Text style={[body(600), { fontSize: 16, lineHeight: 20, color: C.white }]}>{x.label}</Text>
            <Text style={sand}>{x.loading ? "Looking…" : x.count != null ? countText(x) : "Open the search"}</Text>
            {x.price != null ? <Text style={sand}>{`Median ${rand(x.price)}`}</Text> : null}
            {x.unstated ? (
              <Text style={sand} testID={`market-${x.site}-unstated`}>{`${x.unstated} of ${x.count} without every detail stated`}</Text>
            ) : null}
          </View>
          <NavIcon name="chevron" size={16} color={C.sand} />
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

export const reconCost = (items: { amount_zar?: unknown }[]) =>
  items.reduce((a, r) => a + (Number(r?.amount_zar) || 0), 0);

export function ReconTab({ items, condition, extras, panels, unseen, compact, panelsEditedAt, photoIds, photoSubId }: {
  items: any[]; condition?: string | null; extras: string;
  panels?: MarkedPanel[] | null; unseen?: boolean; compact?: boolean; panelsEditedAt?: string;
  photoIds?: string[]; photoSubId?: string;
}) {
  const total = reconCost(items);
  const long = (v: string) => <Text style={compact ? ds.rowValue : s.longValue}>{v || "—"}</Text>;
  // The desktop page's rows (`compact`) keep its sizes; the phone's rows keep theirs.
  const name = (v: string) => compact ? <Text style={ds.rowLabel}>{v}</Text> : v;
  const figure = (v: string) => compact ? <Text style={ds.rowValue}>{v}</Text> : v;
  const fitted = <Row compact={compact} label={name("Extras fitted")} value={long(extras)} testID="recon-extras" />;
  // The desktop page shows the whole condition in its own card (ConditionMap, #1543); its row stays only when there is none.
  const marked = compact && captured({ panels, unseen, editedAt: panelsEditedAt }) ? null
    : <BodyPanels valet={manualValet(items)} compact={compact} panels={panels} unseen={unseen} editedAt={panelsEditedAt}
      photoIds={photoIds} photoSubId={photoSubId} />;
  return (
    <Rows>
      {/* Left out (undefined) where the fact blocks above already show them (phone vehicle page, #1342). */}
      {condition !== undefined ? <Row compact={compact} label={name("Overall")} value={figure(condition || "—")} /> : null}
      {compact ? marked : fitted}
      {compact ? fitted : marked}
      {items.map((r, i) => {
        const area = r?.area || (r?.label !== r?.category && r?.label) || r?.description || "";
        return (
          <Row compact={compact} key={i} label={<Text style={[compact ? [ds.rowLabel, ds.rowName] : TYPE.textMd, { color: C.white, flexShrink: 1 }]}>{isDetail(r?.body_panel) ? area : r?.category || "Reconditioning"}{area && !isDetail(r?.body_panel) ? <Text style={[{ color: C.sand }, compact && body(400)]}>{` · ${area}`}</Text> : null}</Text>}
            value={figure(reconRand(Number(r?.amount_zar) || 0))} />
        );
      })}
      <Row compact={compact} label={compact ? <Text style={[ds.rowLabel, ds.rowName]}>Recon estimate</Text> : "Recon estimate"} value={figure(reconRand(total))} />
    </Rows>
  );
}

export function PhotosTab({ photos }: { photos: DetailPhotos }) {
  const { slots, vehicle, recon, openPhoto } = photos;
  return (
    <>
      {vehicle.length || !recon.length ? <View style={s.grid}>
        {slots.map(p => (
          <Pressable key={p.label} onPress={() => openPhoto(vehicle.indexOf(p))} disabled={!p.uri}
            accessibilityRole="button" accessibilityLabel={`Photo: ${p.label}`} style={s.photo}>
            {p.uri ? <Image source={{ uri: p.uri }} style={StyleSheet.absoluteFill} resizeMode="cover" />
              : <><Hatch /><Text style={[TYPE.textXs, { color: C.sand }]}>{p.label}</Text></>}
          </Pressable>
        ))}
      </View> : null}
      {recon.length ? <>
        <Text accessibilityRole="header" style={s.reconHeading}>Recon photos</Text>
        <View style={s.grid}>
          {recon.map((p, index) => (
            <Pressable key={index} onPress={() => openPhoto(vehicle.length + index)}
              accessibilityRole="button" accessibilityLabel={`Photo: ${p.label}`} style={s.reconTile}>
              <Image source={{ uri: p.uri }} style={s.reconImage} resizeMode="cover" />
              <Text style={[TYPE.textSm, { color: C.paper }]}>{p.label.replace(/^Recon · /, "")}</Text>
            </Pressable>
          ))}
        </View>
      </> : null}
    </>
  );
}

export type ReportRow = { key: string; badge: string; title: string; sub: string; cta: string; onPress?: () => void; disabled?: boolean; ready?: boolean };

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

/** The car whose condition photos this person may open: their own dealership's, or any for an admin. */
export const conditionPhotos = (x: VehicleScreen): string | undefined =>
  !x.v.isCoverMode && (x.v.isAdmin || x.v.isOwningDealer) ? x.sub?.id : undefined;

/** Condition & recon on the vehicle page. No edit buttons (owner, 18 Dec 2026, #1330); a car loaded as "Vehicle unseen" shows
 *  only "Subject to View". Both pages show the service history with the car's facts, so it is not repeated here (#1342, #1530);
 *  `noFacts`, on the phone, leaves the condition word to those facts too. */
export function VehicleRecon({ x, compact, noFacts }: { x: VehicleScreen; compact?: boolean; noFacts?: boolean }) {
  const photoSubId = conditionPhotos(x);
  const edited = photoSubId && x.sub?.condition_edited_at && !x.sub.unseen;
  return <>
    {edited ? <Text style={[s.editNote, compact && ds.small]}>{`Updated ${dayMonthTime(x.sub.condition_edited_at)}`}</Text> : null}
    {x.sub?.unseen ? <Text style={s.unseen} testID="recon-unseen">Subject to View</Text> : (
      <ReconTab compact={compact} items={x.sub?.reconditioning_items || []} condition={noFacts ? undefined : x.condition} extras={extrasText(x.sub)}
        panels={x.sub?.marked_panels} panelsEditedAt={x.sub?.body_panels_edited_at}
        photoIds={x.sub?.panel_photo_ids} photoSubId={photoSubId} />
    )}
    {photoSubId && x.v.isOwningDealer && x.sub.inspection_recordings?.length ?
      <InspectionAudio vehicle={photoSubId} clips={x.sub.inspection_recordings} /> : null}
    {photoSubId && x.v.isOwningDealer && !x.sub.unseen && x.sub.deal?.done === true && x.sub.reconditioning_items?.length
      ? <ReconManagement vehicle={x.sub} /> : null}
  </>;
}

const s = StyleSheet.create({
  editNote: { ...TYPE.textSm, color: C.sand },
  unseen: { ...body(700), fontSize: 16, lineHeight: 24, color: C.white, paddingVertical: 14 },
  fig: { ...body(700), fontSize: 16, lineHeight: 24, color: C.white, fontVariant: ["tabular-nums"] },
  longValue: { ...body(700), fontSize: 16, lineHeight: 24, color: C.white, flexShrink: 1, textAlign: "right" },
  site: { flexDirection: "row", alignItems: "center", gap: 12, paddingVertical: 10, paddingHorizontal: 12, borderWidth: 1, borderColor: C.mist, borderRadius: 12, backgroundColor: C.void },
  logo: { width: 36, height: 36, borderRadius: 8, backgroundColor: C.white },
  reconHeading: { ...body(600), fontSize: 15, color: C.white, marginTop: 8 },
  reconTile: { width: "48%", gap: 5 },
  reconImage: { width: "100%", aspectRatio: 4 / 3, borderRadius: 10, backgroundColor: C.slate },
  grid: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
  photo: { width: "48%", flexGrow: 1, aspectRatio: 4 / 3, borderRadius: 10, overflow: "hidden", justifyContent: "flex-end", padding: 8, backgroundColor: C.slate },
});
