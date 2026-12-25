/**
 * Where covers stand against trade, on one line (#1544). Every car's line has the same scale, 80% to 125% of its own trade
 * value, so the rows of the board can be read down as well as across. A cover beyond an end is drawn at that end.
 * It shows amounts that were given; it never works out or suggests one.
 */
import React from "react";
import { StyleSheet, View } from "react-native";

import { rand } from "../format";
import { bandSide } from "../give/view";
import { C } from "../tokens";
import { BAND_COLOR } from "../vehicle/desktopModel";

const LOW = 0.8, HIGH = 1.25;
/** How far along the line an amount sits, 0 to 100. */
export const linePosition = (amount: number, trade: number) =>
  Math.min(100, Math.max(0, ((amount / trade - LOW) / (HIGH - LOW)) * 100));

export function ValueLine({ amounts, trade, retail, estimate }: { amounts: number[]; trade: number; retail: number | null; estimate?: boolean }) {
  const at = (amount: number): `${number}%` => `${linePosition(amount, trade)}%`;
  const against = `${estimate ? "estimated trade" : "trade"} ${rand(trade)}`;
  const covers = !amounts.length ? "No covers" : amounts.length === 1 ? `Cover ${rand(amounts[0])}` : `Covers from ${rand(Math.min(...amounts))} to ${rand(Math.max(...amounts))}`;
  return <View style={s.box} role="img" accessibilityLabel={`${covers}, against ${against}`} testID="value-line">
    <View style={s.track} />
    <View style={[s.band, { left: at(trade * 0.95), right: `${100 - linePosition(trade * 1.05, trade)}%` }]} />
    {retail != null && retail > trade ? <View style={[s.retail, { left: at(retail) }]} testID="value-line-retail" /> : null}
    <View style={[s.trade, { left: at(trade) }]} />
    {amounts.map(amount => <View key={amount} testID="value-line-cover"
      style={[s.dot, { left: at(amount), backgroundColor: BAND_COLOR[bandSide(amount, trade)] }]} />)}
  </View>;
}

const s = StyleSheet.create({
  box: { height: 18, marginHorizontal: 5, justifyContent: "center" },
  track: { height: 5, borderRadius: 3, backgroundColor: C.mist },
  band: { position: "absolute", top: 6.5, height: 5, backgroundColor: C.green, opacity: 0.42 },
  trade: { position: "absolute", top: 1, width: 2, height: 16, marginLeft: -1, backgroundColor: C.white },
  retail: { position: "absolute", top: 4, width: 2, height: 10, marginLeft: -1, backgroundColor: C.sand },
  dot: { position: "absolute", top: 4, width: 10, height: 10, marginLeft: -5, borderRadius: 5, borderWidth: 1, borderColor: C.ink },
});
