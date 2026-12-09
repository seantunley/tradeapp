/**
 * My car's tabs (Car Feed #479, app.js vCar `tabBody`): Market (TransUnion values and the live-listing logo buttons),
 * Condition & recon, Photos (phone only), VIN reports and Offer history, each a list on mist hairlines.
 */
import React from "react";
import { Image, Pressable, StyleSheet, Text, View } from "react-native";

import { ESTIMATE_LINE, ESTIMATE_TAG, valueLabel } from "@/src/features/vehicle/tuAnswer";
import { PHOTO_ORDER } from "@/src/types/vehicle";
import { resolvePhoto } from "@/src/utils/vehicle-detail";
import { dayMonthTime, rand } from "../format";
import { body, TYPE } from "../fonts";
import { Hatch } from "../Hatch";
import { NavIcon } from "../NavIcon";
import { C } from "../tokens";
import { Btn, Row, Rows, Tag } from "../ui";
import { countText, type SiteSummary } from "./useMarket";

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

export function MarketTab({ trade, retail, note, previous, estimate, sites, onOpen }: {
  trade: number | null; retail?: number | null; sites: SiteSummary[]; onOpen: (s: SiteSummary) => void;
  // TransUnion's latest answer had no price: its note, and the older price labelled as such (#571)
  note?: string | null; previous?: string | null;
  // trade and retail are the estimate by M&M code, year and model, not TransUnion's (#704)
  estimate?: boolean;
}) {
  return (
    <View>
      {estimate ? (
        <>
          <View style={{ alignSelf: "flex-start", marginBottom: 8 }}><Tag label={ESTIMATE_TAG} tone="amber" /></View>
          <Rows>
            <Row label={valueLabel("trade", true)} value={<Text testID="market-estimate-trade" style={s.fig}>{rand(trade)}</Text>} />
            <Row label={valueLabel("retail", true)} value={<Text style={s.fig}>{rand(retail ?? null)}</Text>} />
          </Rows>
          <Text style={[sand, { marginTop: 8 }]} testID="market-estimate-note">{ESTIMATE_LINE}</Text>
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

export function ReconTab({ items, condition, service, extras, panels }: {
  items: any[]; condition: string | null; service: string | null; extras: string; panels: string;
}) {
  const total = items.reduce((a, r) => a + (Number(r?.amount_zar) || 0), 0);
  const long = (v: string) => <Text style={[body(700), { fontSize: 16, lineHeight: 24, color: C.white, flexShrink: 1, textAlign: "right" }]}>{v || "—"}</Text>;
  return (
    <Rows>
      <Row label="Overall" value={condition || "—"} />
      <Row label="Service history" value={service || "—"} />
      <Row label="Extras fitted" value={long(extras)} testID="recon-extras" />
      <Row label="Body panels" value={long(panels)} testID="recon-panels" />
      {items.map((r, i) => {
        const area = r?.area || (r?.label !== r?.category && r?.label) || r?.description || "";
        return (
          <Row key={i} label={<Text style={[TYPE.textMd, { color: C.white, flexShrink: 1 }]}>{r?.category || "Reconditioning"}{area ? <Text style={{ color: C.sand }}>{` · ${area}`}</Text> : null}</Text>}
            value={rand(Number(r?.amount_zar) || 0)} />
        );
      })}
      <Row label="Recon estimate" value={rand(total)} />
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
            {!uri ? <Text style={[TYPE.textXs, { color: C.sand }]}>{p.label}</Text> : null}
          </Pressable>
        );
      })}
    </View>
  );
}

export type ReportRow = { key: string; badge: string; title: string; sub: string; cta: string; onPress?: () => void; disabled?: boolean };

export function ReportsTab({ rows }: { rows: ReportRow[] }) {
  return (
    <Rows>
      {rows.map((r) => (
        <Row key={r.key}>
          <View style={{ flex: 1, minWidth: 0 }}>
            <Text style={[body(700), { fontSize: 16, lineHeight: 24, color: C.white }]}>{r.title}</Text>
            <Text style={sand}>{r.sub}</Text>
          </View>
          <Btn small label={r.cta} onPress={r.onPress} disabled={r.disabled} testID={`report-${r.key}`} accessibilityLabel={`${r.cta}: ${r.title}`} />
        </Row>
      ))}
    </Rows>
  );
}

export function HistoryTab({ history }: { history: any[] }) {
  if (!history.length) return <Text style={[sand, { paddingVertical: 14 }]}>No valuation history yet.</Text>;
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

const s = StyleSheet.create({
  fig: { ...body(700), fontSize: 16, lineHeight: 24, color: C.white, fontVariant: ["tabular-nums"] },
  site: { flexDirection: "row", alignItems: "center", gap: 12, paddingVertical: 10, paddingHorizontal: 12, borderWidth: 1, borderColor: C.mist, borderRadius: 12, backgroundColor: C.void },
  logo: { width: 36, height: 36, borderRadius: 8, backgroundColor: C.white },
  grid: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
  photo: { width: "48%", flexGrow: 1, aspectRatio: 4 / 3, borderRadius: 10, overflow: "hidden", justifyContent: "flex-end", padding: 8, backgroundColor: C.slate },
});
