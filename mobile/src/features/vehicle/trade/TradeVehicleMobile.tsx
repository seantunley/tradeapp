/**
 * Vehicle detail, phone (1d, docs/design/README.md): decision first. Header (back, title, reference, stage); then the
 * photo, meta, the covers highest first, and module rows that open in place (TradeAPP valuation, My buy-in, Market,
 * Condition & recon, VIN reports, Offer history, Valuation PDF); a sticky "Record outcome" opens the outcome sheet.
 */
import React, { useState } from "react";
import { Image, Linking, ScrollView, StyleSheet, Text, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { Ionicons } from "@expo/vector-icons";
import { Pressable } from "@/src/components/HapticButtons";
import { useThemeColors } from "@/src/theme";
import type { VehicleDetailView } from "@/src/features/vehicle/useVehicleDetail";
import { MobileOverlays } from "@/src/features/vehicle/mobile/MobileOverlays";
import { MobileMarketAndReports } from "@/src/features/vehicle/mobile/MobileMarketAndReports";
import { MobileConditionAndHistory } from "@/src/features/vehicle/mobile/MobileConditionAndHistory";
import { buildWhatsappUrl } from "@/src/utils/whatsapp";
import { formatZAR } from "@/src/utils/format";
import { deltaShort, kf, metaLine, outcomeSummary, rankCovers, STAGE_LABEL, stageOf, titleOf, validLine } from "@/src/features/vehicle/trade/tradeModel";
import { useTradeOutcome } from "@/src/features/vehicle/trade/useTradeOutcome";
import { OutcomeSheet } from "@/src/features/vehicle/trade/OutcomeSheet";
import { BuyIn } from "@/src/features/vehicle/trade/CoverRanking";
import { OfferHistory } from "@/src/features/vehicle/trade/OfferHistory";
import { PrimaryButton, SecondaryButton, Tag, useTradeStyles } from "@/src/features/vehicle/trade/TradeParts";

type Module = "valuation" | "buyin" | "market" | "recon" | "reports" | "history";

export function TradeVehicleMobile({ view }: { view: VehicleDetailView }) {
  const { sub, coverOffers, effectiveDealDone, router, carouselPhotos, setCarouselIdx, handleDownloadPdf, dealerOfferAmount } = view;
  const s = useTradeStyles();
  const c = useThemeColors();
  const outcome = useTradeOutcome(view);
  const [open, setOpen] = useState<Module | null>(null);
  const stage = stageOf(sub, effectiveDealDone);
  const covers = rankCovers(coverOffers);
  const valuation = sub.status === "priced" ? sub.price : null;
  const summary = outcomeSummary(sub.deal, effectiveDealDone);
  const modules: [Module | "pdf", string, string][] = [
    ["valuation", "TradeAPP valuation", valuation ? formatZAR(valuation) : "—"],
    ["buyin", "My buy-in", dealerOfferAmount ? formatZAR(dealerOfferAmount) : "Add"],
    ["market", "Market & live listings", sub.tu_values_trade ? kf(sub.tu_values_trade) : ""],
    ["recon", "Condition & recon", sub.reconditioning_total_zar ? formatZAR(sub.reconditioning_total_zar) : ""],
    ["reports", "VIN reports", ""],
    ["history", "Offer history", String((sub.price_history || []).length)],
    ["pdf", "Valuation PDF", "Download"],
  ];
  const back = () => (router.canGoBack?.() ? router.back() : router.replace("/(app)/submissions" as never));
  return (
    <SafeAreaView style={{ flex: 1, backgroundColor: c.bg }} edges={["top", "bottom"]} testID="trade-vehicle-mobile">
      <View style={[styles.header, { borderBottomColor: c.border }]}>
        <Pressable onPress={back} accessibilityRole="button" accessibilityLabel="Back" style={[styles.iconBtn, { borderColor: c.border }]}>
          <Ionicons name="chevron-back" size={18} color={c.text} />
        </Pressable>
        <View style={{ flex: 1, minWidth: 0 }}>
          <Text style={{ fontSize: 17, fontWeight: "800", color: c.text }} numberOfLines={1}>{titleOf(sub)}</Text>
          {sub.reference ? <Text style={[s.muted, { fontSize: 11, letterSpacing: 1 }]}>{sub.reference}</Text> : null}
        </View>
        <Tag label={STAGE_LABEL[stage]} accent />
      </View>
      <ScrollView contentContainerStyle={{ padding: 16, gap: 14 }}>
        {carouselPhotos[0] ? (
          <Pressable onPress={() => setCarouselIdx(0)} accessibilityRole="imagebutton" accessibilityLabel={`Photos · ${carouselPhotos.length}`}>
            <Image source={{ uri: carouselPhotos[0].uri }} style={[styles.photo, { borderColor: c.border }]} resizeMode="cover" />
          </Pressable>
        ) : null}
        <Text style={[s.muted, { fontSize: 13 }]}>{metaLine(sub)}</Text>
        <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "baseline" }}>
          <Text style={s.eyebrow}>{covers.length ? `${covers.length} cover${covers.length > 1 ? "s" : ""}, highest first` : "Covers"}</Text>
          {sub.tu_values_trade ? <Text style={[s.muted, { fontSize: 11 }]}>Trade {kf(sub.tu_values_trade)}</Text> : null}
        </View>
        <View style={[s.card, { overflow: "hidden" }]} testID="trade-covers">
          {!covers.length ? <Text style={{ padding: 16, fontSize: 13, color: c.text }}>No covers yet. Dealers are looking.</Text> : null}
          {covers.map((cv, i) => (
            <View key={cv.id} style={[styles.cover, i ? { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: c.border } : null]}>
              <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
                <View style={{ flex: 1, minWidth: 0, flexDirection: "row", gap: 6, alignItems: "center" }}>
                  <Text style={{ flexShrink: 1, fontSize: 16, fontWeight: "700", color: c.text }} numberOfLines={1}>{cv.agent_name || "Cover dealer"}</Text>
                  {i === 0 ? <Tag label="Highest" accent /> : null}
                </View>
                <Text style={[s.money, { fontSize: 21 }]}>{formatZAR(cv.price_zar)}</Text>
              </View>
              <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
                <Text style={[s.muted, { flex: 1, fontSize: 12 }]} numberOfLines={1}>{cv.agent_dealership_name || ""}</Text>
                <Text style={[s.muted, { fontSize: 11 }]}>{deltaShort(cv.price_zar, valuation)}</Text>
              </View>
              {cv.agent_phone ? (
                <View style={{ flexDirection: "row", gap: 4, marginLeft: -12 }}>
                  <Pressable onPress={() => Linking.openURL(`tel:${cv.agent_phone}`)} accessibilityLabel={`Call ${cv.agent_name || "dealer"}`} style={styles.contact}>
                    <Ionicons name="call-outline" size={18} color={c.text} />
                  </Pressable>
                  <Pressable onPress={() => Linking.openURL(buildWhatsappUrl(cv.agent_phone!, `Hi, about your cover on ${sub.reference || "my vehicle"}`))}
                    accessibilityLabel={`WhatsApp ${cv.agent_name || "dealer"}`} style={styles.contact}>
                    <Ionicons name="logo-whatsapp" size={18} color={c.text} />
                  </Pressable>
                </View>
              ) : null}
            </View>
          ))}
        </View>
        {covers.length && !outcome.committed && outcome.canRecord ? (
          <SecondaryButton label="Accept a cover" onPress={() => router.push(`/get-cover/${sub.id}` as never)} testID="trade-open-accept" />
        ) : null}
        <View style={{ borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: c.border }}>
          {modules.map(([k, label, value]) => (
            <View key={k}>
              <Pressable testID={`trade-module-${k}`} accessibilityRole="button" accessibilityState={{ expanded: open === k }}
                onPress={() => (k === "pdf" ? handleDownloadPdf() : setOpen(open === k ? null : k))}
                style={[styles.module, { borderBottomColor: c.border }]}>
                <Text style={{ flex: 1, fontSize: 15, fontWeight: "700", color: c.text }}>{label}</Text>
                <Text style={[s.muted, { fontSize: 13 }]}>{value}</Text>
                <Ionicons name={open === k ? "chevron-down" : "chevron-forward"} size={16} color={c.textSecondary} />
              </Pressable>
              {open === k ? (
                <View style={{ paddingVertical: 12, gap: 12 }}>
                  {k === "valuation" ? <Text style={{ fontSize: 14, color: c.text }}>{validLine(sub)}. Reference only: TradeAPP never buys the car.</Text> : null}
                  {k === "buyin" ? <BuyIn view={view} /> : null}
                  {k === "market" ? <MobileMarketAndReports view={view} part="market" /> : null}
                  {k === "recon" ? <MobileConditionAndHistory view={view} /> : null}
                  {k === "reports" ? <MobileMarketAndReports view={view} part="reports" /> : null}
                  {k === "history" ? <OfferHistory view={view} /> : null}
                </View>
              ) : null}
            </View>
          ))}
        </View>
      </ScrollView>
      <View style={[styles.sticky, { borderTopColor: c.border, backgroundColor: c.bg }]} testID="trade-sticky">
        {outcome.committed && summary ? (
          <View style={{ flexDirection: "row", alignItems: "center", gap: 10 }}>
            <View style={{ flex: 1 }}>
              <Text style={{ fontSize: 17, fontWeight: "800", color: c.text }}>{summary.title}</Text>
              <Text style={[s.muted, { fontSize: 12 }]}>{summary.sub}</Text>
            </View>
            {outcome.canRecord ? <SecondaryButton label="Change" onPress={() => { outcome.reopen(); outcome.sheet.show(); }} /> : null}
          </View>
        ) : (
          <>
            <Text style={[s.muted, { fontSize: 12 }]}>{validLine(sub)}{outcome.canRecord ? "" : ". A manager on your dealership records the outcome."}</Text>
            {outcome.canRecord ? <PrimaryButton label="Record outcome" onPress={outcome.sheet.show} testID="trade-record-outcome" /> : null}
          </>
        )}
      </View>
      <OutcomeSheet outcome={outcome} />
      <MobileOverlays view={view} />
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  header: { flexDirection: "row", alignItems: "center", gap: 10, paddingHorizontal: 14, paddingVertical: 10, borderBottomWidth: StyleSheet.hairlineWidth },
  iconBtn: { width: 44, height: 44, borderRadius: 10, borderWidth: 1, alignItems: "center", justifyContent: "center" },
  photo: { width: "100%", height: 150, borderRadius: 10, borderWidth: StyleSheet.hairlineWidth },
  cover: { gap: 2, paddingTop: 12, paddingBottom: 4, paddingHorizontal: 14 },
  contact: { width: 44, height: 44, alignItems: "center", justifyContent: "center" },
  module: { flexDirection: "row", alignItems: "center", gap: 10, minHeight: 48, paddingHorizontal: 2, borderBottomWidth: StyleSheet.hairlineWidth },
  sticky: { paddingHorizontal: 16, paddingTop: 12, paddingBottom: 12, borderTopWidth: StyleSheet.hairlineWidth, gap: 8 },
});
