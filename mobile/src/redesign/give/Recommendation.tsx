import React from "react";
import { Image, Pressable, Text, View } from "react-native";
import Svg, { Defs, LinearGradient, Path, Stop } from "react-native-svg";
import { body } from "../fonts";
import { C } from "../tokens";
import type { GiveCar } from "./filters";
import { Badge } from "./PickerArt";
import { darkBadge, pickLogo, riddara } from "./pickLogos";
import { makeKey } from "./picks";
import type { Give } from "./useGiveCover";

type Props = { car: GiveCar; g: Give };
const showPicks = (g: Give) => g.tab === "waiting" && !g.savedOnly && g.picks != null;

const heart = "M12 21C10 19.4 2 14 2 8.4C2 2.6 8.8 1.2 12 6C15.2 1.2 22 2.6 22 8.4C22 14 14 19.4 12 21Z";

function PreferenceHeart({ liked }: { liked: boolean }) {
  const id = "heart" + React.useId().replace(/[^a-zA-Z0-9]/g, "");
  return <Svg width={20} height={20} viewBox="0 0 24 24" aria-hidden>
    <Defs>
      <LinearGradient id={id} x1="25%" y1="0%" x2="65%" y2="100%">
        <Stop offset="0%" stopColor={liked ? "#91FFDA" : "#FFFFFF"} />
        <Stop offset="48%" stopColor={liked ? C.brandGreen : "#C4D2D0"} />
        <Stop offset="100%" stopColor={liked ? "#008558" : "#718785"} />
      </LinearGradient>
    </Defs>
    <Path d={heart} fill={liked ? "url(#" + id + ")" : "#1D292B"}
      stroke={liked ? "#57EAB7" : "url(#" + id + ")"} strokeWidth={liked ? 1 : 1.9} strokeLinejoin="round" />
    <Path d="M5 8.7C5.1 6.3 7.2 5.2 9 6.5" stroke="#FFFFFF" strokeOpacity={liked ? 0.75 : 0.35}
      strokeWidth={1.4} strokeLinecap="round" fill="none" />
  </Svg>;
}

export function MakePreference({ car, g, phone }: Props & { phone?: boolean }) {
  if (!showPicks(g)) return null;
  const name = car.make_name?.trim();
  if (!name) return null;
  const key = makeKey(name);
  const logo = pickLogo(name);
  const vote = g.picks?.[key];
  const mark = vote === 2 ? "★" : vote === -1 ? "⊖" : null;
  return <Pressable accessibilityRole="button" accessibilityLabel={"Change preference for " + name}
    onPress={event => { event.stopPropagation(); g.tune(name); }}
    style={{ minHeight: phone ? 44 : 36, alignSelf: "flex-start", maxWidth: "100%",
      flexDirection: "row", alignItems: "center", gap: 6, paddingHorizontal: 4 }}>
    {logo || key === "riddara" ? <View aria-hidden style={{
      width: 32, height: 32, borderRadius: 16, flexShrink: 0, alignItems: "center", justifyContent: "center",
      backgroundColor: darkBadge(name) ? "#12212d" : C.white,
    }}>
      {/* The square Mercedes artwork includes a wordmark below the star. */}
      {logo && key === "mercedes-benz" ? <View style={{ width: 24, height: 24, overflow: "hidden" }}>
        <Image source={logo} fadeDuration={0} style={{ position: "absolute", width: 68, height: 68, left: -22, top: -16 }} />
      </View> : logo ? <Badge name={name} source={logo} />
        : <Svg width={26} height={8} viewBox="0 0 172 16"><Path d={riddara} /></Svg>}
    </View> : null}
    <Text style={{ ...body(600), flexShrink: 1, color: vote === 2 ? C.reportGold : vote === 1 ? C.brandGreen : C.paper, fontSize: 14 }}>
      {name}{mark ? " " + mark : ""}
    </Text>
    {!mark ? <PreferenceHeart liked={vote === 1} /> : null}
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
