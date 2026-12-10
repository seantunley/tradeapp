import React from "react";
import { Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { Link, usePathname, type Href } from "expo-router";
import House from "lucide-react-native/icons/house";
import ScanLine from "lucide-react-native/icons/scan-line";
import Send from "lucide-react-native/icons/send";
import Layers from "lucide-react-native/icons/layers";
import Clock from "lucide-react-native/icons/clock";
import CarFront from "lucide-react-native/icons/car-front";
import Gift from "lucide-react-native/icons/gift";
import CircleHelp from "lucide-react-native/icons/circle-help";
import ChevronRight from "lucide-react-native/icons/chevron-right";
import Ellipsis from "lucide-react-native/icons/ellipsis";
import { Wordmark } from "@/src/components/brand/Wordmark";
import { useAuth } from "@/src/context/AuthContext";
import { chooseDealership, useActingDealership, useRestoreActing } from "@/src/features/groups/DealershipSwitcher";
import { useFeatures } from "@/src/utils/features";
import { body } from "./fonts";
import { MENU, activeKey, shownWith } from "./nav";
import { C, radius } from "./tokens";

const ICONS = { home: House, getCover: ScanLine, giveCover: Send, submissions: Layers, history: Clock, vinReports: CarFront, rewards: Gift, more: Ellipsis };
export const DEALER_SIDEBAR_WIDTH = 208;

function SidebarLink({ href, label, icon: Icon, active, testID }: {
  href: Href; label: string; icon: typeof House; active: boolean; testID?: string;
}) {
  return (
    <Link href={href} asChild>
      <Pressable testID={testID} aria-current={active ? "page" : undefined}
        style={({ hovered }) => [s.link, hovered && s.hover, active && s.selected]}>
        {active && <View style={s.indicator} aria-hidden />}
        <Icon size={19} color={active ? C.white : C.paper} strokeWidth={1.6} />
        <Text style={[s.label, active && s.labelActive]}>{label}</Text>
      </Pressable>
    </Link>
  );
}

export function DealerSidebar() {
  const path = usePathname() || "/";
  const active = activeKey(path);
  const { user } = useAuth();
  const features = useFeatures();
  useRestoreActing(user);
  const acting = useActingDealership();
  const group = user?.dealer_group;
  const name = (acting === "all" ? group?.name || "All dealerships" : group?.dealerships.find(d => d.id === acting)?.name)
    || user?.dealership?.name || user?.company_info?.company_name || user?.name || "My dealership";
  const initials = name.trim().split(/\s+/).slice(0, 2).map(part => part[0]).join("").toUpperCase();
  const links = shownWith(MENU, features);

  return (
    <View style={s.rail} testID="dealer-sidebar" role="navigation" accessibilityLabel="Dealer navigation">
      <Link href="/" style={s.brand} accessibilityLabel="TradeApp Home">
        <Wordmark height={36} tone="onDark" tagline={false} />
      </Link>
      <ScrollView style={s.menu} contentContainerStyle={s.items}>
        {links.map(item => (
          <SidebarLink key={item.key} href={item.to as Href} label={item.label} icon={ICONS[item.key]}
            active={active === item.key || (item.key === "home" && path === "/since")} testID={`web-nav-${item.key}`} />
        ))}
      </ScrollView>
      <View style={s.footer}>
        <SidebarLink href="/more" label="More" icon={Ellipsis} active={(active === "more" && path !== "/profile") || path === "/privacy"} testID="web-nav-more" />
        <SidebarLink href="/support" label="Help" icon={CircleHelp} active={path === "/support"} testID="web-nav-help" />
        {group ? (
          <View style={s.switcher} testID="dealership-switcher">
            <Text style={s.caption}>Working in</Text>
            <select aria-label="Working dealership" value={acting ?? "all"} onChange={event => chooseDealership(event.target.value)}
              style={{ colorScheme: "dark", width: "100%", height: 34, color: C.white, background: C.void, border: `1px solid ${C.mist}`,
                borderRadius: radius.nav, paddingInline: 8, fontFamily: body(500).fontFamily, fontSize: 13 }}>
              <option value="all">All dealerships</option>
              {group.dealerships.map(dealer => <option key={dealer.id} value={dealer.id}>{dealer.name}</option>)}
            </select>
          </View>
        ) : null}
        <Link href="/profile" asChild>
          <Pressable accessibilityLabel={`Profile: ${name}`} aria-current={path === "/profile" ? "page" : undefined}
            style={({ hovered }) => [s.profile, hovered && s.hover, path === "/profile" && s.selected]}>
            <View style={s.avatar}><Text style={s.initials}>{initials}</Text></View>
            <View style={s.profileText}>
              <Text numberOfLines={1} style={s.dealer}>{name}</Text>
              <Text style={s.caption}>Profile</Text>
            </View>
            <ChevronRight size={15} color={C.sand} />
          </Pressable>
        </Link>
      </View>
    </View>
  );
}

const s = StyleSheet.create({
  rail: { width: DEALER_SIDEBAR_WIDTH, flexShrink: 0, backgroundColor: C.ink, borderRightWidth: 1, borderColor: C.mist, paddingHorizontal: 10 },
  brand: { display: "flex", alignItems: "center", justifyContent: "center", height: 66, flexShrink: 0, textDecorationLine: "none" },
  menu: { flex: 1, minHeight: 0 },
  items: { gap: 3, paddingVertical: 4, paddingHorizontal: 3 },
  link: { flexDirection: "row", alignItems: "center", gap: 11, minHeight: 38, paddingHorizontal: 12, borderRadius: radius.nav, textDecorationLine: "none" },
  hover: { backgroundColor: C.wash },
  selected: { backgroundColor: C.slate },
  indicator: { position: "absolute", left: 2, top: 9, bottom: 9, width: 2, borderRadius: 2, backgroundColor: C.paper },
  label: { ...body(500), color: C.paper, fontSize: 14, lineHeight: 21 },
  labelActive: { ...body(700), color: C.white },
  footer: { marginTop: 8, paddingTop: 6, paddingBottom: 12, borderTopWidth: 1, borderColor: C.mist, gap: 4 },
  switcher: { paddingHorizontal: 5, marginTop: 2, gap: 4 },
  profile: { flexDirection: "row", alignItems: "center", gap: 8, marginTop: 4, padding: 6, minHeight: 48, borderRadius: radius.nav, textDecorationLine: "none" },
  profileText: { flex: 1, minWidth: 0 },
  avatar: { width: 31, height: 31, borderRadius: 16, backgroundColor: C.paper, alignItems: "center", justifyContent: "center" },
  initials: { ...body(700), fontSize: 12, color: C.void },
  dealer: { ...body(700), fontSize: 12, color: C.white },
  caption: { ...body(500), fontSize: 11, lineHeight: 15, color: C.sand },
});
