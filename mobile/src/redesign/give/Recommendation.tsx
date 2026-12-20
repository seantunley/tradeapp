import React from "react";
import { Pressable, Text, View } from "react-native";
import { body } from "../fonts";
import { C } from "../tokens";
import type { GiveCar } from "./filters";
import { makeKey } from "./picks";
import type { Give } from "./useGiveCover";

type Props = { car: GiveCar; g: Give };
const showPicks = (g: Give) => g.tab === "waiting" && !g.savedOnly && g.picks != null;

export function MakePreference({ car, g, phone }: Props & { phone?: boolean }) {
  if (!showPicks(g)) return null;
  const name = car.make_name?.trim();
  const vote = name ? g.picks?.[makeKey(name)] : undefined;
  const mark = vote === 2 ? "★" : vote === 1 ? "♥" : vote === -1 ? "⊖" : "♡";
  return name ? <Pressable accessibilityRole="button" accessibilityLabel={"Change preference for " + name}
    onPress={event => { event.stopPropagation(); g.tune(name); }}
    style={{ minHeight: phone ? 44 : 36, alignSelf: "flex-start", justifyContent: "center", paddingHorizontal: 4 }}>
    <Text style={{ ...body(600), color: vote === 2 ? C.reportGold : vote === 1 ? C.brandGreen : C.paper, fontSize: 14 }}>
      {mark} {name}
    </Text>
  </Pressable> : null;
}

export function PickReason({ car, g }: Props) {
  const match = g.recommendations?.get(car.id);
  if (!match || !showPicks(g)) return null;
  return <View style={{ gap: 1 }}>
    <Text style={{ ...body(700), fontSize: 12, color: match.top ? C.reportGold : C.brandGreen }}>
      {match.top ? "★ " : "♥ "}{match.title}
    </Text>
    <Text style={{ ...body(400), fontSize: 12, color: C.paper }}>{match.detail}</Text>
  </View>;
}

export function Recommendation(props: Props) {
  if (!showPicks(props.g)) return null;
  return <View style={{ flexShrink: 1, gap: 1 }}>
    <MakePreference {...props} />
    <PickReason {...props} />
  </View>;
}
