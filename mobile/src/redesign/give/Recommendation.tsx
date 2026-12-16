import React from "react";
import { Text, View } from "react-native";
import { body } from "../fonts";
import { C } from "../tokens";
import type { GiveCar } from "./filters";
import { reason } from "./picks";
import type { Give } from "./useGiveCover";

export function Recommendation({ car, g }: { car: GiveCar; g: Give }) {
  const match = g.personalised && g.picks ? reason(car, g.picks, g.learning) : null;
  if (!match) return null;
  return <View style={{ flexShrink: 1, gap: 1 }}>
    <Text style={{ ...body(700), fontSize: 12, color: match.favourite ? C.reportGold : C.brandGreen }}>
      {match.favourite ? "★ " : "♥ "}{match.title}
    </Text>
    <Text style={{ ...body(400), fontSize: 12, color: C.paper }}>{match.detail}</Text>
  </View>;
}
