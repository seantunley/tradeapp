import React from "react";
import { ScrollView, StyleSheet, Text, View } from "react-native";
import { Link, usePathname } from "expo-router";
import House from "lucide-react-native/icons/house";
import ScanLine from "lucide-react-native/icons/scan-line";
import Send from "lucide-react-native/icons/send";
import Layers from "lucide-react-native/icons/layers";
import Clock from "lucide-react-native/icons/clock";
import CarFront from "lucide-react-native/icons/car-front";
import Gift from "lucide-react-native/icons/gift";
import CircleHelp from "lucide-react-native/icons/circle-help";
import ChevronDown from "lucide-react-native/icons/chevron-down";
import { Wordmark } from "@/src/components/brand/Wordmark";
import { useAuth } from "@/src/context/AuthContext";
import { useActingDealership } from "@/src/features/groups/DealershipSwitcher";
import { useFeatures } from "@/src/utils/features";
import { MENU, activeKey, shownWith } from "./nav";
import { C } from "./tokens";
const ICONS = { home: House, getCover: ScanLine, giveCover: Send, submissions: Layers, history: Clock, vinReports: CarFront, rewards: Gift, more: Layers };
export const DEALER_SIDEBAR_WIDTH = 208;
export function DealerSidebar() {
  const active = activeKey(usePathname() || "/");
  const { user } = useAuth();
  const features = useFeatures();
  const acting = useActingDealership();
  const name = (acting === "all" ? user?.dealer_group?.name || "All dealerships" : user?.dealer_group?.dealerships?.find(d => d.id === acting)?.name)
    || user?.dealership?.name || user?.company_info?.company_name || user?.name || "My dealership";
  const initials = name.split(/\s+/).filter(Boolean).slice(0, 2).map(p => p[0]).join("").toUpperCase();
  return <View style={s.rail} testID="dealer-sidebar" role="navigation" accessibilityLabel="Dealer navigation">
    <Link href="/" style={s.brand} accessibilityLabel="TradeApp Home"><Wordmark height={38} tone="onDark" tagline={false} /></Link>
    <ScrollView style={s.menu} contentContainerStyle={{ gap: 1 }}>
      {shownWith(MENU, features).map(item => { const Icon = ICONS[item.key]; return <Link key={item.key} href={item.to as never} testID={`web-nav-${item.key}`} aria-current={active === item.key ? "page" : undefined} style={[s.link, active === item.key && s.selected]}>
        <Icon size={22} color={C.white} strokeWidth={1.5} /><Text style={[s.label, active === item.key && { fontWeight: "700" }]}>{item.label}</Text>
      </Link>; })}
    </ScrollView>
    <View style={s.footer}>
      <Link href="/support" style={[s.link, s.help]}><CircleHelp size={22} color={C.white} strokeWidth={1.5} /><Text style={s.label}>Help</Text></Link>
      <Link href="/profile" style={s.profile} accessibilityLabel={`Profile: ${name}`}><View style={s.avatar}><Text style={s.initials}>{initials}</Text></View><Text numberOfLines={1} style={s.dealer}>{name}</Text><ChevronDown size={16} color={C.white} /></Link>
    </View>
  </View>;
}
const s = StyleSheet.create({
  rail: { width: DEALER_SIDEBAR_WIDTH, flexShrink: 0, backgroundColor: "#101112", borderRightWidth: 1, borderColor: "#343638", paddingHorizontal: 12 },
  brand: { display: "flex", alignItems: "center", justifyContent: "center", paddingVertical: 5, textDecorationLine: "none" },
  menu: { flex: 1, marginTop: 4 },
  link: { display: "flex", flexDirection: "row", alignItems: "center", gap: 14, minHeight: 36, paddingHorizontal: 12, borderRadius: 7, textDecorationLine: "none" },
  selected: { backgroundColor: "#303335" }, label: { color: C.white, fontSize: 15, fontFamily: "System", lineHeight: 22 },
  footer: { paddingBottom: 14, paddingTop: 12 },
  help: { borderTopWidth: 1, borderBottomWidth: 1, borderColor: "#3C3F40", borderRadius: 0, paddingVertical: 10 },
  profile: { display: "flex", flexDirection: "row", alignItems: "center", gap: 9, paddingTop: 14, textDecorationLine: "none" },
  avatar: { width: 32, height: 32, borderRadius: 16, backgroundColor: C.paper, alignItems: "center", justifyContent: "center" },
  initials: { fontFamily: "System", fontSize: 13, fontWeight: "700", color: C.void }, dealer: { flex: 1, minWidth: 0, fontFamily: "System", fontWeight: "600", fontSize: 12, color: C.white },
});
