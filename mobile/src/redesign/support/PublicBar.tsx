/**
 * `.pubbar`: the bar on pages outside the dealer layout (Request access, Reset password, Why TradeAPP, Privacy,
 * Support): the logo, and its buttons on the right. Signed in, the page takes the dealer's own bar instead (the top bar
 * on the desktop, the logo bar on the phone), as the prototype does.
 */
import React from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { useRouter } from "expo-router";

import { useAuth } from "@/src/context/AuthContext";
import { useWide } from "../auth/parts";
import { TYPE } from "../fonts";
import { NavIcon } from "../NavIcon";
import { PhoneHead } from "../Page";
import { Logo, TopBar } from "../TopBar";
import { C, LAYOUT, useDeskGutter } from "../tokens";
import { Btn } from "../ui";

/**
 * The phone's way back from these pages (#691). Support, Privacy and Why TradeAPP sit outside the signed-in layout, so a
 * dealer on the phone has no tab bar there; this goes back when there is a page to go back to (More, mostly) and
 * otherwise to More (signed in) or sign-in (signed out), so a reload or a direct link still has a way out.
 */
function PhoneBack() {
  const router = useRouter();
  const { user } = useAuth();
  const signedIn = !!user; // who is signed in, whatever the page shows (Why TradeAPP shows the public bar to everyone, #692 review)
  const back = () => {
    if (typeof router.canGoBack === "function" && router.canGoBack()) router.back();
    else router.replace((signedIn ? "/(app)/more" : "/(auth)/login") as never);
  };
  return (
    <Pressable onPress={back} accessibilityRole="button" accessibilityLabel="Back" testID="public-back" style={s.back}>
      <View style={s.backRing}><NavIcon name="back" size={18} color={C.white} /></View>
      <Text style={[TYPE.textMd, { color: C.white }]}>Back</Text>
    </Pressable>
  );
}

export function PublicBar({ right, signedOut }: { right?: React.ReactNode; back?: unknown; signedOut?: boolean }) {
  const router = useRouter();
  const wide = useWide();
  const dg = useDeskGutter(); // the 1600 column (tokens gutterFor)
  const { user } = useAuth();
  if (user && !signedOut) return wide ? <TopBar /> : <><PhoneHead /><PhoneBack /></>;
  return (
    <>
      <View style={[s.bar, { paddingHorizontal: wide ? dg : LAYOUT.gutter }]} role="banner">
        <Pressable onPress={() => router.push("/(auth)/login")} accessibilityRole="link" accessibilityLabel="TradeApp, sign in">
          <Logo height={wide ? 26 : 22} />
        </Pressable>
        <View style={s.right}>
          {right ?? <Btn small label="Sign in" onPress={() => router.push("/(auth)/login")} testID="pubbar-signin" />}
        </View>
      </View>
      {wide ? null : <PhoneBack />}
    </>
  );
}

const s = StyleSheet.create({
  back: { flexDirection: "row", alignItems: "center", gap: 10, paddingHorizontal: LAYOUT.gutter, paddingTop: 14, alignSelf: "flex-start" },
  backRing: { width: 36, height: 36, borderRadius: 18, borderWidth: 1, borderColor: C.mist, alignItems: "center", justifyContent: "center" },
  bar: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 10, paddingVertical: 14, borderBottomWidth: 1, borderBottomColor: C.mist },
  right: { flexDirection: "row", gap: 10 },
});
