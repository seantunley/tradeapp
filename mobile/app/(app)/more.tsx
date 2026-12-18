/**
 * The phone's "More" tab (app.js vMore, `.menu`): the logo bar, the title and a list of rows on hairlines, each with its
 * icon and a chevron, then Sign out. On the desktop the same list sits in its own ink block.
 */
import React from "react";
import { Platform, Pressable, StyleSheet, Text, View } from "react-native";
import { useRouter } from "expo-router";

import { useAuth } from "@/src/context/AuthContext";
import { TYPE } from "@/src/redesign/fonts";
import { NavIcon, type IconName } from "@/src/redesign/NavIcon";
import { Page, PageHead } from "@/src/redesign/Page";
import { DTable, type Col } from "@/src/redesign/Table";
import { dealerTools, MORE_LIST, shownWith } from "@/src/redesign/nav";
import { C, useDesk } from "@/src/redesign/tokens";
import { Btn } from "@/src/redesign/ui";
import { useFeatures } from "@/src/utils/features";
import { useTradingDeskAccess } from "@/src/redesign/trading-desk/access";

const descriptions: Record<string, string> = {
  "/profile": "Manage your account, sign-in security and dealership details",
  "/get-cover": "Scan a licence disc or start a valuation",
  "/trading-desk": "Review cover activity and cover deadlines",
  "/vin-reports": "Order reports and view completed results",
  "/rewards": "Check your points and redeem vouchers",
  "/external-dealers": "Manage private buyers and review outside sales",
  "/suppliers": "Find and manage recon suppliers",
  "/support": "Find answers and contact support",
  "/privacy": "Read how TradeApp handles your information",
  "/why": "Learn how the dealer network works",
};

function Item({ icon, label, onPress, chevron, desk, testID }: { icon: IconName; label: string; onPress: () => void; chevron?: boolean; desk: boolean; testID: string }) {
  return (
    <Pressable onPress={onPress} testID={testID} accessibilityRole={chevron ? "link" : "button"}
      style={({ hovered }: any) => [s.row, { paddingHorizontal: desk ? 22 : 0, paddingVertical: desk ? 16 : 18 }, hovered && desk && { backgroundColor: C.slate }]}>
      <NavIcon name={icon} size={22} color={C.white} />
      <Text style={[TYPE.textMd, { flex: 1, color: C.white }]}>{label}</Text>
      {chevron ? <NavIcon name="chevron" size={22} color={C.white} /> : null}
    </Pressable>
  );
}

export default function MoreScreen() {
  const { user } = useAuth();
  const desk = useDesk();
  if (!desk && (Platform.OS !== "web" || user?.role === "dealer")) {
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
  const desk = useDesk();
  const items = shownWith(dealerTools(MORE_LIST, user), { ...features, tradingDesk: deskAccess.receiving || deskAccess.giving });
  const signOut = async () => { await logout(); router.replace("/(auth)/login"); };
  if (desk) {
    type Item = (typeof items)[number];
    const open = (item: Item) => router.push(item.to as never);
    const columns: Col<Item>[] = [
      { key: "destination", label: "Destination", render: item => (
        <View style={s.row}><NavIcon name={item.icon} size={18} color={C.paper} /><Text style={[TYPE.textSm, { color: C.white }]}>{item.label}</Text></View>
      ) },
      { key: "description", label: "Use it to", flex: 1.6, render: item => descriptions[item.to] },
      { key: "open", label: "Action", width: 70, align: "right", render: item => (
        <Btn small label="Open" accessibilityLabel={`Open ${item.label}`} onPress={() => open(item)} />
      ) },
    ];
    return (
      <Page fit testID="more">
        <PageHead title="More" sub="Account, tools and help."
          right={<Btn small label="Sign out" onPress={signOut} testID="more-sign-out" />} />
        <DTable label="Dealer tools" rows={items} columns={columns} rowKey={item => item.to} onOpen={open} />
      </Page>
    );
  }
  return (
    <Page testID="more">
      <Text accessibilityRole="header" style={[TYPE.displayMd, { color: C.white }]}>More</Text>
      <View style={s.list}>
        {items.map((i) => (
          <View key={i.to} style={s.line}>
            <Item icon={i.icon} label={i.label} chevron desk={desk} onPress={() => router.push(i.to as never)} testID={`more-${i.to.slice(1)}`} />
          </View>
        ))}
        <Item icon="back" label="Sign out" desk={desk} testID="more-sign-out" onPress={signOut} />
      </View>
    </Page>
  );
}

const s = StyleSheet.create({
  list: { borderTopWidth: 1, borderTopColor: C.mist, borderBottomWidth: 1, borderBottomColor: C.mist },
  line: { borderBottomWidth: 1, borderBottomColor: C.mist },
  row: { flexDirection: "row", alignItems: "center", gap: 14 },
});
