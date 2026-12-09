/**
 * Why TradeAPP (app.js vWhy, `.story`): the public page that says what TradeAPP is, as a story of five sections, with
 * Request access and Sign in (or Back to the app when signed in). Each section has the prototype's photo under its
 * scrim, labelled "Stock photo" as there (#622).
 */
import React from "react";
import { Image, ScrollView, StyleSheet, Text, useWindowDimensions, View } from "react-native";
import { useRouter } from "expo-router";
import { LinearGradient } from "expo-linear-gradient";
import { SafeAreaView } from "react-native-safe-area-context";

import { useAuth } from "@/src/context/AuthContext";
import { body, TYPE } from "../fonts";
import { PublicBar } from "../support/PublicBar";
import { C, LAYOUT, radius, useDeskGutter } from "../tokens";
import { Btn } from "../ui";
import { FontGate, useWide } from "./parts";

/** Title, line and photo (app.js vWhy: ranger, x3, polo, merc, swift). The wording follows today's rules: covers
 * aren't blind to the car's owner. */
export const POINTS: [string, string, number][] = [
  ["Trade with confidence.", "A TransUnion trade value, then covers from verified dealers. You see every number and who gave it; they never see each other's.", require("@/assets/images/stock/ranger.jpg")],
  ["Verified dealers", "Every dealership is checked before it can trade.", require("@/assets/images/stock/x3.jpg")],
  ["TransUnion valuation", "Every car is valued at its TransUnion trade value when you submit it.", require("@/assets/images/stock/polo.jpg")],
  ["Private covers", "Dealers bid without seeing each other. You see them all.", require("@/assets/images/stock/merc.jpg")],
  ["Know the vehicle", "VIN-linked accident, ownership and recall checks.", require("@/assets/images/stock/swift.jpg")],
];

function Why() {
  const router = useRouter();
  const wide = useWide();
  const dg = useDeskGutter(); // the 1600 column (tokens gutterFor)
  const { height } = useWindowDimensions();
  const { user } = useAuth();
  const signIn = () => router.push("/(auth)/login");
  const request = () => router.push("/(auth)/register");
  const right = user
    ? <Btn kind="primary" small label="Back to the app" onPress={() => router.push("/" as never)} testID="why-back" />
    : <>{wide ? <Btn small label="Request access" onPress={request} testID="why-request" /> : null}<Btn kind="primary" small label="Sign in" onPress={signIn} testID="why-signin" /></>;
  return (
    <SafeAreaView edges={["top"]} style={{ flex: 1, backgroundColor: C.void }}>
      <PublicBar signedOut right={right} />
      <ScrollView testID="why-scroll" contentContainerStyle={wide ? { paddingTop: 28, paddingHorizontal: dg, gap: 24 } : null}>
        {POINTS.map(([title, line, photo], i) => {
          const first = i === 0;
          return (
            <View key={title} style={[s.section, wide ? s.sectionDesk : null, { minHeight: height * (wide ? 0.48 : 0.78) }]}>
              <Image source={photo} style={s.fill} resizeMode="cover" accessibilityIgnoresInvertColors />
              <LinearGradient colors={["rgba(10,10,10,0)", "rgba(10,10,10,0.72)", C.void]} locations={[0, 0.45, 1]} style={s.scrim} />
              <Text style={s.stock}>Stock photo</Text>
              <View style={[s.in, wide ? { left: LAYOUT.gutterDesk, bottom: 36 } : { left: LAYOUT.gutter, right: LAYOUT.gutter, bottom: 28 }]} testID={`why-in-${i}`}>
                <Text accessibilityRole="header" style={[first ? TYPE.displayLg : TYPE.displayMd, { color: C.white }]}>{title}</Text>
                <Text style={[wide ? TYPE.textMd : TYPE.textLg, { color: C.paper, maxWidth: 560 }]}>{line}</Text>
              </View>
            </View>
          );
        })}
        {user ? null : (
          <View style={[s.foot, { paddingHorizontal: wide ? 0 : LAYOUT.gutter }]}>
            <Btn kind="primary" label="Request dealer access" onPress={request} testID="why-request-foot" />
            <Btn label="Sign in" onPress={signIn} testID="why-signin-foot" />
          </View>
        )}
      </ScrollView>
    </SafeAreaView>
  );
}

export function WhyRedesign() {
  return <FontGate><Why /></FontGate>;
}

const s = StyleSheet.create({
  section: { overflow: "hidden", backgroundColor: C.slate },
  sectionDesk: { borderRadius: radius.block },
  stock: { ...body(400), position: "absolute", top: 16, left: 18, fontSize: 12, lineHeight: 18, color: "rgba(255,255,255,0.75)" }, // `.stock`
  scrim: { position: "absolute", left: 0, right: 0, bottom: 0, height: "75%" },
  // `.photo` (center/cover): a bundled photo carries its own size, so the box is pinned to the block's, centred crop.
  fill: { position: "absolute", top: 0, left: 0, width: "100%", height: "100%" },
  in: { position: "absolute", gap: 10, maxWidth: 720 },
  foot: { flexDirection: "row", gap: 10, flexWrap: "wrap", paddingTop: 16, paddingBottom: 64 },
});
