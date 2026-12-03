/** Why TradeApp 3d (docs/design/README.md): the pitch and four numbered cells, with Request access and Sign in. */
import React from "react";
import { ScrollView, Text, View, useWindowDimensions } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { useRouter } from "expo-router";
import { useThemeColors } from "@/src/theme";
import { useAuth } from "@/src/context/AuthContext";
import { PrimaryButton, SecondaryButton, useTradeStyles } from "@/src/features/vehicle/trade/TradeParts";
import { WHY } from "./helpModel";
import { HelpBar } from "./HelpBar";

export function TradeWhy() {
  const c = useThemeColors();
  const s = useTradeStyles();
  const router = useRouter();
  const { user } = useAuth();
  const wide = useWindowDimensions().width >= 1024;
  return (
    <SafeAreaView style={{ flex: 1, backgroundColor: c.bg }} edges={["top"]} testID="trade-why">
      <HelpBar>
        {user ? <PrimaryButton label="Open TradeApp" onPress={() => router.replace("/(app)" as never)} /> : (
          <>
            <SecondaryButton label="Request access" onPress={() => router.push("/(auth)/register" as never)} testID="why-request" />
            <PrimaryButton label="Sign in" onPress={() => router.push("/(auth)/login" as never)} testID="why-signin" />
          </>
        )}
      </HelpBar>
      <ScrollView contentContainerStyle={{ padding: wide ? 64 : 20, gap: 16 }}>
        <Text style={s.eyebrow}>Why TradeApp</Text>
        <Text style={{ color: c.text, fontSize: wide ? 72 : 44, lineHeight: wide ? 70 : 44, fontWeight: "800" }}>Trade with confidence.</Text>
        <Text style={[s.muted, { fontSize: 17, maxWidth: 620 }]}>{"A valuation from TradeAPP, then blind covers from verified dealers. You see every number; they never see each other's."}</Text>
        <View style={{ flexDirection: wide ? "row" : "column", borderWidth: 1, borderColor: c.border, borderRadius: 14, overflow: "hidden", marginTop: 24 }}>
          {WHY.map(([t, d], i) => (
            <View key={t} style={{ flex: wide ? 1 : undefined, padding: 24, gap: 8, borderColor: c.border, borderLeftWidth: wide && i ? 1 : 0, borderTopWidth: !wide && i ? 1 : 0 }}>
              <Text style={{ color: c.lime, fontSize: 36, fontWeight: "800" }}>{String(i + 1).padStart(2, "0")}</Text>
              <Text style={{ color: c.text, fontSize: 20, fontWeight: "700" }}>{t}</Text>
              <Text style={[s.muted, { fontSize: 14 }]}>{d}</Text>
            </View>
          ))}
        </View>
      </ScrollView>
    </SafeAreaView>
  );
}
