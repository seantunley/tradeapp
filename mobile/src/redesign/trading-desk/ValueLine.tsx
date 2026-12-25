/**
 * Where covers stand against trade, on one line (#1544). Every car's line has the same scale, 80% to 125% of its own trade
 * value, so the rows of the board can be read down as well as across. A cover beyond an end is drawn at that end.
 * Covers at the same price share a dot, with their number above it.
 * It shows amounts that were given; it never works out or suggests one.
 */
import React from "react";
import { StyleSheet, Text, View } from "react-native";

import { rand } from "../format";
import { body } from "../fonts";
import { bandSide } from "../give/view";
import { C } from "../tokens";
import { BAND_COLOR } from "../vehicle/desktopModel";
import type { PriceCount } from "./model";

const LOW = 0.8, HIGH = 1.25;
/** How far along the line an amount sits, 0 to 100. */
export const linePosition = (amount: number, trade: number) =>
  Math.min(100, Math.max(0, ((amount / trade - LOW) / (HIGH - LOW)) * 100));

/** "3 covers from R 400 000 to R 410 000, 2 of them at R 400 000". */
function coversInWords(amounts: PriceCount[]) {
  if (!amounts.length) return "No covers";
  const total = amounts.reduce((sum, [, covers]) => sum + covers, 0);
  if (amounts.length === 1) return `${total === 1 ? "Cover" : `${total} covers`} at ${rand(amounts[0][0])}`;
  const prices = amounts.map(([amount]) => amount);
  const tied = amounts.filter(([, covers]) => covers > 1).map(([amount, covers]) => `, ${covers} of them at ${rand(amount)}`);
  return `${total} covers from ${rand(Math.min(...prices))} to ${rand(Math.max(...prices))}${tied.join("")}`;
}

export function ValueLine({ amounts, trade, retail, estimate }: { amounts: PriceCount[]; trade: number; retail: number | null; estimate?: boolean }) {
  const at = (amount: number): `${number}%` => `${linePosition(amount, trade)}%`;
  const against = `${estimate ? "estimated trade" : "trade"} ${rand(trade)}`;
  return <View style={s.box} role="img" accessibilityLabel={`${coversInWords(amounts)}, against ${against}`} testID="value-line">
    <View style={s.track} />
    <View style={[s.band, { left: at(trade * 0.95), right: `${100 - linePosition(trade * 1.05, trade)}%` }]} />
    {retail != null && retail > trade ? <View style={[s.retail, { left: at(retail) }]} testID="value-line-retail" /> : null}
    <View style={[s.trade, { left: at(trade) }]} />
    {amounts.map(([amount]) => <View key={amount} testID="value-line-cover"
      style={[s.dot, { left: at(amount), backgroundColor: BAND_COLOR[bandSide(amount, trade)] }]} />)}
    {amounts.map(([amount, covers]) => covers > 1 ? <Text key={amount} testID="value-line-tied" style={[s.tied, { left: at(amount) }]}>{covers}</Text> : null)}
  </View>;
}

const s = StyleSheet.create({
  box: { height: 18, marginHorizontal: 5, justifyContent: "center" },
  track: { height: 5, borderRadius: 3, backgroundColor: C.mist },
  band: { position: "absolute", top: 6.5, height: 5, backgroundColor: C.green, opacity: 0.42 },
  trade: { position: "absolute", top: 1, width: 2, height: 16, marginLeft: -1, backgroundColor: C.white },
  retail: { position: "absolute", top: 4, width: 2, height: 10, marginLeft: -1, backgroundColor: C.sand },
  // Above the line and outside its height, so rows with and without a tie line up.
  tied: { ...body(700), position: "absolute", top: -9, width: 24, marginLeft: -12, textAlign: "center", fontSize: 11, lineHeight: 12, color: C.white },
  dot: { position: "absolute", top: 4, width: 10, height: 10, marginLeft: -5, borderRadius: 5, borderWidth: 1, borderColor: C.ink },
});
