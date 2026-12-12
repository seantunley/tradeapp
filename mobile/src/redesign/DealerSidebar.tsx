import React, { useEffect, useState } from "react";
import { Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { Link, usePathname, useRouter, type Href } from "expo-router";
import House from "lucide-react-native/icons/house";
import ScanLine from "lucide-react-native/icons/scan-line";
import Send from "lucide-react-native/icons/send";
import Layers from "lucide-react-native/icons/layers";
import Clock from "lucide-react-native/icons/clock";
import Gift from "lucide-react-native/icons/gift";
import CircleHelp from "lucide-react-native/icons/circle-help";
import Ellipsis from "lucide-react-native/icons/ellipsis";
import LogOut from "lucide-react-native/icons/log-out";
import Settings from "lucide-react-native/icons/settings";
import Columns2 from "lucide-react-native/icons/columns-2";
import { Wordmark } from "@/src/components/brand/Wordmark";
import { useAuth } from "@/src/context/AuthContext";
import { chooseDealership, useActingDealership, useRestoreActing } from "@/src/features/groups/DealershipSwitcher";
import { onAppVisible } from "@/src/utils/appVisible";
import { useFeatures } from "@/src/utils/features";
import { beginNavigation } from "@/src/utils/navigationPerformance";
import { body } from "./fonts";
import { jokeOfTheDay, sastDay, untilNextSastDay } from "./dadJokes";
import { useDealerDialog } from "./dealerDialogContext";
import { MENU, activeKey, shownWith, type NavKey } from "./nav";
import { C, radius } from "./tokens";
import { useTradingDeskAccess } from "./trading-desk/access";

const ICONS = { home: House, getCover: ScanLine, giveCover: Send, submissions: Layers, history: Clock, rewards: Gift, more: Ellipsis, tradingDesk: Columns2 };
const SIDEBAR_LABELS: Partial<Record<NavKey, string>> = { history: "Valuation History" };
export const DEALER_SIDEBAR_WIDTH = 248;

function SidebarLink({ href, label, icon: Icon, active, testID }: {
  href: Href; label: string; icon: typeof House; active: boolean; testID?: string;
}) {
  return (
    <Link href={href} testID={testID} accessibilityLabel={label} aria-current={active ? "page" : undefined}
      onPress={() => { if (!active && typeof href === "string") beginNavigation(href); }} style={[s.link, active && s.selected]}>
      <Icon size={19} color={active ? C.brandGreenMuted : C.paper} strokeWidth={1.6} aria-hidden />
      <Text style={[s.label, active && s.labelActive]}>{label}</Text>
    </Link>
  );
}

export function DealerSidebar() {
  const path = usePathname() || "/";
  const active = activeKey(path);
  const router = useRouter();
  const { user, logout } = useAuth();
  const showDialog = useDealerDialog();
  const features = useFeatures();
  const deskAccess = useTradingDeskAccess();
  useRestoreActing(user);
  const acting = useActingDealership();
  const group = user?.dealer_group;
  const userName = [user?.dealer_info?.first_name, user?.dealer_info?.last_name].map(part => part?.trim()).filter(Boolean).join(" ")
    || user?.name?.trim();
  const name = (acting === "all" ? group?.name || "All dealerships" : group?.dealerships.find(d => d.id === acting)?.name)
    || user?.dealership?.name || user?.company_info?.company_name || userName || "My dealership";
  const showUser = !!userName && userName !== name;
  const accountName = showUser ? `${userName} · ${name}` : name;
  const accountTooltip = { dataSet: { tooltip: accountName } } as object;
  const initials = name.trim().split(/\s+/).slice(0, 2).map(part => part[0]).join("").toUpperCase();
  const account = <Account name={name} initials={initials} />;
  const links = shownWith(MENU, { ...features, tradingDesk: deskAccess.receiving || deskAccess.giving });
  const signOut = async () => {
    await logout();
    router.replace("/(auth)/login");
  };

  return (
    <View style={s.rail} testID="dealer-sidebar" role="navigation" accessibilityLabel="Dealer navigation">
      <Link href="/" style={s.brand} accessibilityLabel="TradeApp Home">
        <Wordmark height={46} tone="onDark" tagline />
      </Link>
      <ScrollView style={s.menu} contentContainerStyle={s.items}>
        <View style={s.welcome} testID="dealer-sidebar-welcome">
          <Text style={s.greeting}>Welcome</Text>
          <Text style={s.welcomeName}>{userName || name}</Text>
          {showUser ? <Text style={s.welcomeDealer}>{name}</Text> : null}
        </View>
        {links.map(item => item.key === "vinReports" ? null : (
          <SidebarLink key={item.key} href={item.to as Href} label={SIDEBAR_LABELS[item.key] ?? item.label} icon={ICONS[item.key]}
            active={active === item.key} testID={`web-nav-${item.key}`} />
        ))}
      </ScrollView>
      <DadJoke />
      <View style={s.footer}>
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
        <View style={s.accountRow}>
          {showDialog ? (
            <Pressable role="button" aria-haspopup="dialog" accessibilityLabel={`Profile: ${accountName}`} testID="web-nav-profile" {...accountTooltip}
              onPress={() => showDialog("profile")} style={({ hovered }) => [s.profile, hovered && s.hover]}>
              {account}
            </Pressable>
          ) : (
            <Link href="/profile" accessibilityLabel={`Profile: ${accountName}`} aria-current={path === "/profile" ? "page" : undefined}
              testID="web-nav-profile" {...accountTooltip} style={[s.profile, path === "/profile" && s.selected]}>
              {account}
            </Link>
          )}
          <View style={s.footerTools}>
            {showDialog ? (
              <>
                <Pressable role="button" aria-haspopup="dialog" accessibilityLabel="Help" style={({ hovered }) => [s.iconButton, hovered && s.hover]}
                  onPress={() => showDialog("help")} testID="web-nav-help">
                  <CircleHelp size={17} color={C.paper} strokeWidth={1.6} aria-hidden />
                </Pressable>
                <Pressable role="button" aria-haspopup="dialog" accessibilityLabel="Settings" testID="web-nav-settings"
                  aria-current={active === "vinReports" ? "location" : undefined} onPress={() => showDialog("settings")}
                  style={({ hovered }) => [s.iconButton, active === "vinReports" ? s.selected : hovered && s.hover]}>
                  <Settings size={17} color={active === "vinReports" ? C.brandGreenMuted : C.paper} strokeWidth={1.7} aria-hidden />
                </Pressable>
              </>
            ) : (
              <Link href="/support" accessibilityLabel="Help" aria-current={path === "/support" ? "page" : undefined}
                testID="web-nav-help" style={[s.iconButton, path === "/support" && s.selected]}>
                <CircleHelp size={17} color={C.paper} strokeWidth={1.6} aria-hidden />
              </Link>
            )}
            <Pressable role="button" accessibilityLabel="Sign out" testID="web-nav-sign-out" onPress={signOut}
              style={({ hovered }) => [s.iconButton, hovered && s.signOutHover]}>
              <LogOut size={17} color={C.red} strokeWidth={1.7} aria-hidden />
            </Pressable>
          </View>
        </View>
      </View>
    </View>
  );
}

/** #844: the dad joke of the day, just to lighten things up. */
export function DadJoke() {
  // The sidebar stays mounted, so roll the joke over at SAST midnight, and catch up when the app or tab comes back
  // (a sleeping device's timer may not fire on time). Both clean up on unmount.
  const [day, setDay] = useState(sastDay);
  useEffect(() => {
    const timer = setTimeout(() => setDay(sastDay()), untilNextSastDay() + 1_000);
    return () => clearTimeout(timer);
  }, [day]);
  useEffect(() => onAppVisible(() => setDay(sastDay())), []);
  const [setup, punchline] = jokeOfTheDay(day * 86_400_000);
  return (
    <View style={s.joke} testID="dad-joke">
      <Text style={s.caption}>Dad joke of the day</Text>
      <Text style={s.jokeSetup}>{setup}</Text>
      <Text style={s.jokePunchline}>{punchline}</Text>
    </View>
  );
}

function Account({ name, initials }: { name: string; initials: string }) {
  return (
    <>
      <View style={s.avatar}><Text style={s.initials}>{initials}</Text></View>
      <Text numberOfLines={1} style={s.dealer}>{name}</Text>
    </>
  );
}

const s = StyleSheet.create({
  rail: { width: DEALER_SIDEBAR_WIDTH, flexShrink: 0, backgroundColor: C.ink, borderRightWidth: 1, borderColor: C.mist, paddingHorizontal: 10 },
  // The full logo, tagline included (owner, 11 Dec 2026, #844), with room above it and before the welcome block.
  brand: { display: "flex", alignItems: "center", justifyContent: "center", height: 92, paddingTop: 8, flexShrink: 0, textDecorationLine: "none" },
  menu: { flex: 1, minHeight: 0 },
  items: { gap: 3, paddingVertical: 4, paddingHorizontal: 3 },
  welcome: { paddingHorizontal: 12, paddingTop: 7, paddingBottom: 14, gap: 3 },
  greeting: { ...body(400), fontSize: 14, lineHeight: 19, color: C.paper },
  welcomeName: { ...body(700), fontSize: 23, lineHeight: 28, color: C.white },
  welcomeDealer: { ...body(400), fontSize: 14, lineHeight: 19, color: C.paper },
  link: { display: "flex", flexDirection: "row", alignItems: "center", gap: 11, minHeight: 38, paddingHorizontal: 12, borderRadius: radius.nav, textDecorationLine: "none" },
  selected: { backgroundColor: "#213C32" },
  hover: { backgroundColor: C.slate },
  label: { ...body(500), color: C.paper, fontSize: 14, lineHeight: 21 },
  labelActive: { ...body(700), color: C.white },
  footer: { marginTop: 8, paddingTop: 6, paddingBottom: 12, borderTopWidth: 1, borderColor: C.mist, gap: 4 },
  footerTools: { flexDirection: "row", alignItems: "center", flexShrink: 0 },
  switcher: { paddingHorizontal: 5, marginTop: 2, gap: 4 },
  accountRow: { flexDirection: "row", alignItems: "center", gap: 3 },
  profile: { display: "flex", flex: 1, minWidth: 0, flexDirection: "row", alignItems: "center", gap: 4, paddingVertical: 4, minHeight: 44, borderRadius: radius.nav, textDecorationLine: "none" },
  iconButton: { display: "flex", alignItems: "center", justifyContent: "center", width: 27, height: 36, borderRadius: radius.nav },
  signOutHover: { backgroundColor: "rgba(255,107,107,0.12)" },
  avatar: { width: 23, height: 23, borderRadius: 12, backgroundColor: C.paper, alignItems: "center", justifyContent: "center" },
  initials: { ...body(700), fontSize: 12, color: C.void },
  dealer: { ...body(700), fontSize: 12, lineHeight: 16, color: C.white, flex: 1, minWidth: 0 },
  caption: { ...body(500), fontSize: 11, lineHeight: 15, color: C.sand },
  joke: { marginTop: 8, marginHorizontal: 3, padding: 10, gap: 3, borderRadius: radius.nav, backgroundColor: C.slate },
  jokeSetup: { ...body(500), fontSize: 12, lineHeight: 17, color: C.paper },
  jokePunchline: { ...body(700), fontSize: 12, lineHeight: 17, color: C.white },
});
