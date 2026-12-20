import React from "react";
import { Pressable, Text, View } from "react-native";
import Svg, { Path } from "react-native-svg";
import { body } from "../fonts";
import { C } from "../tokens";
import type { GiveCar } from "./filters";
import { Badge } from "./PickerArt";
import { darkBadge, pickLogo, riddara } from "./pickLogos";
import { makeKey } from "./picks";
import type { Give } from "./useGiveCover";

type Props = { car: GiveCar; g: Give };
const showPicks = (g: Give) => g.tab === "waiting" && !g.savedOnly && g.picks != null;

export function MakePreference({ car, g, phone }: Props & { phone?: boolean }) {
  if (!showPicks(g)) return null;
  const name = car.make_name?.trim();
  if (!name) return null;
  const key = makeKey(name);
  const logo = pickLogo(name);
  const vote = g.picks?.[key];
  const mark = vote === 2 ? "★" : vote === 1 ? "♥" : vote === -1 ? "⊖" : "♡";
  return <Pressable accessibilityRole="button" accessibilityLabel={"Change preference for " + name}
    onPress={event => { event.stopPropagation(); g.tune(name); }}
    style={{ minHeight: phone ? 44 : 36, alignSelf: "flex-start", maxWidth: "100%",
      flexDirection: "row", alignItems: "center", gap: 6, paddingHorizontal: 4 }}>
    {logo || key === "riddara" ? <View aria-hidden style={{
      width: 32, height: 32, borderRadius: 16, flexShrink: 0, alignItems: "center", justifyContent: "center",
      backgroundColor: darkBadge(name) ? "#12212d" : C.white,
    }}>
      {logo ? <Badge name={name} source={logo} />
        : <Svg width={26} height={8} viewBox="0 0 172 16"><Path d={riddara} /></Svg>}
    </View> : null}
    <Text style={{ ...body(600), flexShrink: 1, color: vote === 2 ? C.reportGold : vote === 1 ? C.brandGreen : C.paper, fontSize: 14 }}>
      {name} {mark}
    </Text>
  </Pressable>;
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
