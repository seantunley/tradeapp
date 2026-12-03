/**
 * Privacy 3c (docs/design/README.md): a section index on the left (active = lime left border) and the chosen section
 * on the right; on a phone the index is a row of pills above it. The copy is the app's privacy policy (app/privacy.tsx,
 * kept in step with docs/privacy-policy.md), not the design's placeholder.
 */
import React, { useState } from "react";
import { ScrollView, Text, View, useWindowDimensions } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { useRouter } from "expo-router";
import { Pressable } from "@/src/components/HapticButtons";
import { useThemeColors } from "@/src/theme";
import { GhostButton, useTradeStyles } from "@/src/features/vehicle/trade/TradeParts";
import { BLOCKS } from "./privacyContent";
import { policySections } from "./helpModel";
import { PolicyBlocks } from "./PolicyBlocks";
import { HelpBar } from "./HelpBar";

const SECTIONS = policySections(BLOCKS);

export function TradePrivacy() {
  const c = useThemeColors();
  const s = useTradeStyles();
  const router = useRouter();
  const wide = useWindowDimensions().width >= 1024;
  const [at, setAt] = useState(0);
  const cur = SECTIONS[at];
  const index = SECTIONS.map((sec, i) => {
    const on = i === at;
    return (
      <Pressable key={sec.title} onPress={() => setAt(i)} accessibilityRole="tab" accessibilityState={{ selected: on }} testID={`privacy-sec-${i}`}
        style={wide
          ? { paddingVertical: 8, paddingHorizontal: 12, borderLeftWidth: 2, borderLeftColor: on ? c.lime : "transparent", backgroundColor: on ? c.limeTint : "transparent", borderRadius: 4 }
          : { paddingVertical: 8, paddingHorizontal: 14, borderRadius: 999, borderWidth: 1, borderColor: on ? c.text : c.border, backgroundColor: on ? c.text : "transparent" }}>
        <Text style={{ color: wide || !on ? c.text : c.bg, fontSize: 14 }}>{sec.title}</Text>
      </Pressable>
    );
  });
  const body = (
    <View style={{ flex: 1, gap: 14 }}>
      <Text style={[s.h2, { fontSize: wide ? 34 : 28 }]}>Privacy policy</Text>
      <Text style={s.muted}>POPIA compliant</Text>
      <Text style={{ color: c.text, fontSize: 20, fontWeight: "700", marginTop: 8 }} testID="privacy-section-title">{cur.title}</Text>
      <PolicyBlocks blocks={cur.blocks} />
    </View>
  );
  return (
    <SafeAreaView style={{ flex: 1, backgroundColor: c.bg }} edges={["top"]} testID="trade-privacy">
      <HelpBar><GhostButton label="← Support" onPress={() => router.push("/support" as never)} /></HelpBar>
      {wide ? (
        <View style={{ flex: 1, flexDirection: "row", gap: 48, padding: 40 }}>
          <View style={{ width: 260, gap: 2 }}>
            <Text style={[s.eyebrow, { marginBottom: 8 }]}>On this page</Text>
            {index}
          </View>
          <ScrollView style={{ flex: 1 }}>{body}</ScrollView>
        </View>
      ) : (
        <ScrollView contentContainerStyle={{ padding: 16, gap: 16 }}>
          <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 8 }}>{index}</ScrollView>
          {body}
        </ScrollView>
      )}
    </SafeAreaView>
  );
}
