/**
 * "Your cover" (Car Feed #478, app.js coverInput / the open row's form): the gauge against the TransUnion values, the
 * cover field with −5k / −1k / +1k / +5k, Give cover and Decline this car. `compact` is the phone's docked bar. No
 * terms choice (#335).
 */
import React from "react";
import { StyleSheet, Text, View } from "react-native";

import { parseRand, rand } from "../format";
import { TYPE } from "../fonts";
import { Gauge } from "../Gauge";
import { C, useDesk } from "../tokens";
import { Btn, Field, Labelled } from "../ui";
import type { CarDetail } from "./useCarDetail";
import { coverGauge } from "./view";

const ADJ: [string, number][] = [["−5k", -5000], ["−1k", -1000], ["+1k", 1000], ["+5k", 5000]];
const group = (n: number) => String(n).replace(/\B(?=(\d{3})+(?!\d))/g, " ");

export function CoverField({ d }: { d: CarDetail }) {
  return (
    <>
      <Labelled label="Your cover" hint={d.hint || undefined}>
        <Field testID="cover-value" prefix="R" value={d.val ? group(d.val) : ""} placeholder="0" keyboardType="number-pad"
          onChangeText={(v) => d.setVal(parseRand(v))} style={TYPE.displaySm} />
      </Labelled>
      <View style={s.adj}>
        {ADJ.map(([l, n]) => <Btn key={l} small label={l} onPress={() => d.adjust(n)} style={{ flex: 1 }} accessibilityLabel={`${n > 0 ? "Add" : "Take off"} R ${Math.abs(n) / 1000} 000`} />)}
      </View>
    </>
  );
}

export function CoverBox({ d, label, onGive, onDecline, compact }: {
  d: CarDetail; label: string; onGive: () => void; onDecline: () => void; compact?: boolean;
}) {
  const desk = useDesk();
  const sub = d.sub;
  const g = coverGauge(sub?.tu_values_trade, sub?.tu_values_retail, d.val);
  if (compact) {
    return (
      <View style={s.bar}>
        <CoverField d={d} />
        <View style={{ flexDirection: "row", gap: 8 }}>
          <Btn label="Decline" onPress={onDecline} disabled={d.busy} style={{ width: 120 }} testID="cover-decline" />
          <Btn kind="primary" label={label} onPress={onGive} disabled={!d.val || d.busy} style={{ flex: 1 }} testID="cover-give" />
        </View>
      </View>
    );
  }
  return (
    <View style={{ gap: 12 }}>
      {g ? (
        <View style={{ alignItems: "center" }}>
          <Gauge compact width={desk ? 260 : 300} min={g.min} max={g.max} lo={g.lo} hi={g.hi} val={sub?.tu_values_trade} amount={d.val ?? sub?.tu_values_trade}
            title="Your cover" caption={d.val ? d.hint : "Type your cover"} />
        </View>
      ) : null}
      <CoverField d={d} />
      <Text style={[TYPE.textSm, { color: C.sand }]}>The dealer who loaded the car sees your number and your name; other dealers never do.</Text>
      <Btn kind="primary" label={label} onPress={onGive} disabled={!d.val || d.busy} testID="cover-give" />
      <Btn label="Decline this car" onPress={onDecline} disabled={d.busy} testID="cover-decline" />
    </View>
  );
}

const s = StyleSheet.create({
  adj: { flexDirection: "row", gap: 8 },
  bar: { paddingTop: 12, paddingHorizontal: 18, paddingBottom: 18, borderTopWidth: 1, borderTopColor: C.mist, backgroundColor: C.ink, gap: 10 },
});
