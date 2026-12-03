/**
 * 1d's outcome sheet, one step at a time: "How did it end?" (Deal done / No deal) → "Who bought it?" (tap a row to
 * advance) → "Agreed price" (pre-filled with the cover) → Save; or → "What happened?" (a reason) → Save: no deal.
 */
import React from "react";
import { KeyboardAvoidingView, Modal, Platform, Pressable as RNPressable, StyleSheet, Text, TextInput, View } from "react-native";
import { Pressable } from "@/src/components/HapticButtons";
import { numberStyle, radius, shadows, useThemeColors } from "@/src/theme";
import { formatZAR } from "@/src/utils/format";
import { formatMoneyString } from "@/src/features/vehicle/vehicleTypes";
import { NO_DEAL_REASONS } from "@/src/features/vehicle/trade/tradeModel";
import type { TradeOutcome } from "@/src/features/vehicle/trade/useTradeOutcome";
import { GhostButton, PrimaryButton, useTradeStyles } from "@/src/features/vehicle/trade/TradeParts";

const TITLE = { outcome: "How did it end?", buyer: "Who bought it?", price: "Agreed price", reason: "What happened?" };

export function OutcomeSheet({ outcome }: { outcome: TradeOutcome }) {
  const s = useTradeStyles();
  const c = useThemeColors();
  const { sheet, draft, setDraft } = outcome;
  const back = () => sheet.setStep(sheet.step === "price" ? "buyer" : "outcome");
  return (
    <Modal visible={sheet.open} transparent animationType="slide" onRequestClose={sheet.close}>
      <KeyboardAvoidingView behavior={Platform.OS === "ios" ? "padding" : undefined} style={{ flex: 1, justifyContent: "flex-end" }}>
        <RNPressable style={[StyleSheet.absoluteFill, { backgroundColor: c.overlay }]} onPress={sheet.close} accessibilityLabel="Close" />
        <View style={[styles.sheet, shadows.soft, { backgroundColor: c.bg, borderTopColor: c.border }]} testID="trade-outcome-sheet">
          <View style={[styles.grabber, { backgroundColor: c.border }]} />
          <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
            {sheet.step !== "outcome" ? <GhostButton label="Back" onPress={back} /> : null}
            <Text style={{ flex: 1, fontSize: 22, fontWeight: "800", color: c.text }}>{TITLE[sheet.step]}</Text>
          </View>
          {sheet.step === "outcome" ? (
            <>
              <Choice title="Deal done" sub="Sold to a dealer. Tell us which one." testID="trade-sheet-done"
                onPress={() => { setDraft({ outcome: "done", final: null, reason: null }); sheet.setStep("buyer"); }} />
              <Choice title="No deal" sub="It didn't trade." testID="trade-sheet-nodeal"
                onPress={() => { setDraft({ outcome: "nodeal", buyer: null, final: null }); sheet.setStep("reason"); }} />
            </>
          ) : null}
          {sheet.step === "buyer" ? outcome.options.map((o) => (
            <Pressable key={o.key} testID={`trade-sheet-buyer-${o.key}`} accessibilityRole="button"
              onPress={() => { setDraft({ buyer: o.key, final: null }); sheet.setStep("price"); }}
              style={[styles.row, { borderColor: o.key === draft.buyer ? c.text : c.border }]}>
              <View style={{ flex: 1, minWidth: 0 }}>
                <Text style={{ fontSize: 15, fontWeight: "700", color: c.text }}>{o.name}</Text>
                {o.sub ? <Text style={[s.muted, { fontSize: 12 }]} numberOfLines={1}>{o.sub}</Text> : null}
              </View>
              <Text style={[s.money, { fontSize: 16 }]}>{o.price ? formatZAR(o.price) : "Enter price"}</Text>
            </Pressable>
          )) : null}
          {sheet.step === "price" ? (
            <>
              <Text style={[s.muted, { fontSize: 13 }]}>
                {outcome.chosen.key === "stock" ? "Kept for your stock." : `Sold to ${outcome.chosen.name}.`} Confirm the price you agreed.
              </Text>
              <TextInput value={outcome.final ? formatMoneyString(String(outcome.final)) : ""} placeholder="R 0" keyboardType="numeric"
                onChangeText={(t) => { const n = parseInt(t.replace(/\D/g, ""), 10); setDraft({ final: Number.isNaN(n) ? 0 : n }); }}
                placeholderTextColor={c.textSecondary} accessibilityLabel="Agreed price" testID="trade-sheet-price" autoFocus
                style={[styles.price, numberStyle, { color: c.text, borderColor: c.border, backgroundColor: c.inputBg }]} />
              <PrimaryButton label="Save: deal done" onPress={outcome.save} disabled={outcome.cantSave} loading={outcome.saving} testID="trade-sheet-save" />
            </>
          ) : null}
          {sheet.step === "reason" ? (
            <>
              {NO_DEAL_REASONS.map((r) => (
                <Pressable key={r} testID={`trade-sheet-reason-${r}`} accessibilityRole="radio" accessibilityState={{ selected: draft.reason === r }}
                  onPress={() => setDraft({ reason: r })}
                  style={[styles.reason, { borderColor: draft.reason === r ? c.text : c.border, backgroundColor: draft.reason === r ? c.limeTint : "transparent" }]}>
                  <Text style={{ fontSize: 14, color: c.text }}>{r}</Text>
                </Pressable>
              ))}
              <PrimaryButton label="Save: no deal" onPress={outcome.save} disabled={outcome.cantSave} loading={outcome.saving} testID="trade-sheet-save" />
            </>
          ) : null}
        </View>
      </KeyboardAvoidingView>
    </Modal>
  );
}

function Choice({ title, sub, onPress, testID }: { title: string; sub: string; onPress: () => void; testID: string }) {
  const s = useTradeStyles();
  const c = useThemeColors();
  return (
    <Pressable onPress={onPress} testID={testID} accessibilityRole="button" style={[styles.choice, { borderColor: c.border }]}>
      <Text style={{ fontSize: 20, fontWeight: "800", color: c.text }}>{title}</Text>
      <Text style={[s.muted, { fontSize: 13 }]}>{sub}</Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  sheet: { borderTopWidth: StyleSheet.hairlineWidth, borderTopLeftRadius: radius.lg, borderTopRightRadius: radius.lg, padding: 16, paddingBottom: 28, gap: 12 },
  grabber: { width: 40, height: 3, borderRadius: 2, alignSelf: "center" },
  choice: { borderWidth: 1, borderRadius: radius.md, padding: 16, gap: 2 },
  row: { flexDirection: "row", alignItems: "center", gap: 10, minHeight: 48, paddingHorizontal: 12, paddingVertical: 8, borderWidth: 1, borderRadius: radius.md },
  reason: { minHeight: 44, justifyContent: "center", paddingHorizontal: 12, borderWidth: 1, borderRadius: radius.md },
  price: { minHeight: 58, borderWidth: 1, borderRadius: radius.sm, paddingHorizontal: 12, fontSize: 30, fontWeight: "800" },
});
