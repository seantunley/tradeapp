/**
 * Why TradeAPP (app.js vWhy, `.story`): the public page that says what TradeAPP is, as a story of five sections, with
 * Request access and Sign in (or Back to the app when signed in). The prototype's stock photos don't ship (its
 * ASSETS.md): the first section uses the app's own dealership photo, the others are ink blocks.
 */
import React from "react";
import { Image, ScrollView, StyleSheet, Text, useWindowDimensions, View } from "react-native";
import { useRouter } from "expo-router";
import { LinearGradient } from "expo-linear-gradient";
import { SafeAreaView } from "react-native-safe-area-context";

import { useAuth } from "@/src/context/AuthContext";
import { TYPE } from "../fonts";
import { PublicBar } from "../support/PublicBar";
import { C, LAYOUT, radius } from "../tokens";
import { Btn } from "../ui";
import { FontGate, useWide } from "./parts";
import { SIGN_IN_PHOTO } from "./SignInRedesign";

export const POINTS: [string, string][] = [
  ["Trade with confidence.", "A TransUnion trade value, then covers from verified dealers. You see every number and who gave it; they never see each other's."],
  ["Verified dealers", "Every dealership is checked before it can trade."],
  ["TransUnion valuation", "Every car is valued at its TransUnion trade value when you submit it."],
  ["Private covers", "Dealers bid without seeing each other. You see them all."],
  ["Know the vehicle", "VIN-linked accident, ownership and recall checks."],
];

function Why() {
  const router = useRouter();
  const wide = useWide();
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
      <ScrollView contentContainerStyle={wide ? { paddingTop: 28, paddingHorizontal: LAYOUT.gutterDesk, gap: 24 } : null}>
        {POINTS.map(([title, line], i) => {
          const first = i === 0;
          return (
            <View key={title} style={[s.section, wide ? s.sectionDesk : null,
              { minHeight: first ? height * (wide ? 0.48 : 0.78) : wide ? 220 : 240 }, !first && s.plain, !first && !wide && s.plainPhone]}>
              {first ? (
                <>
                  <Image source={SIGN_IN_PHOTO} style={wide ? StyleSheet.absoluteFill : s.img} resizeMode="cover" />
                  <LinearGradient colors={["rgba(10,10,10,0)", "rgba(10,10,10,0.72)", C.void]} locations={[0, 0.45, 1]} style={s.scrim} />
                </>
              ) : null}
              <View style={[s.in, wide ? { left: 40, bottom: 36 } : { left: LAYOUT.gutter, right: LAYOUT.gutter, bottom: 28 }]}>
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
  plain: { backgroundColor: C.ink, borderWidth: 1, borderColor: C.mist },
  plainPhone: { borderWidth: 0, borderTopWidth: 1 },
  img: { position: "absolute", top: 0, bottom: 0, right: 0, height: "100%", aspectRatio: 1376 / 768 }, // the people are on the right
  scrim: { position: "absolute", left: 0, right: 0, bottom: 0, height: "75%" },
  in: { position: "absolute", gap: 10, maxWidth: 720 },
  foot: { flexDirection: "row", gap: 10, flexWrap: "wrap", paddingTop: 16, paddingBottom: 64 },
});
