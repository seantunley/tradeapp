import React from "react";
import { Image, Pressable, Text, View } from "react-native";
import Svg, { Defs, LinearGradient, Path, Stop } from "react-native-svg";
import { body } from "../fonts";
import { C, preferenceColors } from "../tokens";
import type { GiveCar } from "./filters";
import { Badge } from "./PickerArt";
import { darkBadge, pickLogo, riddara } from "./pickLogos";
import { makeKey } from "./picks";
import type { Give } from "./useGiveCover";

type Props = { car: GiveCar; g: Give };
const showPicks = (g: Give) => g.tab === "waiting" && !g.savedOnly && g.picks != null;

const star = "M12 3l2.7 5.8 6.3.8-4.6 4.4 1.2 6.2L12 17.1 6.4 20.2l1.2-6.2L3 9.6l6.3-.8z";
const heart = "M12 21C10 19.4 2 14 2 8.4C2 2.6 8.8 1.2 12 6C15.2 1.2 22 2.6 22 8.4C22 14 14 19.4 12 21Z";

const Star = () => <Svg width={20} height={20} viewBox="0 0 24 24" aria-hidden><Path d={star} fill={C.reportGold} /></Svg>;

/** A favourite make's star, on the car's own page. It is changed in the list. */
export const FavouriteMake = ({ car, g }: Props) => showPicks(g) && g.picks?.[makeKey(car.make_name ?? "")] === 2
  ? <View accessible accessibilityRole="image" accessibilityLabel="Favourite make"><Star /></View> : null;

function PreferenceHeart({ liked }: { liked: boolean }) {
  const id = "heart" + React.useId().replace(/[^a-zA-Z0-9]/g, "");
  return <Svg testID={liked ? "make-heart-liked" : "make-heart-neutral"} width={20} height={20} viewBox="0 0 24 24" aria-hidden>
    <Defs>
      <LinearGradient id={id} x1="25%" y1="0%" x2="65%" y2="100%">
        <Stop offset="0%" stopColor={liked ? preferenceColors.highlight : C.white} />
        <Stop offset="48%" stopColor={liked ? C.brandGreen : preferenceColors.silver} />
        <Stop offset="100%" stopColor={liked ? preferenceColors.likedShadow : preferenceColors.shadow} />
      </LinearGradient>
    </Defs>
    <Path d={heart} fill={liked ? "url(#" + id + ")" : preferenceColors.inset}
      stroke={liked ? preferenceColors.rim : "url(#" + id + ")"} strokeWidth={liked ? 1 : 1.9} strokeLinejoin="round" />
    <Path d="M5 8.7C5.1 6.3 7.2 5.2 9 6.5" stroke={C.white} strokeOpacity={liked ? 0.75 : 0.35}
      strokeWidth={1.4} strokeLinecap="round" fill="none" />
  </Svg>;
}

/** `phone`: the mark alone, for a card whose heading already names the make. */
export function MakePreference({ car, g, phone }: Props & { phone?: boolean }) {
  if (!showPicks(g)) return null;
  const name = car.make_name?.trim();
  if (!name) return null;
  const key = makeKey(name);
  const logo = pickLogo(name);
  const vote = g.picks?.[key];
  const state = vote === 2 ? "Favourite" : vote === 1 ? "Liked" : vote === -1 ? "Passed" : "No preference";
  const mark = vote === 2 ? "★" : vote === -1 ? "⊖" : null;
  const press = { accessibilityRole: "button" as const, accessibilityLabel: "Change preference for " + name + ", " + state,
    onPress: (event: { stopPropagation: () => void }) => { event.stopPropagation(); g.tune(name); } };
  if (phone) return <Pressable {...press} style={{ width: 44, height: 44, alignItems: "center", justifyContent: "center" }}>
    {vote === 2 ? <Star />
      : vote === -1 ? <Text style={{ ...body(600), fontSize: 18, color: C.paper }}>⊖</Text> : <PreferenceHeart liked={vote === 1} />}
  </Pressable>;
  return <Pressable {...press}
    style={{ minHeight: 36, alignSelf: "flex-start", maxWidth: "100%",
      flexDirection: "row", alignItems: "center", gap: 6, paddingHorizontal: 4 }}>
    {logo || key === "riddara" ? <View testID="preference-logo" aria-hidden style={{
      width: 32, height: 32, borderRadius: 16, flexShrink: 0, alignItems: "center", justifyContent: "center",
      backgroundColor: darkBadge(name) ? preferenceColors.badge : C.white,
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
