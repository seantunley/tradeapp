/**
 * `.pubbar`: the bar on pages outside the dealer layout (Request access, Reset password, Why TradeAPP, Privacy,
 * Support): the logo, and its buttons on the right. Signed in, the page takes the dealer's own bar instead (the top bar
 * on the desktop, the logo bar on the phone), as the prototype does.
 */
import React from "react";
import { Pressable, StyleSheet, View } from "react-native";
import { useRouter } from "expo-router";

import { useAuth } from "@/src/context/AuthContext";
import { useWide } from "../auth/parts";
import { PhoneHead } from "../Page";
import { Logo, TopBar } from "../TopBar";
import { C, LAYOUT } from "../tokens";
import { Btn } from "../ui";

export function PublicBar({ right, signedOut }: { right?: React.ReactNode; back?: unknown; signedOut?: boolean }) {
  const router = useRouter();
  const wide = useWide();
  const { user } = useAuth();
  if (user && !signedOut) return wide ? <TopBar /> : <PhoneHead />;
  return (
    <View style={[s.bar, { paddingHorizontal: wide ? LAYOUT.gutterDesk : LAYOUT.gutter }]} role="banner">
      <Pressable onPress={() => router.push("/(auth)/login")} accessibilityRole="link" accessibilityLabel="TradeApp, sign in">
        <Logo height={wide ? 26 : 22} />
      </Pressable>
      <View style={s.right}>
        {right ?? <Btn small label="Sign in" onPress={() => router.push("/(auth)/login")} testID="pubbar-signin" />}
      </View>
    </View>
  );
}

const s = StyleSheet.create({
  bar: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 10, paddingVertical: 14, borderBottomWidth: 1, borderBottomColor: C.mist },
  right: { flexDirection: "row", gap: 10 },
});
