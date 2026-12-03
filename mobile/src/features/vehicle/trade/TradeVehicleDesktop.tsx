/**
 * Vehicle detail, desktop (1a, docs/design/README.md): stage, reference, title and meta with a four-step status
 * track; then covers ranked highest first with the buy-in row and the tabbed modules on the left, and "Close the trade",
 * the spec grid and the valuation PDF on the right. Fills the width (this repo's rule) instead of the mock's 1180 px.
 */
import React from "react";
import { ScrollView, StyleSheet, Text, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { Ionicons } from "@expo/vector-icons";
import { Pressable } from "@/src/components/HapticButtons";
import { useThemeColors } from "@/src/theme";
import type { VehicleDetailView } from "@/src/features/vehicle/useVehicleDetail";
import { MobileOverlays } from "@/src/features/vehicle/mobile/MobileOverlays";
import { metaLine, specs, STAGE_LABEL, stageOf, statusTrack, titleOf } from "@/src/features/vehicle/trade/tradeModel";
import { useTradeOutcome } from "@/src/features/vehicle/trade/useTradeOutcome";
import { CoverRanking } from "@/src/features/vehicle/trade/CoverRanking";
import { OutcomeRail } from "@/src/features/vehicle/trade/OutcomeRail";
import { TradeTabs } from "@/src/features/vehicle/trade/TradeTabs";
import { SecondaryButton, Tag, useTradeStyles } from "@/src/features/vehicle/trade/TradeParts";

export function TradeVehicleDesktop({ view }: { view: VehicleDetailView }) {
  const { sub, coverOffers, effectiveDealDone, router, handleDownloadPdf, downloadingPdf } = view;
  const s = useTradeStyles();
  const c = useThemeColors();
  const outcome = useTradeOutcome(view);
  const stage = stageOf(sub, effectiveDealDone);
  const back = () => (router.canGoBack?.() ? router.back() : router.replace("/(app)/submissions" as never));
  return (
    <SafeAreaView style={{ flex: 1, backgroundColor: c.bg }} edges={["top"]} testID="trade-vehicle-desktop">
      <ScrollView contentContainerStyle={{ paddingHorizontal: 32, paddingTop: 24, paddingBottom: 40 }}>
        <View style={styles.head}>
          <View style={{ flex: 1, minWidth: 320 }}>
            <Pressable onPress={back} accessibilityRole="link" style={{ flexDirection: "row", alignItems: "center", gap: 4, marginBottom: 10 }}>
              <Ionicons name="chevron-back" size={16} color={c.textSecondary} />
              <Text style={[s.muted, { fontSize: 13 }]}>My submissions</Text>
            </Pressable>
            <View style={{ flexDirection: "row", gap: 10, alignItems: "center", marginBottom: 8 }}>
              <Tag label={STAGE_LABEL[stage]} accent />
              {sub.reference ? <Text style={s.eyebrow}>{sub.reference}</Text> : null}
            </View>
            <Text style={s.h2} testID="trade-title">{titleOf(sub)}</Text>
            <Text style={[s.muted, { fontSize: 14, marginTop: 4 }]}>{metaLine(sub)}</Text>
          </View>
          <View style={{ flexDirection: "row" }} accessibilityLabel="Status">
            {statusTrack(sub, coverOffers.length, stage).map((st, i, all) => (
              <View key={st.label} style={{ width: 118, gap: 6 }}>
                <View style={{ flexDirection: "row", alignItems: "center" }}>
                  <View style={[styles.square, { borderColor: c.lime, backgroundColor: st.done ? c.lime : "transparent" }]} />
                  {i < all.length - 1 ? <View style={{ height: 1, flex: 1, backgroundColor: c.border }} /> : null}
                </View>
                <Text style={{ fontSize: 14, fontWeight: "700", color: c.text }}>{st.label}</Text>
                <Text style={[s.muted, { fontSize: 12 }]}>{st.detail}</Text>
              </View>
            ))}
          </View>
        </View>
        <View style={styles.grid}>
          <View style={{ flex: 1, minWidth: 0 }}>
            <CoverRanking view={view} outcome={outcome} />
            <TradeTabs view={view} />
          </View>
          <View style={{ width: 340, gap: 14 }}>
            <OutcomeRail view={view} outcome={outcome} />
            <View style={[s.card, { padding: 16, flexDirection: "row", flexWrap: "wrap", rowGap: 12 }]} testID="trade-specs">
              {specs(sub).map((sp) => (
                <View key={sp.k} style={{ width: "50%", paddingRight: 8 }}>
                  <Text style={[s.eyebrow, { fontSize: 10 }]}>{sp.k}</Text>
                  <Text style={{ fontSize: 14, fontWeight: "500", color: c.text }}>{sp.v}</Text>
                </View>
              ))}
            </View>
            <SecondaryButton label={downloadingPdf ? "Preparing PDF" : "Download valuation PDF"} onPress={handleDownloadPdf}
              disabled={downloadingPdf} testID="trade-valuation-pdf" />
          </View>
        </View>
      </ScrollView>
      <MobileOverlays view={view} />
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  head: { flexDirection: "row", flexWrap: "wrap", justifyContent: "space-between", alignItems: "flex-start", gap: 24 },
  square: { width: 11, height: 11, borderWidth: 1.5 },
  grid: { flexDirection: "row", gap: 28, marginTop: 22, alignItems: "flex-start" },
});
