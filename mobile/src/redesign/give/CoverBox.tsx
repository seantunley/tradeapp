/**
 * "Your cover" (#6c right column, #6d bottom bar): where the number sits against the TransUnion values, the input,
 * −5k / −1k / +1k / +5k, the terms (owner's decision: Subject to view or Firm, chosen here), Give cover and Decline.
 */
import React from "react";
import { StyleSheet, Text, View } from "react-native";

import { parseRand, rand, randK } from "../format";
import { body, heading } from "../fonts";
import { useTokens } from "../tokens";
import { Btn, Card, Field, Label, Seg } from "../ui";
import type { CarDetail, Terms } from "./useCarDetail";

const ADJ: [string, number][] = [["−5k", -5000], ["−1k", -1000], ["+1k", 1000], ["+5k", 5000]];
const TERMS = [{ key: "subject_to_view", label: "Subject to view" }, { key: "firm", label: "Firm" }];

/** The value band: TransUnion trade ±5% (one trade value, not a range), retail as a dashed line, your cover a diamond. */
function Band({ trade, retail, val }: { trade: number | null; retail: number | null; val: number | null }) {
  const t = useTokens();
  if (!trade) return null;
  const lo = trade * 0.95, hi = trade * 1.05;
  const vals = [lo, hi, retail ?? hi, val ?? trade];
  const mn = Math.min(...vals) * 0.97, mx = Math.max(...vals) * 1.02;
  const pc = (x: number) => `${((x - mn) / (mx - mn)) * 100}%` as const;
  return (
    <View style={{ height: 44 }}>
      <View style={[s.line, { backgroundColor: t.divider }]} />
      <View style={[s.band, { left: pc(lo), width: `${((hi - lo) / (mx - mn)) * 100}%`, borderColor: t.accent, backgroundColor: t.mode === "dark" ? "rgba(201,214,163,0.18)" : "rgba(86,100,58,0.18)" }]} />
      {retail ? <View style={[s.retail, { left: pc(retail), borderColor: t.muted }]} /> : null}
      {retail ? <Text style={[body(400), s.retailLabel, { left: pc(retail), color: t.muted }]}>RETAIL</Text> : null}
      {val ? <View style={[s.diamond, { left: pc(val), backgroundColor: t.text }]} /> : null}
      <Text style={[body(400), s.edge, { right: `${100 - ((lo - mn) / (mx - mn)) * 100}%`, color: t.muted }]}>{randK(lo)}</Text>
      <Text style={[body(400), s.edge, { left: pc(hi), paddingLeft: 4, color: t.muted }]}>{randK(hi)}</Text>
    </View>
  );
}

export function CoverBox({ d, label, onGive, onDecline, compact }: {
  d: CarDetail; label: string; onGive: () => void; onDecline: () => void; compact?: boolean;
}) {
  const t = useTokens();
  const sub = d.sub;
  const input = (
    <Field testID="cover-value" value={d.val ? rand(d.val) : ""} placeholder="R 0" keyboardType="number-pad" onChangeText={(v) => d.setVal(parseRand(v))}
      style={[heading(600), { fontSize: compact ? 26 : 32, minHeight: compact ? 52 : 58, borderRadius: compact ? 10 : 0 }]} />
  );
  const adj = (
    <View style={{ flexDirection: "row", gap: 6 }}>
      {ADJ.map(([l, n]) => <Btn key={l} label={l} onPress={() => d.adjust(n)} style={[{ flex: 1 }, compact && { minHeight: 40 }]} />)}
    </View>
  );
  const terms = <Seg size={14} options={TERMS} value={d.terms} onChange={(k) => d.setTerms(k as Terms)} testID="cover-terms" />;
  if (compact) {
    return (
      <View style={[s.bar, { borderTopColor: t.divider, backgroundColor: t.bg }]}>
        <View style={s.barHead}><Label>Your cover</Label><Text style={[body(400), { fontSize: 12, color: t.muted }]}>{d.hint}</Text></View>
        {input}
        {adj}
        {terms}
        <View style={{ flexDirection: "row", gap: 8 }}>
          <Btn label="Decline" onPress={onDecline} disabled={d.busy} style={{ width: 110, minHeight: 50 }} testID="cover-decline" />
          <Btn kind="primary" size={16} label={label} onPress={onGive} disabled={!d.val || d.busy} style={{ flex: 1, minHeight: 50 }} testID="cover-give" />
        </View>
      </View>
    );
  }
  return (
    <Card style={{ padding: 20, gap: 14 }}>
      <View style={s.head}><Label accent>Your cover</Label><Text style={[body(400), { fontSize: 13, color: t.text65 }]}>{d.hint}</Text></View>
      <Band trade={sub?.tu_values_trade ?? null} retail={sub?.tu_values_retail ?? null} val={d.val} />
      {input}
      {adj}
      {terms}
      <Btn kind="primary" size={16} label={label} onPress={onGive} disabled={!d.val || d.busy} style={{ paddingVertical: 12 }} testID="cover-give" />
      <Btn label="Decline this car" onPress={onDecline} disabled={d.busy} testID="cover-decline" />
      <Text style={[body(400), { fontSize: 12, lineHeight: 18.6, color: t.mode === "dark" ? "rgba(244,244,242,0.55)" : "rgba(12,12,12,0.55)" }]}>
        Blind: the submitting dealer sees your number; other dealers never do.
      </Text>
    </Card>
  );
}

const s = StyleSheet.create({
  head: { flexDirection: "row", justifyContent: "space-between", alignItems: "baseline" },
  line: { position: "absolute", left: 0, right: 0, top: 20, height: 1 },
  band: { position: "absolute", top: 12, height: 17, borderLeftWidth: 1, borderRightWidth: 1 },
  retail: { position: "absolute", top: 8, height: 25, borderLeftWidth: 1, borderStyle: "dashed" },
  retailLabel: { position: "absolute", top: 0, fontSize: 10, letterSpacing: 0.8, transform: [{ translateX: -16 }] },
  diamond: { position: "absolute", top: 13, width: 14, height: 14, marginLeft: -7, transform: [{ rotate: "45deg" }] },
  edge: { position: "absolute", top: 32, fontSize: 11, paddingRight: 4 },
  bar: { paddingTop: 12, paddingHorizontal: 16, paddingBottom: 22, borderTopWidth: 1, gap: 8 },
  barHead: { flexDirection: "row", justifyContent: "space-between", alignItems: "baseline" },
});
