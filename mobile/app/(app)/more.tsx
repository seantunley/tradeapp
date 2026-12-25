/**
 * The phone's "More" tab (app.js vMore, `.menu`): the logo bar, the title and a list of rows on hairlines, each with its
 * icon and a chevron, then Sign out.
 */
import React from "react";
import { Platform, Pressable, StyleSheet, Text, View } from "react-native";
import { Redirect, useRouter } from "expo-router";

import { useAuth } from "@/src/context/AuthContext";
import { TYPE } from "@/src/redesign/fonts";
import { NavIcon, type IconName } from "@/src/redesign/NavIcon";
import { Page } from "@/src/redesign/Page";
import { dealerTools, MORE_LIST, shownWith } from "@/src/redesign/nav";
import { C, useDesk } from "@/src/redesign/tokens";
import { useFeatures } from "@/src/utils/features";
import { useTradingDeskAccess } from "@/src/redesign/trading-desk/access";

function Item({ icon, label, onPress, chevron, testID }: { icon: IconName; label: string; onPress: () => void; chevron?: boolean; testID: string }) {
  return (
    <Pressable onPress={onPress} testID={testID} accessibilityRole={chevron ? "link" : "button"}
      style={[s.row, { paddingVertical: 18 }]}>
      <NavIcon name={icon} size={22} color={C.white} />
      <Text style={[TYPE.textMd, { flex: 1, color: C.white }]}>{label}</Text>
      {chevron ? <NavIcon name="chevron" size={22} color={C.white} /> : null}
    </Pressable>
  );
}

export default function MoreScreen() {
  const { user } = useAuth();
  const desk = useDesk();
  // On the desktop every one of these is in the menu or its Settings (#1536): an old link lands on Home.
  if (desk) return <Redirect href="/" />;
  if (Platform.OS !== "web" || user?.role === "dealer") {
    const { MoreApp } = require("@/src/redesign/MoreApp") as typeof import("@/src/redesign/MoreApp");
    return <MoreApp />;
  }
  return <WebMore />;
}

function WebMore() {
  const { logout, user } = useAuth();
  const router = useRouter();
  const features = useFeatures();
  const deskAccess = useTradingDeskAccess();
  const items = shownWith(dealerTools(MORE_LIST, user), { ...features, tradingDesk: deskAccess.receiving || deskAccess.giving });
  const signOut = async () => { await logout(); router.replace("/(auth)/login"); };
  return (
    <Page testID="more">
      <Text accessibilityRole="header" style={[TYPE.displayMd, { color: C.white }]}>More</Text>
      <View style={s.list}>
        {items.map((i) => (
          <View key={i.to} style={s.line}>
            <Item icon={i.icon} label={i.label} chevron onPress={() => router.push(i.to as never)} testID={`more-${i.to.slice(1)}`} />
          </View>
        ))}
        <Item icon="back" label="Sign out" testID="more-sign-out" onPress={signOut} />
      </View>
    </Page>
  );
}

const s = StyleSheet.create({
  list: { borderTopWidth: 1, borderTopColor: C.mist, borderBottomWidth: 1, borderBottomColor: C.mist },
  line: { borderBottomWidth: 1, borderBottomColor: C.mist },
  row: { flexDirection: "row", alignItems: "center", gap: 14 },
});
