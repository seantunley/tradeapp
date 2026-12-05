/** Why TradeApp (17, prototype #3d): the public page that says what TradeApp is, with Request access and Sign in. */
import React from "react";
import { ScrollView, StyleSheet, Text, View } from "react-native";
import { useRouter } from "expo-router";
import { SafeAreaView } from "react-native-safe-area-context";

import { body, heading } from "../fonts";
import { Logo } from "../TopBar";
import { COLUMN, useTokens } from "../tokens";
import { Btn, Label } from "../ui";
import { FontGate, useWide } from "./parts";

const CELLS: [string, string, string][] = [
  ["01", "Verified dealers", "Every dealership is checked before it can trade."],
  ["02", "TransUnion valuation", "Every car is valued at its TransUnion trade value when you submit it."],
  ["03", "Blind cover", "Dealers bid without seeing each other. You see them all."],
  ["04", "Know the vehicle", "VIN-linked accident, ownership and recall checks."],
];

function Why() {
  const t = useTokens();
  const router = useRouter();
  const wide = useWide();
  const pad = wide ? 64 : 20;
  return (
    <SafeAreaView edges={["top"]} style={{ flex: 1, backgroundColor: t.bg }}>
      <View style={[s.bar, { borderBottomColor: t.divider, paddingHorizontal: wide ? 28 : 16 }]}>
        <Logo height={wide ? 26 : 22} />
        <View style={{ flex: 1 }} />
        <Btn label="Request access" onPress={() => router.push("/(auth)/register")} testID="why-request" />
        <Btn kind="primary" label="Sign in" onPress={() => router.push("/(auth)/login")} testID="why-signin" />
      </View>
      <ScrollView contentContainerStyle={s.column}>
        <View style={{ paddingTop: pad, paddingHorizontal: pad, paddingBottom: 32, gap: 16 }}>
          <Label style={{ letterSpacing: 1.54 }}>Why TradeApp</Label>
          <Text style={[heading(600), { fontSize: wide ? 72 : 48, lineHeight: wide ? 68.4 : 46, letterSpacing: wide ? -1.08 : -0.72, maxWidth: 900, color: t.text }]}>
            Trade with confidence.
          </Text>
          <Text style={[body(400), { fontSize: 17, lineHeight: 26.35, maxWidth: 620, color: t.muted }]}>
            {"A TransUnion trade value, then blind covers from verified dealers. You see every number; they never see each other's."}
          </Text>
        </View>
        <View style={[s.cells, { borderColor: t.divider, flexDirection: wide ? "row" : "column", marginTop: 24, marginHorizontal: pad, marginBottom: pad }]}>
          {CELLS.map(([n, title, line], i) => (
            <View key={n} style={[s.cell, wide ? { flex: 1, flexBasis: 0, minWidth: 0, borderRightWidth: 1 } : i < 3 && { borderBottomWidth: 1 }, { borderColor: t.divider }]}>
              <Text style={[heading(600), { fontSize: 36, color: t.accent }]}>{n}</Text>
              <Text style={[heading(600), { fontSize: 20, color: t.text }]}>{title}</Text>
              <Text style={[body(400), { fontSize: 14, lineHeight: 21.7, color: t.muted }]}>{line}</Text>
            </View>
          ))}
        </View>
      </ScrollView>
    </SafeAreaView>
  );
}

export function WhyRedesign() {
  return <FontGate><Why /></FontGate>;
}

const s = StyleSheet.create({
  bar: { flexDirection: "row", alignItems: "center", gap: 22, paddingVertical: 14, borderBottomWidth: 1 },
  column: { width: "100%", maxWidth: COLUMN.maxWidth, alignSelf: "center" },
  cells: { borderWidth: 1, borderRadius: 14, overflow: "hidden" },
  cell: { padding: 24, gap: 8 },
});
