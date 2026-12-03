/**
 * 1g's right column: "Your cover" (the band from TransUnion trade to retail with your number on it, a hint, the big
 * number, −5k −1k +1k +5k, Give cover, Decline this car, the blind-cover footnote), then TransUnion's vehicle values
 * and the live listings.
 */
import React, { useState } from "react";
import { StyleSheet, Text, TextInput, View } from "react-native";
import { Pressable } from "@/src/components/HapticButtons";
import { numberStyle, radius, useThemeColors } from "@/src/theme";
import { formatZAR } from "@/src/utils/format";
import { CheckLiveListingsCard } from "@/src/components/vehicle/CheckLiveListingsCard";
import LiveListingsModal, { type LiveListingsBrand } from "@/src/components/vehicle/modals/LiveListingsModal";
import { PrimaryButton, SecondaryButton, useTradeStyles } from "@/src/features/vehicle/trade/TradeParts";
import { coverHint, rangeMarks, STEPS, stepLabel } from "@/src/features/givecover/giveModel";
import type { GiveCover } from "@/src/features/givecover/useGiveCover";

export function CoverBox({ g }: { g: GiveCover }) {
  const s = useTradeStyles();
  const c = useThemeColors();
  const sub = g.focus!.sub;
  const trade = sub.tu_values_trade ?? sub.market_values?.trade_price_zar;
  const retail = sub.tu_values_retail ?? sub.market_values?.retail_price_zar;
  const marks = rangeMarks(g.value, trade, retail);
  const given = !!g.focus?.myCover;
  return (
    <View style={[s.card, { padding: 18, gap: 12 }]} testID="give-cover-box">
      <Text style={s.eyebrow}>Your cover</Text>
      {marks ? (
        <View style={{ height: 26, justifyContent: "center" }} accessibilityLabel="Your number against trade and retail">
          <View style={{ position: "absolute", left: `${(marks.trade ?? 0) * 100}%`, right: `${(1 - (marks.retail ?? 1)) * 100}%`, height: 10, backgroundColor: c.limeTint, borderWidth: 1, borderColor: c.lime }} />
          {marks.retail != null ? <View style={{ position: "absolute", left: `${marks.retail * 100}%`, height: 22, borderLeftWidth: 1, borderStyle: "dashed", borderColor: c.textSecondary }} /> : null}
          {marks.value != null ? <View style={[styles.diamond, { left: `${marks.value * 100}%`, backgroundColor: c.text }]} /> : null}
        </View>
      ) : null}
      <Text style={[s.muted, { fontSize: 13 }]} testID="give-cover-hint">{coverHint(g.value, trade, retail)}</Text>
      <TextInput value={g.value ? formatZAR(g.value) : ""} placeholder="R 0" keyboardType="numeric" accessibilityLabel="Your cover"
        onChangeText={(t) => { const n = parseInt(t.replace(/\D/g, ""), 10); g.setValue(Number.isNaN(n) ? null : n); }}
        placeholderTextColor={c.textSecondary} testID="give-cover-input"
        style={[styles.input, numberStyle, { color: c.text, borderColor: c.border, backgroundColor: c.inputBg }]} />
      <View style={{ flexDirection: "row", gap: 6 }}>
        {STEPS.map((d) => (
          <Pressable key={d} onPress={() => g.setValue(Math.max(0, (g.value || 0) + d))} accessibilityRole="button"
            accessibilityLabel={`${d < 0 ? "Minus" : "Plus"} R${Math.abs(d)}`} style={[styles.step, { borderColor: c.border }]}>
            <Text style={{ fontSize: 13, fontWeight: "700", color: c.text }}>{stepLabel(d)}</Text>
          </Pressable>
        ))}
      </View>
      <PrimaryButton label={g.value ? `${given ? "Update cover" : "Give cover"} · ${formatZAR(g.value)}` : "Give cover"}
        onPress={() => g.give()} disabled={!g.value} loading={g.busy === "give"} testID="give-cover-give" />
      {!given ? <SecondaryButton label="Decline this car" onPress={g.decline} disabled={!!g.busy} testID="give-cover-decline" /> : null}
      <Text style={[s.muted, { fontSize: 12 }]}>
        {`Blind: the submitting dealer sees your number; other dealers never do.${given ? "" : ` Your first cover on a car costs ${formatZAR(g.focus?.costZar ?? 10)}.`}`}
      </Text>
    </View>
  );
}

export function TransUnionPanel({ sub }: { sub: any }) {
  const s = useTradeStyles();
  const c = useThemeColors();
  const [brand, setBrand] = useState<LiveListingsBrand>("autotrader");
  const [open, setOpen] = useState(false);
  const rows: [string, string][] = [
    ["M&M code", sub.tu_values_mm_code || sub.mm_code || "—"],
    ["New list price", sub.tu_values_list_price ? formatZAR(sub.tu_values_list_price) : "—"],
    ["Trade value", sub.tu_values_trade ? formatZAR(sub.tu_values_trade) : "—"],
    ["Retail value", sub.tu_values_retail ? formatZAR(sub.tu_values_retail) : "—"],
  ];
  return (
    <View style={[s.card, { padding: 18, gap: 10 }]} testID="give-cover-tu">
      <Text style={{ fontSize: 16, fontWeight: "800", color: c.text }}>TransUnion · Vehicle values</Text>
      {rows.map(([k, v]) => (
        <View key={k} style={{ flexDirection: "row", justifyContent: "space-between", paddingVertical: 4, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: c.border }}>
          <Text style={s.eyebrow}>{k}</Text>
          <Text style={[s.money, { fontSize: 14 }]}>{v}</Text>
        </View>
      ))}
      <Text style={[s.muted, { fontSize: 12 }]}>
        {sub.tu_values_fetched_at ? `Last updated ${new Date(sub.tu_values_fetched_at).toLocaleString("en-ZA", { dateStyle: "medium", timeStyle: "short" })}` : "Not fetched yet"}
      </Text>
      <CheckLiveListingsCard colors={c} onOpen={(b) => { setBrand(b); setOpen(true); }} />
      <LiveListingsModal visible={open} brand={brand} onBrandChange={setBrand} onClose={() => setOpen(false)} colors={c}
        make={sub.make_name} model={sub.model_name} derivative={sub.derivative_name} fuelType={sub.fuel_type}
        transmission={sub.transmission} year={sub.year_of_production ?? sub.year}
        yearFrom={sub.variant_manufacture_range?.min ?? null} yearTo={sub.variant_manufacture_range?.max ?? null} />
    </View>
  );
}

const styles = StyleSheet.create({
  diamond: { position: "absolute", width: 12, height: 12, marginLeft: -6, transform: [{ rotate: "45deg" }] },
  input: { minHeight: 56, borderWidth: 1, borderRadius: radius.sm, paddingHorizontal: 12, fontSize: 32, fontWeight: "800" },
  step: { flex: 1, minHeight: 40, alignItems: "center", justifyContent: "center", borderWidth: 1, borderRadius: radius.sm },
});
