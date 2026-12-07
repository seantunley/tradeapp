/** Vehicle detail, desktop (#1a): covers, buy-in and tabs on the left; close the trade, specs and PDF on the right. */
import React from "react";
import { ScrollView, StyleSheet, Text, View } from "react-native";

import { body, heading } from "../fonts";
import { useTokens } from "../tokens";
import { useNow } from "../useNow";
import { Btn, Card, Field, Label } from "../ui";
import { CloseTrade } from "./CloseTrade";
import { CoverCard } from "./CoverCard";
import { bestCoverId, buyInLocked, coverResult, isOpen } from "./model";
import { Header } from "./Header";
import { Overlays } from "./Overlays";
import { HistoryTab, MarketTab, PhotosTab, ReconTab, ReportsTab, TabStrip } from "./Tabs";
import type { VehicleScreen } from "./useVehicleScreen";

export function VehicleDesktop({ s: x }: { s: VehicleScreen }) {
  const t = useTokens();
  const now = useNow();
  const o = x.outcome;
  const open = !x.committed && x.canEdit;
  const n = x.covers.length;
  const best = bestCoverId(x.covers, x.sub?.deal);
  const openCount = x.covers.filter(isOpen).length;
  return (
    <View style={{ flex: 1, backgroundColor: t.bg }}>
      <ScrollView contentContainerStyle={{ paddingBottom: 28 }}>
        <Header stage={x.stageLabel} reference={x.reference} title={x.title} meta={x.meta} track={x.track} />
        <View style={s.grid}>
          <View style={s.main}>
            <View style={s.headRow}>
              <Label>{n ? `${n} cover${n > 1 ? "s" : ""} from dealers (${openCount} open), highest first` : "No covers yet"}</Label>
              <Text style={[s.text12, { color: t.muted }]}>{x.marketLine}</Text>
            </View>
            {n === 0 ? (
              <Card style={{ padding: 28 }}>
                <Text style={[s.text14, { color: t.text70 }]}>No covers yet. Dealers in the network will see this vehicle and place blind covers.</Text>
              </Card>
            ) : null}
            {x.covers.map((c) => (
              <CoverCard
                key={c.id}
                cover={c}
                best={c.id === best}
                valuation={x.valuation}
                now={now}
                result={coverResult(c, x.sub?.deal)}
                pickable={open && isOpen(c)}
                selected={open && o.draft.outcome === "done" && o.chosen?.key === c.id}
                onPick={() => o.setDraft({ outcome: "done", buyer: c.id, final: null })}
                declinable={open && isOpen(c) && !o.saving}
                onDecline={() => void o.decline(c)}
              />
            ))}
            <View style={[s.buyIn, { borderColor: t.divider }]}>
              <View style={{ flex: 1 }}>
                <Text style={[heading(600), { fontSize: 16, color: t.text }]}>My buy-in price</Text>
                <Text style={[s.text12, { color: t.muted }]}>
                  {buyInLocked(x.sub?.deal) ? "Locked: the deal is done." : "What you paid for it. Private to your dealership."}
                </Text>
              </View>
              <Field testID="buy-in" value={x.buyIn.text} onChangeText={x.buyIn.onChange} placeholder="R 0" keyboardType="number-pad"
                style={{ width: 160, fontVariant: ["tabular-nums"] }} editable={x.canEdit && !buyInLocked(x.sub?.deal)} />
              {buyInLocked(x.sub?.deal) ? null : (
                <Btn label={x.buyIn.flash ? "Saved" : "Save"} onPress={x.buyIn.save} disabled={!x.canEdit || o.saving} testID="save-buy-in" />
              )}
            </View>
            <TabStrip value={x.tab} onChange={x.setTab} />
            {x.tab === "market" ? (
              <MarketTab trade={x.sub?.tu_values_trade ?? null} sites={x.market} onOpen={(m) => x.openListings(m.site)} />
            ) : x.tab === "recon" ? (
              <ReconTab items={x.sub?.reconditioning_items || []} condition={x.condition} />
            ) : x.tab === "photos" ? (
              <PhotosTab photos={x.sub?.photos} onOpen={x.openPhoto} />
            ) : x.tab === "reports" ? (
              <ReportsTab rows={x.reportRows} />
            ) : (
              <HistoryTab history={x.sub?.price_history || []} />
            )}
          </View>
          <View style={s.side}>
            <CloseTrade o={o} committed={x.committed} validLine={x.validLine} canEdit={x.canEdit} />
            <Card style={{ padding: 16 }}>
              <View style={s.specs}>
                {x.specs.map((sp) => (
                  <View key={sp.k} style={s.spec}>
                    <Label size={10} style={{ color: t.mode === "dark" ? "rgba(244,244,242,0.55)" : "rgba(12,12,12,0.55)" }}>{sp.k}</Label>
                    <Text style={[body(500), s.text14, { color: t.text }]}>{sp.v}</Text>
                  </View>
                ))}
              </View>
            </Card>
            <Btn
              onPress={x.v.handleDownloadPdf}
              testID="download-pdf"
              style={{ justifyContent: "space-between", paddingVertical: 12, paddingHorizontal: 14 }}
              label={
                <>
                  <Text style={[heading(600), { fontSize: 14, color: t.text }]}>Download Trust Report</Text>
                  <Text style={[heading(600), { fontSize: 12, color: t.text, opacity: 0.7 }]}>PDF</Text>
                </>
              }
            />
          </View>
        </View>
      </ScrollView>
      <Overlays v={x.v} />
    </View>
  );
}

const s = StyleSheet.create({
  grid: { flexDirection: "row", gap: 28, paddingTop: 22, paddingHorizontal: 28 },
  main: { flex: 1, minWidth: 0, gap: 12 },
  side: { width: 340, gap: 14 },
  headRow: { flexDirection: "row", justifyContent: "space-between", alignItems: "baseline" },
  text12: { ...body(400), fontSize: 12, lineHeight: 18.6 },
  text14: { ...body(400), fontSize: 14, lineHeight: 21.7 },
  buyIn: { flexDirection: "row", alignItems: "center", gap: 14, paddingVertical: 14, paddingHorizontal: 18, borderWidth: 1, borderStyle: "dashed" },
  specs: { flexDirection: "row", flexWrap: "wrap", rowGap: 12, columnGap: 14 },
  spec: { width: 146 }, // (340 − 2 border − 32 padding − 14 gap) / 2
});
