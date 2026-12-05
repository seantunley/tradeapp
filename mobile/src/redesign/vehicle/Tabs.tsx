/** Vehicle detail tabs (desktop #1a): Market · Condition & recon · Photos · VIN reports · Offer history. */
import React from "react";
import { Image, Pressable, StyleSheet, Text, View } from "react-native";

import { PHOTO_ORDER } from "@/src/types/vehicle";
import { resolvePhoto } from "@/src/utils/vehicle-detail";
import { dayMonthTime, rand, randK } from "../format";
import { body, heading } from "../fonts";
import { Hatch } from "../Hatch";
import { useTokens } from "../tokens";
import { Btn, Card, Label } from "../ui";
import type { SiteSummary } from "./useMarket";

export type TabKey = "market" | "recon" | "photos" | "reports" | "history";
export const TABS: { key: TabKey; label: string }[] = [
  { key: "market", label: "Market" }, { key: "recon", label: "Condition & recon" }, { key: "photos", label: "Photos" },
  { key: "reports", label: "VIN reports" }, { key: "history", label: "Offer history" },
];

export function TabStrip({ value, onChange }: { value: TabKey; onChange: (k: TabKey) => void }) {
  const t = useTokens();
  return (
    <View style={[s.strip, { borderBottomColor: t.divider }]}>
      {TABS.map((x) => {
        const on = x.key === value;
        return (
          <Pressable key={x.key} onPress={() => onChange(x.key)} testID={`tab-${x.key}`}
            style={[s.tab, { borderBottomColor: on ? t.accent : "transparent" }]}>
            <Text numberOfLines={1} style={[heading(600), { fontSize: 15, color: on ? t.text : t.muted }]}>{x.label}</Text>
          </Pressable>
        );
      })}
    </View>
  );
}

export function MarketTab({ trade, sites, onOpen, columns = 4 }: {
  trade: number | null; sites: SiteSummary[]; onOpen: (s: SiteSummary) => void; columns?: number;
}) {
  const t = useTokens();
  const cell = { flexBasis: `${100 / columns}%` as const };
  return (
    <View style={s.gridWrap}>
      <View style={[s.cellWrap, cell]}>
        {/* Every card fills its row, so the blocks line up whatever each holds (owner, 5 December 2026). */}
        <Card style={[s.cell, s.fill]}>
          <Label size={10} accent>TransUnion trade</Label>
          <Text style={[heading(600), s.value, { color: t.text }]} testID="market-tu-trade">{trade != null ? randK(trade) : "—"}</Text>
        </Card>
      </View>
      {sites.map((x) => (
        <View key={x.site} style={[s.cellWrap, cell]}>
          <Pressable onPress={() => onOpen(x)} testID={`market-${x.site}`} style={s.fill}>
            <Card style={[s.cell, s.fill]}>
              <Label size={10}>{x.label}</Label>
              <Text style={[heading(600), s.value, { color: t.text }]}>{x.loading ? "…" : rand(x.price)}</Text>
              <Text style={[s.small, { color: t.accentLink }]}>
                {x.count != null ? `${x.count} live listing${x.count === 1 ? "" : "s"} →` : "Open the search →"}
              </Text>
            </Card>
          </Pressable>
        </View>
      ))}
    </View>
  );
}

export function ReconTab({ items, condition }: { items: any[]; condition: string | null }) {
  const t = useTokens();
  const total = items.reduce((a, r) => a + (Number(r?.amount_zar) || 0), 0);
  const th = [s.th, { color: t.muted, borderBottomColor: t.divider }];
  const td = [s.td, { color: t.text, borderBottomColor: t.rowLine }];
  return (
    <View>
      <View style={s.tr}>
        <Text style={[...th, s.c1]}>Category</Text><Text style={[...th, s.c2]}>Area</Text><Text style={[...th, s.c3]}>Estimate</Text>
      </View>
      {items.map((r, i) => (
        <View key={i} style={s.tr}>
          <Text style={[...td, s.c1]}>{r?.category || "Reconditioning"}</Text>
          <Text style={[...td, s.c2]}>{r?.area || (r?.label !== r?.category && r?.label) || r?.description || ""}</Text>
          <Text style={[...td, s.c3, { fontVariant: ["tabular-nums"] }]}>{rand(Number(r?.amount_zar) || 0)}</Text>
        </View>
      ))}
      <View style={s.tr}>
        <Text style={[...td, s.c1, body(700)]}>Total</Text>
        <Text style={[...td, s.c2]}>{condition ? `Condition: ${condition}` : ""}</Text>
        <Text style={[...td, s.c3, heading(600), { fontSize: 18 }]}>{rand(total)}</Text>
      </View>
    </View>
  );
}

export function PhotosTab({ photos, onOpen, columns = 6 }: { photos: Record<string, string> | null; onOpen: (uri: string) => void; columns?: number }) {
  const t = useTokens();
  return (
    <View style={s.gridWrap}>
      {PHOTO_ORDER.map((p) => {
        const uri = resolvePhoto(photos, p.key, p.fallback);
        return (
          <View key={p.key} style={[s.cellWrap, { flexBasis: `${100 / columns}%` }]}>
            <Pressable onPress={() => uri && onOpen(uri)} disabled={!uri} style={[s.photo, { borderColor: t.divider }]}>
              {uri ? <Image source={{ uri }} style={StyleSheet.absoluteFill} resizeMode="cover" /> : <Hatch />}
              {!uri ? <Label size={10} accent style={{ letterSpacing: 0.8 }}>{p.label}</Label> : null}
            </Pressable>
          </View>
        );
      })}
    </View>
  );
}

export type ReportRow = { key: string; badge: string; title: string; sub: string; cta: string; onPress?: () => void; disabled?: boolean };

export function ReportsTab({ rows }: { rows: ReportRow[] }) {
  const t = useTokens();
  return (
    <View>
      {rows.map((r) => (
        <View key={r.key} style={[s.report, { borderBottomColor: t.divider }]}>
          <View style={[s.badge, { backgroundColor: t.neutralTint }]}><Text style={[s.badgeText, { color: t.neutralText }]}>{r.badge}</Text></View>
          <View style={{ flex: 1 }}>
            <Text style={[heading(600), { fontSize: 16, color: t.text }]}>{r.title}</Text>
            <Text style={[s.small, { color: t.muted }]}>{r.sub}</Text>
          </View>
          <Btn label={r.cta} onPress={r.onPress} disabled={r.disabled} testID={`report-${r.key}`} />
        </View>
      ))}
    </View>
  );
}

export function HistoryTab({ history }: { history: any[] }) {
  const t = useTokens();
  const rows = history.length ? history : [{ at: null, comment: "No TradeAPP offer history yet", new_price: null }];
  return (
    <View>
      {rows.map((h, i) => (
        <View key={i} style={[s.hist, { borderBottomColor: t.divider }]}>
          <Text style={[s.text14, { width: 140, color: t.muted }]}>{h.at ? dayMonthTime(h.at) : "—"}</Text>
          <Text style={[s.text14, { flex: 1, color: t.text }]}>{h.comment || (h.action === "offer" ? "Initial offer" : "Price updated")}</Text>
          <Text style={[heading(600), { fontSize: 17, color: t.text }]}>{h.new_price != null ? rand(h.new_price) : ""}</Text>
        </View>
      ))}
    </View>
  );
}

const s = StyleSheet.create({
  strip: { flexDirection: "row", gap: 4, borderBottomWidth: 1, marginTop: 14 },
  tab: { paddingVertical: 10, paddingHorizontal: 14, borderBottomWidth: 2, marginBottom: -1 },
  gridWrap: { flexDirection: "row", flexWrap: "wrap", marginHorizontal: -6, rowGap: 12 },
  cellWrap: { paddingHorizontal: 6 },
  cell: { padding: 14 },
  fill: { flexGrow: 1 },
  value: { fontSize: 20, marginTop: 6 },
  small: { ...body(400), fontSize: 12, lineHeight: 18.6 },
  tr: { flexDirection: "row" },
  th: { ...body(400), fontSize: 11, letterSpacing: 0.88, textTransform: "uppercase", padding: 6.8, borderBottomWidth: 1, lineHeight: 17.05 },
  td: { ...body(400), fontSize: 14, lineHeight: 21.7, padding: 6.8, borderBottomWidth: 1 },
  c1: { flex: 1 },
  c2: { flex: 2 },
  c3: { flex: 1, textAlign: "right" },
  photo: { aspectRatio: 4 / 3, borderWidth: 1, borderRadius: 12, overflow: "hidden", justifyContent: "flex-end", padding: 8 },
  report: { flexDirection: "row", alignItems: "center", gap: 14, paddingVertical: 12, borderBottomWidth: 1 },
  badge: { minWidth: 44, alignItems: "center", borderRadius: 999, paddingVertical: 3, paddingHorizontal: 10 },
  badgeText: { ...body(400), fontSize: 11, lineHeight: 17.05, letterSpacing: 0.22 },
  hist: { flexDirection: "row", gap: 14, paddingVertical: 12, borderBottomWidth: 1, alignItems: "center" },
  text14: { ...body(400), fontSize: 14, lineHeight: 21.7 },
});
