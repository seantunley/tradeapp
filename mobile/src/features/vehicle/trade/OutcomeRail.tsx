/**
 * 1a's right rail, "Close the trade": Deal done | No deal; for a done deal who bought it (the covers, a dealer outside
 * TradeAPP, kept for stock) and the agreed price, for no deal the reason; then Save. Once saved it shows the outcome
 * with Change outcome. Only managers on the dealership record outcomes (the backend's rule), so others read it.
 */
import React from "react";
import { StyleSheet, Text, TextInput, View } from "react-native";
import { Pressable } from "@/src/components/HapticButtons";
import { numberStyle, radius, useThemeColors } from "@/src/theme";
import type { VehicleDetailView } from "@/src/features/vehicle/useVehicleDetail";
import { formatZAR } from "@/src/utils/format";
import { formatMoneyString } from "@/src/features/vehicle/vehicleTypes";
import { NO_DEAL_REASONS, outcomeSummary, validLine } from "@/src/features/vehicle/trade/tradeModel";
import type { TradeOutcome } from "@/src/features/vehicle/trade/useTradeOutcome";
import { PrimaryButton, SecondaryButton, useTradeStyles } from "@/src/features/vehicle/trade/TradeParts";

export function OutcomeRail({ view, outcome }: { view: VehicleDetailView; outcome: TradeOutcome }) {
  const { sub, effectiveDealDone } = view;
  const s = useTradeStyles();
  const c = useThemeColors();
  const { draft, setDraft } = outcome;
  const summary = outcomeSummary(sub.deal, effectiveDealDone);
  const seg = (on: boolean) => ({ backgroundColor: on ? c.text : "transparent" });
  const segText = (on: boolean) => ({ color: on ? c.bg : c.text });
  return (
    <View style={[s.card, { padding: 18, gap: 12 }]} testID="trade-outcome-rail">
      <Text style={s.eyebrow}>Close the trade</Text>
      {outcome.committed && summary ? (
        <>
          <Text style={{ fontSize: 24, fontWeight: "800", color: c.text }} testID="trade-outcome-title">{summary.title}</Text>
          <Text style={[s.muted, { fontSize: 14 }]}>{summary.sub}</Text>
          {outcome.canRecord ? <SecondaryButton label="Change outcome" onPress={outcome.reopen} testID="trade-outcome-change" /> : null}
        </>
      ) : !outcome.canRecord ? (
        <Text style={[s.muted, { fontSize: 13 }]}>{validLine(sub)}. A manager on your dealership records the outcome.</Text>
      ) : (
        <>
          <Text style={[s.muted, { fontSize: 13 }]}>{validLine(sub)}</Text>
          <View style={[styles.seg, { borderColor: c.border }]} accessibilityRole="radiogroup">
            {([["done", "Deal done"], ["nodeal", "No deal"]] as const).map(([k, label], i) => (
              <Pressable key={k} onPress={() => setDraft({ outcome: k, final: null, reason: null })} accessibilityRole="radio"
                accessibilityState={{ selected: draft.outcome === k }} testID={`trade-outcome-${k}`}
                style={[styles.segBtn, seg(draft.outcome === k), i ? { borderLeftWidth: 1, borderLeftColor: c.border } : null]}>
                <Text style={[{ fontSize: 15, fontWeight: "700" }, segText(draft.outcome === k)]}>{label}</Text>
              </Pressable>
            ))}
          </View>
          {draft.outcome === "done" ? (
            <>
              <Text style={[s.eyebrow, { marginTop: 4 }]}>Who bought it?</Text>
              {outcome.options.map((o) => {
                const on = o.key === outcome.chosen.key;
                return (
                  <Pressable key={o.key} onPress={() => setDraft({ buyer: o.key, final: null })} accessibilityRole="radio"
                    accessibilityState={{ selected: on }} testID={`trade-buyer-${o.key}`}
                    style={[styles.buyer, { borderColor: on ? c.text : c.border }]}>
                    <View style={[styles.dot, { borderColor: c.lime, backgroundColor: on ? c.lime : "transparent" }]} />
                    <Text style={{ flex: 1, fontSize: 13, fontWeight: "500", color: c.text }} numberOfLines={1}>{o.name}</Text>
                    <Text style={[s.money, { fontSize: 14 }]}>{o.price ? formatZAR(o.price) : "Enter price"}</Text>
                  </Pressable>
                );
              })}
              <Text style={[s.eyebrow, { marginTop: 4 }]}>Agreed price</Text>
              <TextInput value={outcome.final ? formatMoneyString(String(outcome.final)) : ""} placeholder="R 0" keyboardType="numeric"
                onChangeText={(t) => { const n = parseInt(t.replace(/\D/g, ""), 10); setDraft({ final: Number.isNaN(n) ? 0 : n }); }}
                placeholderTextColor={c.textSecondary} accessibilityLabel="Agreed price" testID="trade-final-price"
                style={[styles.input, numberStyle, { color: c.text, borderColor: c.border, backgroundColor: c.inputBg }]} />
            </>
          ) : null}
          {draft.outcome === "nodeal" ? (
            <>
              <Text style={[s.eyebrow, { marginTop: 4 }]}>What happened?</Text>
              <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
                {NO_DEAL_REASONS.map((r) => {
                  const on = draft.reason === r;
                  return (
                    <Pressable key={r} onPress={() => setDraft({ reason: r })} accessibilityRole="radio" accessibilityState={{ selected: on }}
                      testID={`trade-reason-${r}`} style={[styles.chip, { borderColor: on ? c.text : c.border, backgroundColor: on ? c.limeTint : "transparent" }]}>
                      <Text style={{ fontSize: 12, color: c.text }}>{r}</Text>
                    </Pressable>
                  );
                })}
              </View>
            </>
          ) : null}
          <PrimaryButton label={outcome.saveLabel} onPress={outcome.save} disabled={outcome.cantSave} loading={outcome.saving}
            testID="trade-outcome-save" />
        </>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  seg: { flexDirection: "row", borderWidth: 1, borderRadius: radius.md, overflow: "hidden" },
  segBtn: { flex: 1, minHeight: 44, alignItems: "center", justifyContent: "center" },
  buyer: { flexDirection: "row", alignItems: "center", gap: 10, minHeight: 44, paddingHorizontal: 10, borderWidth: 1, borderRadius: radius.md },
  dot: { width: 12, height: 12, borderRadius: 6, borderWidth: 1.5 },
  chip: { minHeight: 32, justifyContent: "center", paddingHorizontal: 10, borderWidth: 1, borderRadius: radius.pill },
  input: { minHeight: 48, borderWidth: 1, borderRadius: radius.sm, paddingHorizontal: 12, fontSize: 20, fontWeight: "800" },
});
