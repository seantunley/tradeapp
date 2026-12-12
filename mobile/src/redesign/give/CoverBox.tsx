/**
 * "Your cover" (Car Feed #478, app.js coverInput / the open row's form): the gauge against the TransUnion values, the
 * cover field with −5k / −1k / +1k / +5k, Give cover and Decline this car. `compact` is the phone's docked bar. No
 * terms choice (#335).
 */
import React from "react";
import { StyleSheet, Text, View } from "react-native";

import { carValues, valueLabel } from "@/src/features/vehicle/tuAnswer";
import { parseRand, rand } from "../format";
import { body, tabular, TYPE } from "../fonts";
import { Gauge } from "../Gauge";
import { NavIcon } from "../NavIcon";
import { C } from "../tokens";
import { Btn, Field, Labelled } from "../ui";
import type { CarDetail } from "./useCarDetail";
import { coverGauge } from "./view";

const ADJ: [string, number][] = [["−5k", -5000], ["−1k", -1000], ["+1k", 1000], ["+5k", 5000]];
const group = (n: number) => String(n).replace(/\B(?=(\d{3})+(?!\d))/g, " ");

/** `hint`: where the cover sits, under the field (off where the gauge's caption already says it). */
export function CoverField({ d, hint = true }: { d: CarDetail; hint?: boolean }) {
  return (
    <>
      <Labelled label="Your cover" hint={(hint && d.hint) || undefined}>
        <Field testID="cover-value" prefix="R" value={d.val ? group(d.val) : ""} keyboardType="number-pad"
          onChangeText={(v) => d.setVal(parseRand(v))} style={TYPE.displaySm} />
      </Labelled>
      <View style={s.adj}>
        {ADJ.map(([l, n]) => <Btn key={l} small label={l} onPress={() => d.adjust(n)} style={{ flex: 1 }} accessibilityLabel={`${n > 0 ? "Add" : "Take off"} R ${Math.abs(n) / 1000} 000`} />)}
      </View>
    </>
  );
}

export function CoverBox({ d, label, onGive, onDecline, compact, inline, detail }: {
  d: CarDetail; label: string; onGive: () => void; onDecline?: () => void; compact?: boolean; inline?: boolean; detail?: boolean;
}) {
  const v = carValues(d.sub); // TransUnion's, or the estimate (its label is the hint's, #704)
  const g = coverGauge(v.trade, v.retail, d.val);
  if (inline || detail) {
    const difference = v.trade && d.val ? (100 * (d.val - v.trade)) / v.trade : null;
    const change = difference == null ? "—" : `${difference > 0 ? "+" : ""}${difference.toFixed(1)}%`;
    const privacy = detail ? "The submitting dealer sees your cover and name. Other dealers never do."
      : "The submitting dealer sees your cover and name, and other dealers never do.";
    const values = (
      <View style={[s.values, detail && s.detailValues]}>
        <View style={s.value}>
          <Text style={[s.inlineText, detail && s.detailValueLabel]}>{!detail && v.trade != null && !v.estimate ? "TransUnion trade" : valueLabel("trade", v.estimate)}</Text>
          <Text style={[s.amount, detail && s.detailAmount]}>{rand(v.trade)}</Text>
        </View>
        <View style={[s.value, s.retail]}>
          <Text style={[s.inlineText, detail && s.detailValueLabel]}>{!detail && v.retail != null && !v.estimate ? "TransUnion retail" : valueLabel("retail", v.estimate)}</Text>
          <Text style={[s.amount, detail && s.detailAmount]}>{rand(v.retail)}</Text>
        </View>
      </View>
    );
    return (
      <View style={detail ? s.detail : s.inline}>
        {detail ? <Text style={s.detailPrivacy}>{privacy}</Text> : values}
        <View style={{ gap: 4 }}>
          {detail ? null : <Text style={s.inlineText}>Your cover</Text>}
          <View style={s.stepper}>
            <View style={s.inlineField}>
              <Text style={[s.amount, s.currency, detail && s.detailInputText]} pointerEvents="none">R</Text>
              <Field testID="cover-value" accessibilityLabel="Your cover" value={d.val ? group(d.val) : ""} keyboardType="number-pad"
                onChangeText={n => d.setVal(parseRand(n))} style={[s.inlineInput, detail && s.detailInput]} />
            </View>
            <Btn small label="−" accessibilityLabel="Take off R 1 000" onPress={() => d.adjust(-1000)} style={[s.adjust, detail && s.detailAdjust]} textStyle={s.stepSymbol} />
            <Btn small label="+" accessibilityLabel="Add R 1 000" onPress={() => d.adjust(1000)} style={[s.adjust, detail && s.detailAdjust]} textStyle={s.stepSymbol} />
          </View>
        </View>
        <View style={[s.insight, detail && s.detailInsight]}>
          {g ? <View style={detail ? s.detailDial : s.dial}>
            <Gauge width={detail ? 174 : 164} min={g.min} max={g.max} lo={g.lo} hi={g.hi} val={v.trade ?? undefined} retail={v.retail ?? undefined} amount={d.val ?? v.trade ?? 0}
              title="Your cover" caption={change} coverComparison={{ estimated: v.estimate, hasAmount: difference != null }} />
          </View> : null}
          {detail ? values : (
            <View style={[s.privacy, g && s.privacyDivider]}>
              <NavIcon name="info" size={15} color={C.paper} />
              <Text style={s.privacyText}>{privacy}</Text>
            </View>
          )}
        </View>
        {d.val != null && v.retail != null && d.val > v.retail ? <Text style={[s.inlineText, { color: C.amber }]}>{d.hint}</Text> : null}
        <View style={s.inlineActions}>
          {onDecline ? <Btn small kind="graphite" label="Decline this car" onPress={onDecline} disabled={d.busy} style={[s.action, detail && s.detailAction]} textStyle={detail ? s.detailActionText : s.actionText} testID="cover-decline" /> : null}
          <Btn small kind="primary" label={label} onPress={onGive} disabled={!d.val || d.busy} style={[s.action, detail && s.detailPrimary]} textStyle={detail ? s.detailActionText : s.actionText} testID="cover-give" />
        </View>
      </View>
    );
  }
  if (compact) {
    return (
      <View style={s.bar}>
        <CoverField d={d} />
        <View style={{ flexDirection: "row", gap: 8 }}>
          {onDecline ? <Btn label="Decline" onPress={onDecline} disabled={d.busy} style={{ width: 120 }} testID="cover-decline" /> : null}
          <Btn kind="primary" label={label} onPress={onGive} disabled={!d.val || d.busy} style={{ flex: 1 }} testID="cover-give" />
        </View>
      </View>
    );
  }
  // desktop.css `.ex form.stack`: the gauge beside the field, stepper and blind wording; Decline under the gauge.
  return (
    <View style={{ gap: 12 }}>
      <View style={s.two}>
        <View style={{ width: 200 }}>
          {g ? (
            <Gauge compact width={200} min={g.min} max={g.max} lo={g.lo} hi={g.hi} val={v.trade ?? undefined} retail={v.retail ?? undefined} amount={d.val ?? v.trade ?? 0}
              title="Your cover" hasAmount={!!d.val} caption={d.val ? d.hint : "Type your cover"} />
          ) : null}
        </View>
        <View style={{ flex: 1, minWidth: 0, gap: 12 }}>
          <CoverField d={d} hint={!g} />
          <Text style={[TYPE.textSm, { color: C.sand }]}>The dealer who loaded the car sees your number and your name; other dealers never do.</Text>
        </View>
      </View>
      <View style={s.two}>
        {onDecline ? <Btn label="Decline this car" onPress={onDecline} disabled={d.busy} style={{ width: 200 }} testID="cover-decline" /> : null}
        <Btn kind="primary" label={label} onPress={onGive} disabled={!d.val || d.busy} style={{ flex: 1 }} testID="cover-give" />
      </View>
    </View>
  );
}

const s = StyleSheet.create({
  inline: { flexGrow: 1, justifyContent: "space-between", gap: 8 },
  detail: { gap: 8 },
  detailPrivacy: { ...TYPE.textXs, color: C.paper },
  values: { flexDirection: "row" },
  detailValues: { flex: 1, minWidth: 218, borderLeftWidth: 1, borderColor: C.mist, paddingLeft: 6 },
  value: { flex: 1, gap: 1, paddingHorizontal: 6 },
  retail: { borderLeftWidth: 1, borderLeftColor: C.mist, paddingLeft: 12 },
  inlineText: { ...body(500), color: C.paper, fontSize: 12, lineHeight: 15 },
  detailValueLabel: { fontSize: 13, lineHeight: 17 },
  amount: { ...body(700), ...tabular, color: C.white, fontSize: 18, lineHeight: 21 },
  detailAmount: { lineHeight: 23 },
  stepper: { flexDirection: "row", alignItems: "center", gap: 7 },
  inlineField: { flex: 1, minWidth: 0, justifyContent: "center" },
  currency: { position: "absolute", left: 10, zIndex: 1 },
  inlineInput: { ...body(700), ...tabular, minHeight: 35, paddingVertical: 4, paddingLeft: 29, paddingRight: 8, borderRadius: 7, fontSize: 18 },
  detailInputText: { fontSize: 20, lineHeight: 24 },
  detailInput: { minHeight: 37, paddingLeft: 30, fontSize: 20 },
  adjust: { minHeight: 32, width: 32, borderRadius: 7, borderColor: C.fog, paddingHorizontal: 0 },
  detailAdjust: { minHeight: 34, width: 34 },
  stepSymbol: { fontSize: 20, lineHeight: 22 },
  insight: { flexDirection: "row", alignItems: "center", gap: 9 },
  detailInsight: { flexWrap: "wrap", justifyContent: "center" },
  dial: { flex: 0.95, minWidth: 126, alignItems: "center" },
  detailDial: { flex: 0.9, minWidth: 132, alignItems: "center" },
  privacy: { flex: 1, flexDirection: "row", gap: 5, paddingVertical: 5 },
  privacyDivider: { borderLeftWidth: 1, borderColor: C.mist, paddingLeft: 7 },
  privacyText: { flex: 1, ...body(400), color: C.paper, fontSize: 11, lineHeight: 15 },
  inlineActions: { flexDirection: "row", gap: 7 },
  action: { flex: 1, minHeight: 32, borderRadius: 7, paddingHorizontal: 4 },
  actionText: { fontSize: 12, lineHeight: 16 },
  detailAction: { minHeight: 35 },
  detailPrimary: { minHeight: 35, backgroundColor: C.green, borderColor: C.green },
  detailActionText: { fontSize: 13, lineHeight: 18 },
  adj: { flexDirection: "row", gap: 8 },
  two: { flexDirection: "row", alignItems: "flex-start", gap: 20 },
  bar: { paddingTop: 12, paddingHorizontal: 18, paddingBottom: 18, borderTopWidth: 1, borderTopColor: C.mist, backgroundColor: C.ink, gap: 10 },
});
