/**
 * An address the app doesn't have (#415): a branded page with the way back, in place of Expo's default "Unmatched
 * Route" page and its Sitemap link. Left-aligned at the page padding, no centred column.
 */
import React from "react";
import { Text, View } from "react-native";
import { useRouter } from "expo-router";
import { SafeAreaView } from "react-native-safe-area-context";

import { FontGate, useWide } from "@/src/redesign/auth/parts";
import { TYPE } from "@/src/redesign/fonts";
import { PublicBar } from "@/src/redesign/support/PublicBar";
import { C, LAYOUT } from "@/src/redesign/tokens";
import { Btn } from "@/src/redesign/ui";

export default function NotFound() {
  const router = useRouter();
  const wide = useWide();
  return (
    <FontGate>
      <SafeAreaView edges={["top"]} style={{ flex: 1, backgroundColor: C.void }}>
        <PublicBar back={false} />
        <View testID="not-found" style={{ paddingHorizontal: wide ? LAYOUT.gutterDesk : LAYOUT.gutter, paddingTop: wide ? 64 : 32, gap: 16 }}>
          <Text accessibilityRole="header" style={[wide ? TYPE.displayMd : TYPE.displaySm, { color: C.white }]}>Page not found</Text>
          <Text style={[TYPE.textMd, { color: C.sand }]}>This page doesn’t exist or has moved. Check the address, or carry on from Home.</Text>
          <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 12, marginTop: 8 }}>
            <Btn kind="primary" label="Go to Home" onPress={() => router.replace("/" as never)} testID="not-found-home" />
            <Btn label="Help & support" onPress={() => router.push("/support" as never)} testID="not-found-help" />
          </View>
        </View>
      </SafeAreaView>
    </FontGate>
  );
}
