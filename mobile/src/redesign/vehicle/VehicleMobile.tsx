/** Vehicle detail, phone (#1d): photo, meta, covers, module rows, and the Record outcome bar with its sheet. */
import React, { useState } from "react";
import { Image, Modal, Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { useRouter } from "expo-router";
import { SafeAreaView, useSafeAreaInsets } from "react-native-safe-area-context";

import { PHOTO_ORDER } from "@/src/types/vehicle";
import { resolvePhoto } from "@/src/utils/vehicle-detail";
import { rand, randK } from "../format";
import { body, heading } from "../fonts";
import { Hatch } from "../Hatch";
import { NavIcon } from "../NavIcon";
import { useTokens } from "../tokens";
import { Btn, Field, Label, Tag } from "../ui";
import { bestCoverId, buyInLocked, coverPlace, coverResult, isOpen, versus, type Cover } from "./model";
import { OutcomeSheet } from "./OutcomeSheet";
import { Overlays } from "./Overlays";
import { HistoryTab, MarketTab, PhotosTab, ReconTab, ReportsTab, type TabKey } from "./Tabs";
import type { VehicleScreen } from "./useVehicleScreen";

type Panel = TabKey | "valuation" | "buyin";

export function VehicleMobile({ s: x }: { s: VehicleScreen }) {
  const t = useTokens();
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const [sheet, setSheet] = useState(false);
  const [panel, setPanel] = useState<Panel | null>(null);
  const photos = PHOTO_ORDER.map((p) => resolvePhoto(x.sub?.photos, p.key, p.fallback)).filter(Boolean);
  const recon = (x.sub?.reconditioning_items || []).reduce((a: number, r: any) => a + (Number(r?.amount_zar) || 0), 0);
  const trade = x.sub?.tu_values_trade;
  const modules: { k: string; v: string; panel: Panel; onPress?: () => void }[] = [
    { k: "Valuation", v: x.valuation != null ? rand(x.valuation) : x.sub?.status === "declined" ? "None" : "Valuing…", panel: "valuation" },
    { k: "My buy-in", v: x.buyIn.saved != null ? rand(x.buyIn.saved) : "Add", panel: "buyin" },
    { k: "Market & live listings", v: typeof trade === "number" ? randK(trade) : "—", panel: "market" },
    { k: "Condition & recon", v: rand(recon), panel: "recon" },
    { k: "VIN reports", v: String(x.reportRows.length - 1), panel: "reports" },
    { k: "Offer history", v: String((x.sub?.price_history || []).length), panel: "history" },
    { k: "Trust Report", v: "Ready", panel: "reports", onPress: x.v.handleDownloadPdf },
  ];
  const n = x.covers.length;
  const best = bestCoverId(x.covers, x.sub?.deal);
  const openCount = x.covers.filter(isOpen).length;
  return (
    <SafeAreaView edges={["top"]} style={{ flex: 1, backgroundColor: t.bg }}>
      <View style={[s.head, { borderBottomColor: t.divider }]}>
        <Pressable onPress={() => router.back()} accessibilityLabel="Back" style={[s.back, { borderColor: t.divider }]}>
          <NavIcon name="back" size={18} color={t.text} />
        </Pressable>
        <View style={{ flex: 1, minWidth: 0 }}>
          <Text numberOfLines={1} style={[heading(600), s.title, { color: t.text }]}>{x.title}</Text>
          <Text style={[s.ref, { color: t.muted }]}>{x.reference}</Text>
        </View>
        <Tag label={x.stageLabel} style={{ alignSelf: "center" }} />
      </View>
      <ScrollView contentContainerStyle={s.body}>
        <Pressable onPress={() => setPanel("photos")} style={[s.hero, { borderColor: t.divider }]}>
          {photos[0] ? <Image source={{ uri: photos[0] }} style={StyleSheet.absoluteFill} resizeMode="cover" /> : <Hatch />}
          <Label size={10} accent style={{ letterSpacing: 0.8 }}>{`Photos · ${photos.length}`}</Label>
        </Pressable>
        <Text style={[s.text13, { color: t.text65 }]}>{x.meta}</Text>
        <View style={s.headRow}>
          <Label>{n ? `${n} cover${n > 1 ? "s" : ""} from dealers (${openCount} open), highest first` : "No covers yet"}</Label>
          {typeof trade === "number" ? <Text style={[body(400), { fontSize: 11, color: t.muted }]}>{`Trade ${rand(trade)}`}</Text> : null}
        </View>
        <View style={{ borderWidth: 1, borderColor: t.divider }}>
          {x.covers.map((c) => (
            <CoverRow key={c.id} c={c} best={c.id === best} result={coverResult(c, x.sub?.deal)} valuation={x.valuation}
              declinable={!x.committed && x.canEdit && isOpen(c) && !x.outcome.saving} onDecline={() => void x.outcome.decline(c)} />
          ))}
          {n === 0 ? <Text style={[s.text13, { padding: 16, color: t.text }]}>No covers yet. Dealers are looking.</Text> : null}
        </View>
        <View style={{ borderTopWidth: 1, borderTopColor: t.divider }}>
          {modules.map((m) => (
            <Pressable key={m.k} onPress={m.onPress ?? (() => setPanel(m.panel))} style={[s.module, { borderBottomColor: t.divider }]} testID={`module-${m.panel}`}>
              <Text style={[heading(600), { flex: 1, fontSize: 15, color: t.text }]}>{m.k}</Text>
              <Text style={[s.text13, { color: t.muted }]}>{m.v}</Text>
              <NavIcon name="chevron" size={16} color={t.text} />
            </Pressable>
          ))}
        </View>
      </ScrollView>
      <View style={[s.bar, { borderTopColor: t.divider, backgroundColor: t.bg, paddingBottom: 24 + insets.bottom }]}>
        {x.committed ? (
          <View style={s.barRow}>
            <View style={{ flex: 1 }}>
              <Text style={[heading(600), { fontSize: 17, color: t.text }]}>{x.committed.title}</Text>
              <Text style={[s.text12, { color: t.text65 }]}>{x.committed.sub}</Text>
            </View>
            {x.canEdit ? <Btn label="Change" onPress={x.outcome.reopen} disabled={x.outcome.saving} /> : null}
          </View>
        ) : (
          <>
            <Text style={[s.text12, { color: t.text65 }]}>{x.validLine}</Text>
            {x.canEdit ? (
              <Btn kind="primary" size={17} label="Record outcome" onPress={() => { x.outcome.setDraft({ outcome: null, buyer: null, final: null, reason: null }); setSheet(true); }}
                style={{ paddingVertical: 14, minHeight: 48 }} testID="record-outcome" />
            ) : null}
          </>
        )}
      </View>
      <OutcomeSheet o={x.outcome} visible={sheet} onClose={() => setSheet(false)} />
      <PanelView x={x} panel={panel} onClose={() => setPanel(null)} />
      <Overlays v={x.v} />
    </SafeAreaView>
  );
}

const PANEL_TITLE: Record<Panel, string> = {
  valuation: "Valuation", buyin: "My buy-in", market: "Market & live listings", recon: "Condition & recon",
  photos: "Photos", reports: "VIN reports", history: "Offer history",
};

/** A module opened full screen (derived: the design shows the rows, not where they lead). */
function PanelView({ x, panel, onClose }: { x: VehicleScreen; panel: Panel | null; onClose: () => void }) {
  const t = useTokens();
  return (
    <Modal visible={panel !== null} animationType="slide" onRequestClose={onClose}>
      <SafeAreaView style={{ flex: 1, backgroundColor: t.bg }}>
        <View style={[s.head, { borderBottomColor: t.divider }]}>
          <Pressable onPress={onClose} accessibilityLabel="Back" style={[s.back, { borderColor: t.divider }]}>
            <NavIcon name="back" size={18} color={t.text} />
          </Pressable>
          <Text style={[heading(600), s.title, { flex: 1, color: t.text }]}>{panel ? PANEL_TITLE[panel] : ""}</Text>
        </View>
        <ScrollView contentContainerStyle={s.body}>
          {panel === "valuation" ? (
            <>
              <Text style={[heading(600), { fontSize: 32, color: t.text }]}>{x.valuation != null ? rand(x.valuation) : "—"}</Text>
              <Text style={[s.text13, { color: t.text65 }]}>{x.validLine}. Reference only: TradeAPP never buys.</Text>
              <Text style={[s.text13, { color: t.muted }]}>{x.marketLine}</Text>
            </>
          ) : panel === "buyin" ? (
            <>
              <Text style={[s.text13, { color: t.muted }]}>
                {buyInLocked(x.sub?.deal) ? "Locked: the deal is done." : "What you paid for it. Private to your dealership."}
              </Text>
              <Field value={x.buyIn.text} onChangeText={x.buyIn.onChange} placeholder="R 0" keyboardType="number-pad"
                editable={x.canEdit && !buyInLocked(x.sub?.deal)} />
              {buyInLocked(x.sub?.deal) ? null : (
                <Btn kind="primary" label="Save" onPress={x.buyIn.save} disabled={!x.canEdit || !x.buyIn.dirty} style={{ minHeight: 48 }} />
              )}
            </>
          ) : panel === "market" ? (
            <MarketTab trade={x.sub?.tu_values_trade ?? null} sites={x.market} columns={2} onOpen={(m) => x.openListings(m.site)} />
          ) : panel === "recon" ? (
            <ReconTab items={x.sub?.reconditioning_items || []} condition={x.condition} />
          ) : panel === "photos" ? (
            <PhotosTab photos={x.sub?.photos} onOpen={x.openPhoto} columns={2} />
          ) : panel === "reports" ? (
            <ReportsTab rows={x.reportRows} />
          ) : panel === "history" ? (
            <HistoryTab history={x.sub?.price_history || []} />
          ) : null}
        </ScrollView>
      </SafeAreaView>
    </Modal>
  );
}

/** One cover on the phone's My car list: dealer, tag (Bought, Declined or Highest), what became of it once the deal
 *  is closed (#462), Decline while it can be. */
export function CoverRow({ c, best, result, valuation, declinable, onDecline }: {
  c: Cover; best: boolean; result: { bought: boolean; text: string } | null; valuation: number | null;
  declinable: boolean; onDecline: () => void;
}) {
  const t = useTokens();
  const declined = c.status === "declined"; // the owner declined it; its dealer may give another price (#442)
  return (
    <View style={[s.cover, { borderBottomColor: t.divider }, declined && { opacity: 0.6 }]} testID={`cover-row-${c.id}`}>
      <View style={{ flex: 1, minWidth: 0 }}>
        <View style={s.nameRow}>
          <Text style={[heading(600), { fontSize: 16, color: t.text }]}>{c.agent_name || "Dealer"}</Text>
          {result?.bought ? <Tag label="Bought" style={{ paddingVertical: 1, paddingHorizontal: 6 }} />
            : declined ? <Tag label="Declined" tone="neutral" style={{ paddingVertical: 1, paddingHorizontal: 6 }} />
            : best ? <Tag label="Highest" style={{ paddingVertical: 1, paddingHorizontal: 6 }} /> : null}
        </View>
        <Text numberOfLines={1} style={[s.text12, { color: t.muted }]}>{coverPlace(c)}</Text>
        {result ? <Text style={[s.text12, { color: t.muted }]} testID={`cover-result-${c.id}`}>{result.text}</Text> : null}
        {declinable ? (
          <Pressable onPress={onDecline} accessibilityRole="button" testID={`decline-cover-${c.id}`}
            hitSlop={8} style={{ alignSelf: "flex-start", marginTop: 4 }}>
            <Text style={[body(500), { fontSize: 12, color: t.text, textDecorationLine: "underline" }]}>Decline</Text>
          </Pressable>
        ) : null}
      </View>
      <View style={{ alignItems: "flex-end" }}>
        <Text style={[heading(600), { fontSize: 21, lineHeight: 21, color: t.text }]}>{rand(c.price_zar)}</Text>
        <Text style={[body(400), { fontSize: 11, color: t.muted }]}>{versus(c.price_zar, valuation, true)}</Text>
      </View>
    </View>
  );
}

const s = StyleSheet.create({
  head: { flexDirection: "row", alignItems: "center", gap: 10, paddingTop: 6, paddingHorizontal: 14, paddingBottom: 10, borderBottomWidth: 1 },
  back: { width: 36, height: 36, borderRadius: 18, borderWidth: 1, alignItems: "center", justifyContent: "center" },
  title: { fontSize: 17, lineHeight: 18.7 },
  ref: { ...body(400), fontSize: 11, letterSpacing: 1.1, lineHeight: 17.05 },
  body: { padding: 16, gap: 14 },
  hero: { height: 150, borderWidth: 1, borderRadius: 12, overflow: "hidden", justifyContent: "flex-end", padding: 10 },
  text12: { ...body(400), fontSize: 12, lineHeight: 18.6 },
  text13: { ...body(400), fontSize: 13, lineHeight: 20.15 },
  headRow: { flexDirection: "row", justifyContent: "space-between", alignItems: "baseline" },
  cover: { flexDirection: "row", alignItems: "center", gap: 12, paddingVertical: 12, paddingHorizontal: 14, borderBottomWidth: 1 },
  nameRow: { flexDirection: "row", alignItems: "center", gap: 6 },
  module: { flexDirection: "row", alignItems: "center", gap: 10, paddingVertical: 13, paddingHorizontal: 2, borderBottomWidth: 1 },
  bar: { paddingTop: 12, paddingHorizontal: 16, borderTopWidth: 1, gap: 8 },
  barRow: { flexDirection: "row", alignItems: "center", gap: 10 },
});
