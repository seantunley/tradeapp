/** The bar on pages outside the dealer layout (Support, Privacy): the dealer menu when signed in on a wide screen,
 * else the logo with one link on the right. */
import React from "react";
import { StyleSheet, View } from "react-native";
import { useRouter } from "expo-router";

import { useAuth } from "@/src/context/AuthContext";
import { TextLink, useWide } from "../auth/parts";
import { Logo, TopBar } from "../TopBar";
import { useTokens } from "../tokens";
import { Btn } from "../ui";

export function PublicBar({ back }: { back?: { label: string; to: string } }) {
  const t = useTokens();
  const router = useRouter();
  const wide = useWide();
  const { user } = useAuth();
  if (wide && user && !back) return <TopBar />;
  return (
    <View style={[s.bar, { borderBottomColor: t.divider, paddingHorizontal: wide ? 28 : 16 }]}>
      <Logo height={wide ? 26 : 22} />
      <View style={{ flex: 1 }} />
      {back ? <TextLink label={back.label} onPress={() => router.push(back.to as never)} />
        : user ? <TextLink label="← Home" onPress={() => router.push("/" as never)} />
        : <Btn kind="primary" label="Sign in" onPress={() => router.push("/(auth)/login")} />}
    </View>
  );
}

const s = StyleSheet.create({
  bar: { flexDirection: "row", alignItems: "center", gap: 22, paddingVertical: 14, borderBottomWidth: 1 },
});
