/**
 * Phone "More" tab (redesign #211, owner's decision: a simple list). The design has no More screen, so it uses the
 * prototype's phone title (h2) and list rows (vehicle detail #1d).
 */
import React from "react";
import { Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { Link, useRouter } from "expo-router";
import { SafeAreaView } from "react-native-safe-area-context";

import { useAuth } from "@/src/context/AuthContext";
import { heading } from "@/src/redesign/fonts";
import { MORE_LIST, shownWith } from "@/src/redesign/nav";
import { useFeatures } from "@/src/utils/features";
import { NavIcon } from "@/src/redesign/NavIcon";
import { useTokens } from "@/src/redesign/tokens";

export default function MoreScreen() {
  const t = useTokens();
  const { logout } = useAuth();
  const router = useRouter();
  const features = useFeatures();
  const row = StyleSheet.flatten([s.row, { borderBottomColor: t.divider }]);
  return (
    <SafeAreaView edges={["top"]} style={{ flex: 1, backgroundColor: t.bg }}>
      <Text style={[s.title, { color: t.text }]}>More</Text>
      <ScrollView contentContainerStyle={s.content}>
        <View style={{ borderTopWidth: 1, borderTopColor: t.divider }}>
          {shownWith(MORE_LIST, features).map((i) => (
            <Link key={i.to} href={i.to as never} asChild>
              <Pressable style={row} testID={`more-${i.to.slice(1)}`}>
                <Text style={[s.label, { color: t.text }]}>{i.label}</Text>
                <NavIcon name="chevron" size={16} color={t.text} />
              </Pressable>
            </Link>
          ))}
          <Pressable
            style={row}
            testID="more-sign-out"
            onPress={async () => {
              await logout();
              router.replace("/(auth)/login");
            }}
          >
            <Text style={[s.label, { color: t.text }]}>Sign out</Text>
          </Pressable>
        </View>
      </ScrollView>
    </SafeAreaView>
  );
}

const s = StyleSheet.create({
  title: { ...heading(600), fontSize: 32, lineHeight: 36, letterSpacing: -0.48, paddingTop: 8, paddingHorizontal: 16, paddingBottom: 12 },
  content: { paddingHorizontal: 16, paddingBottom: 16 },
  row: { flexDirection: "row", alignItems: "center", gap: 10, paddingVertical: 13, paddingHorizontal: 2, borderBottomWidth: 1 },
  label: { ...heading(600), flex: 1, fontSize: 15 },
});
