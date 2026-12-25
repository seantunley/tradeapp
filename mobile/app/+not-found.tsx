/**
 * An address the app doesn't have (#415): a branded page with the way back, in place of Expo's default "Unmatched
 * Route" page and its Sitemap link. A signed-in dealer keeps the menu beside it. Left-aligned at the page padding, no centred column.
 */
import React from "react";
import { Text, View } from "react-native";
import { useRouter } from "expo-router";

import { FontGate, useWide } from "@/src/redesign/auth/parts";
import { TYPE } from "@/src/redesign/fonts";
import { SupportShell } from "@/src/redesign/support/SupportShell";
import { DESK_TITLE } from "@/src/redesign/Page";
import { C, LAYOUT } from "@/src/redesign/tokens";
import { Btn } from "@/src/redesign/ui";

export default function NotFound() {
  const router = useRouter();
  const wide = useWide();
  return (
    <FontGate>
      <SupportShell back={false}>
        <View testID="not-found" style={{ paddingHorizontal: wide ? LAYOUT.gutterDesk : LAYOUT.gutter, paddingTop: wide ? LAYOUT.pageTop : 32, gap: 16 }}>
          <Text accessibilityRole="header" style={[wide ? DESK_TITLE : TYPE.displaySm, { color: C.white }]}>Page not found</Text>
          <Text style={[TYPE.textMd, { color: C.sand }]}>This page doesn’t exist or has moved. Check the address, or carry on from Home.</Text>
          <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 12, marginTop: 8 }}>
            <Btn kind="primary" label="Go to Home" onPress={() => router.replace("/" as never)} testID="not-found-home" />
            <Btn label="Help & support" onPress={() => router.push("/support" as never)} testID="not-found-help" />
          </View>
        </View>
      </SupportShell>
    </FontGate>
  );
}
