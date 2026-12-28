/**
 * "Your cover" (Car Feed #478, app.js coverInput / the open row's form): the gauge against the TransUnion values, the
 * cover field with −5k / −1k / +1k / +5k, Give cover and Decline this car. `compact` is the phone's docked bar. No
 * terms choice (#335).
 */
import React from "react";
import Lock from "lucide-react-native/icons/lock";
import Minus from "lucide-react-native/icons/minus";
import Plus from "lucide-react-native/icons/plus";
import { StyleSheet, Text, type TextInput, View, type ViewStyle } from "react-native";

import { carValues, tuGuide, valueLabel } from "@/src/features/vehicle/tuAnswer";
import { dayMonth, rand } from "../format";
import { body, tabular, TYPE } from "../fonts";
import { Gauge } from "../Gauge";
import { EstimateTag } from "../InfoTip";
import { valueTip } from "../keyTerms";
import { phone } from "../Phone";
import { C, CONTROL } from "../tokens";
import { TransUnionLogo } from "../TransUnionLogo";
import { Btn, Labelled, RandField } from "../ui";
import { BAND_COLOR } from "../vehicle/desktopModel";
import { ds } from "../vehicle/desktopStyles";
import { Figure } from "../vehicle/detailDesktop";
import type { CarDetail } from "./useCarDetail";
import { bandSide, coverGauge } from "./view";

const ADJ: [string, number][] = [["−5k", -5000], ["−1k", -1000], ["+1k", 1000], ["+5k", 5000]];

/** `hint`: where the cover sits, under the field (off where the gauge's caption already says it). */
export function CoverField({ d, hint = true }: { d: CarDetail; hint?: boolean }) {
  return (
    <>
      <Labelled label="Your cover" hint={(hint && d.hint) || undefined}>
        <RandField testID="cover-value" value={d.val} onValue={d.setVal} style={TYPE.displaySm} />
      </Labelled>
      <View style={s.adj}>
        {ADJ.map(([l, n]) => <Btn key={l} small label={l} onPress={() => d.adjust(n)} style={{ flex: 1 }} accessibilityLabel={`${n > 0 ? "Add" : "Take off"} R ${Math.abs(n) / 1000} 000`} />)}
      </View>
    </>
  );
}

/** The desktop page's reference figures, over the amount they are compared with: their source and date, then trade, retail and
 *  the new list price. */
export function ReferenceValues({ sub }: { sub: CarDetail["sub"] }) {
  const v = carValues(sub);
  return (
    <View style={s.references} testID="tu-strip">
      <View style={s.source}>
        {v.estimate ? <View testID="spec-estimate"><EstimateTag answered={v.answered} wrap /></View>
          : v.trade != null || v.retail != null ? <TransUnionLogo height={26} color={C.white} />
          : <Text style={ds.label}>Reference figures unavailable</Text>}
        {sub?.tu_values_fetched_at ? <Text style={ds.label}>{[tuGuide(sub), `Updated ${dayMonth(sub.tu_values_fetched_at)}`].filter(Boolean).join(" · ")}</Text> : null}
      </View>
      <View style={s.figures}>
        {(["trade", "retail"] as const).map(key => <View key={key} style={[s.figure, key === "retail" ? [s.next, { zIndex: 1 }] : { zIndex: 2 }]}>
          <Figure label={valueLabel(key, v.estimate)} value={rand(v[key])} tip={valueTip(key, v.estimate, v.answered)} />
        </View>)}
        <View style={[s.figure, s.next]}><Figure label="New list price" value={rand(sub?.tu_values_list_price)} /></View>
      </View>
    </View>
  );
}

/** The amount against trade. `row`, on the desktop page, keeps its place before there is an amount. */
function CoverDifference({ d, row }: { d: CarDetail; row?: boolean }) {
  const { trade, retail, estimate } = carValues(d.sub ?? d.opening);
  const base = estimate ? "estimated trade" : "trade";
  const diff = d.val && trade ? d.val - trade : null;
  const warning = !!(d.val && retail && d.val > retail);
  const tone = d.val && trade ? { color: BAND_COLOR[bandSide(d.val, trade)] } : null;
  if (row) return (
    <View accessibilityLiveRegion="polite">
      <View style={s.against}>
        <Text style={[ds.label, s.againstText]}>{estimate ? "vs estimated trade" : "vs trade value"}</Text>
        <Text testID="cover-difference" style={[s.againstText, body(700), { color: C.sand }, tone]}>
          {diff == null ? "—" : diff === 0 ? "At " + base : (diff < 0 ? "↘  " : "↗  ") + rand(Math.abs(diff)) + (diff < 0 ? " below " : " above ") + base}
        </Text>
      </View>
      {warning ? <Text style={[ds.small, s.amber]}>{d.hint}</Text> : null}
    </View>
  );
  return (
    <View accessibilityLiveRegion="polite">
      {diff != null ? <Text testID="cover-difference" style={[s.delta, tone]}>
        {diff === 0 ? "At " + base : (diff < 0 ? "↘  " : "↗  ") + rand(Math.abs(diff)) + (diff < 0 ? " below " : " above ") + base}
      </Text> : null}
      {warning ? <Text style={[s.detailLabel, s.amber]}>{d.hint}</Text> : null}
    </View>
  );
}

export function CoverBox({ d, label, onGive, onDecline, compact, onSkip, app, amountRef }: {
  amountRef?: React.Ref<TextInput>;
  d: CarDetail; label: string; onGive: () => void; onDecline?: () => void; compact?: boolean; onSkip?: () => void; app?: boolean;
}) {
  const v = carValues(d.sub); // TransUnion's, or the estimate (its label is the hint's, #704)
  const g = coverGauge(v.trade, v.retail, d.val);
  if (app || onSkip) {
    const stepper = (
      <View style={[s.stepper, onSkip && { gap: 8 }]}>
        <View style={s.inlineField}>
          <Text style={[s.amount, s.currency, s.detailAmount, onSkip && s.wideCurrency]} pointerEvents="none">R</Text>
          <RandField ref={amountRef} testID="cover-value" accessibilityLabel="Your cover" prefix={undefined} placeholder={"Amount"}
            value={d.val} onValue={d.setVal} style={[s.inlineInput, s.detailInput, onSkip && s.wideInput]} />
        </View>
        <Btn small label={onSkip ? <Minus size={20} color={C.white} aria-hidden /> : "−"} accessibilityLabel="Take off R 1 000" onPress={() => d.adjust(-1000)} style={[s.adjust, app && s.appAdjust, onSkip && s.wideAdjust]} textStyle={s.stepSymbol} />
        <Btn small label={onSkip ? <Plus size={20} color={C.white} aria-hidden /> : "+"} accessibilityLabel="Add R 1 000" onPress={() => d.adjust(1000)} style={[s.adjust, app && s.appAdjust, onSkip && s.wideAdjust]} textStyle={s.stepSymbol} />
      </View>
    );
    if (app) return (
      <View style={{ gap: 10 }}>
        {stepper}
        <CoverDifference d={d} />
        <Btn kind="primary" label="Review cover  →" accessibilityLabel="Review cover" onPress={onGive}
          disabled={d.loading || !d.canPlace || !d.val || d.busy} style={[phone.btn, phone.primary]} testID="cover-give" />
      </View>
    );
    return (
      <>
        <View style={{ gap: 7 }}>
          {stepper}
          <CoverDifference d={d} row />
        </View>
        <View style={{ gap: 10 }}>
          <View style={s.lock}>
            <Lock size={14} color={C.paper} aria-hidden />
            <Text style={[ds.text, { flex: 1, fontSize: 12.5 }]}>Only the submitting dealer sees your name and cover.</Text>
          </View>
          <View style={[s.inlineActions, { gap: 10 }]}>
            {onDecline ? <Btn label="Decline" accessibilityLabel="Decline this car" onPress={onDecline} disabled={d.busy} style={s.detailAction} textStyle={ds.buttonText} testID="cover-decline" /> : null}
            <Btn label="Skip" onPress={onSkip} disabled={d.busy} style={s.detailAction} textStyle={ds.buttonText} testID="cover-skip" />
            <Btn kind="primary" label="Review cover  →" accessibilityLabel="Review cover" onPress={onGive} disabled={!d.val || d.busy}
              style={[s.detailAction, s.detailPrimary, !d.val && s.detailOff]} textStyle={[s.detailActionText, !d.val && { color: "#B9CFC3" }]} testID="cover-give" />
          </View>
        </View>
      </>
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
              title="Your cover" caption={d.val ? d.hint : "Type your cover"} />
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
  // Above the amount below it, so its ⓘ opens over it.
  references: { gap: 8, zIndex: 3 },
  source: { flexDirection: "row", alignItems: "flex-end", justifyContent: "space-between", gap: 8, zIndex: 2 },
  figures: { flexDirection: "row", gap: 12 },
  figure: { flexGrow: 1, flexShrink: 1, flexBasis: "30%", minWidth: 0 },
  next: { borderLeftWidth: 1, borderColor: C.mist, paddingLeft: 12 },
  against: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 10, minHeight: 34 },
  againstText: { fontSize: 13.5, lineHeight: 18 },
  lock: { flexDirection: "row", alignItems: "center", gap: 8 },
  detailLabel: { ...body(400), color: C.paper, fontSize: 15, lineHeight: 20 },
  delta: { ...body(600), fontSize: 17, lineHeight: 21, paddingLeft: 6 },
  amber: { color: C.amber },
  values: { flexDirection: "row" },
  value: { flex: 1, gap: 1, paddingHorizontal: 6 },
  retail: { borderLeftWidth: 1, borderLeftColor: C.mist, paddingLeft: 12 },
  labelRow: { flexDirection: "row", alignItems: "center", marginVertical: -6 },
  inlineText: { ...body(500), color: C.paper, fontSize: 12, lineHeight: 15 },
  amount: { ...body(700), ...tabular, color: C.white, fontSize: 18, lineHeight: 21 },
  detailAmount: { ...body(700), ...tabular, fontSize: 23, lineHeight: 28, color: C.white },
  stepper: { flexDirection: "row", alignItems: "center", gap: 7 },
  inlineField: { flex: 1, minWidth: 0, justifyContent: "center" },
  currency: { position: "absolute", left: 10, zIndex: 1 },
  inlineInput: { ...body(700), ...tabular, minHeight: 35, paddingVertical: 4, paddingLeft: 29, paddingRight: 8, borderRadius: 7, fontSize: 18 },
  detailInput: { minHeight: 44, paddingLeft: 33, fontSize: 24, lineHeight: 30, borderColor: C.fog },
  adjust: { minHeight: 32, width: 32, borderRadius: 7, borderColor: C.fog, paddingHorizontal: 0 },
  appAdjust: { width: 46, minHeight: 46, backgroundColor: C.slate },
  wideCurrency: { left: 14 },
  wideInput: { minHeight: 56, paddingLeft: 38, borderRadius: 9, borderWidth: 1.5, borderColor: C.green, backgroundColor: C.void },
  wideAdjust: { width: 56, minHeight: 56, borderRadius: 9, borderColor: CONTROL.edge },
  stepSymbol: { fontSize: 20, lineHeight: 22 },
  insight: { flexDirection: "row", alignItems: "center", gap: 9 },
  dial: { flex: 0.95, minWidth: 126, alignItems: "center" },
  privacy: { flex: 1, flexDirection: "row", gap: 5, paddingVertical: 5 },
  privacyDivider: { borderLeftWidth: 1, borderColor: C.mist, paddingLeft: 7 },
  privacyText: { flex: 1, ...body(400), color: C.paper, fontSize: 11, lineHeight: 15 },
  inlineActions: { flexDirection: "row", gap: 7 },
  action: { flex: 1, minHeight: 32, borderRadius: 7, paddingHorizontal: 4 },
  actionText: { fontSize: 12, lineHeight: 16 },
  detailAction: { flex: 1, minHeight: 44, borderRadius: 8, paddingHorizontal: 6, paddingVertical: 5 },
  detailPrimary: { flex: 1.7 },
  // Until there is an amount: quiet, and still readable.
  detailOff: { opacity: 1, backgroundColor: "#2C4A3C", borderColor: "#2C4A3C", backgroundImage: "none", boxShadow: "none" } as ViewStyle,
  detailActionText: { ...body(700), fontSize: 14, lineHeight: 18 },
  adj: { flexDirection: "row", gap: 8 },
  two: { flexDirection: "row", alignItems: "flex-start", gap: 20 },
  bar: { paddingTop: 12, paddingHorizontal: 18, paddingBottom: 18, borderTopWidth: 1, borderTopColor: C.mist, backgroundColor: C.ink, gap: 10 },
});
