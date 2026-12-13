import React, { useEffect, useState } from "react";
import { Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { Link, useGlobalSearchParams, usePathname, type Href } from "expo-router";
import House from "lucide-react-native/icons/house";
import ScanLine from "lucide-react-native/icons/scan-line";
import Send from "lucide-react-native/icons/send";
import Layers from "lucide-react-native/icons/layers";
import History from "lucide-react-native/icons/history";
import FileText from "lucide-react-native/icons/file-text";
import ShieldCheck from "lucide-react-native/icons/shield-check";
import Gift from "lucide-react-native/icons/gift";
import CircleHelp from "lucide-react-native/icons/circle-help";
import Ellipsis from "lucide-react-native/icons/ellipsis";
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
import { MENU, activeKey, shownWith } from "./nav";
import { C, radius } from "./tokens";
import { useTradingDeskAccess } from "./trading-desk/access";

const ICONS = { home: House, getCover: ScanLine, giveCover: Send, submissions: Layers, history: History, vinReports: FileText, rewards: Gift, more: Ellipsis, tradingDesk: Columns2 };
export const DEALER_SIDEBAR_WIDTH = 200;

function SidebarLink({ href, label, icon: Icon, active, testID }: {
  href: Href; label: string; icon: typeof House; active: boolean; testID?: string;
}) {
  return (
    <Link href={href} testID={testID} accessibilityLabel={label} aria-current={active ? "page" : undefined}
      onPress={e => { if (!active && typeof href === "string") beginNavigation(href, e); }} style={[s.link, active && s.selected]}>
      <Icon size={19} color={active ? C.brandGreenMuted : C.paper} strokeWidth={1.6} aria-hidden />
      <Text style={[s.label, active && s.labelActive]}>{label}</Text>
    </Link>
  );
}

export function DealerSidebar() {
  const path = usePathname() || "/";
  const { view } = useGlobalSearchParams<{ view?: string }>();
  const { user } = useAuth();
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
  const home = path === "/";
  const canGive = !!(user?.is_cover_agent ?? user?.is_pricing_agent);
  const coversActive = home && canGive && view === "covers";
  const active = coversActive ? "" : activeKey(path);
  const initials = (userName || name).trim().split(/\s+/).slice(0, 2).map(part => part[0]).join("").toUpperCase();
  const account = (
    <View testID="dealer-sidebar-welcome" style={s.identity}>
      <View style={s.avatar}><Text style={s.initials}>{initials}</Text></View>
      <View style={{ flex: 1, minWidth: 0 }}>
        <Text numberOfLines={2} style={s.welcomeName}>{userName || name}</Text>
        {showUser ? <Text numberOfLines={2} style={s.welcomeDealer}>{name}</Text> : null}
      </View>
    </View>
  );
  const links = shownWith(MENU, { ...features, tradingDesk: deskAccess.receiving || deskAccess.giving });

  return (
    <View style={s.rail} testID="dealer-sidebar" role="navigation" accessibilityLabel="Dealer navigation">
      <ScrollView style={s.menu} contentContainerStyle={s.items}>
        <Link href="/" style={s.brand} accessibilityLabel="TradeApp Home">
          <Wordmark height={40} tone="onDark" tagline />
        </Link>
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
        {links.map(item => {
          // Home has prominent Get and Give actions. Keep the direct links on every other screen.
          if (home && (item.key === "getCover" || item.key === "giveCover")) return null;
          return <React.Fragment key={item.key}>
            <SidebarLink href={item.to as Href} label={item.label} icon={ICONS[item.key]}
              active={active === item.key} testID={`web-nav-${item.key}`} />
            {canGive && item.key === "submissions" && (
              <SidebarLink href={{ pathname: "/", params: { view: "covers" } }} label="My Covers"
                icon={ShieldCheck} active={coversActive} testID="web-nav-my-covers" />
            )}
          </React.Fragment>;
        })}
        <View style={s.spacer} />
        <DadJoke />
        {showDialog ? (
          <>
            <Pressable role="button" aria-haspopup="dialog" accessibilityLabel="Help & support" testID="web-nav-help"
              onPress={() => showDialog("help")} style={({ hovered }) => [s.link, hovered && s.hover]}>
              <CircleHelp size={19} color={C.paper} strokeWidth={1.6} aria-hidden />
              <Text style={s.label}>Help & support</Text>
            </Pressable>
            <Pressable role="button" aria-haspopup="dialog" accessibilityLabel="Settings" testID="web-nav-settings"
              onPress={() => showDialog("settings")} style={({ hovered }) => [s.link, hovered && s.hover]}>
              <Settings size={19} color={C.paper} strokeWidth={1.6} aria-hidden />
              <Text style={s.label}>Settings</Text>
            </Pressable>
          </>
        ) : (
          <SidebarLink href="/support" label="Help & support" icon={CircleHelp} active={path === "/support"} testID="web-nav-help" />
        )}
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
      </ScrollView>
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

const s = StyleSheet.create({
  rail: { width: DEALER_SIDEBAR_WIDTH, flexShrink: 0, backgroundColor: C.ink, borderRightWidth: 1, borderColor: C.mist },
  menu: { flex: 1, minHeight: 0 },
  items: { flexGrow: 1, paddingHorizontal: 6, paddingBottom: 10, gap: 3 },
  brand: { display: "flex", alignItems: "center", justifyContent: "center", height: 80, borderBottomWidth: 1, borderBottomColor: C.mist, marginBottom: 12, flexShrink: 0, textDecorationLine: "none" },
  profile: { display: "flex", paddingTop: 16, paddingBottom: 8, paddingHorizontal: 8, marginTop: 12,
    borderTopWidth: 1, borderTopColor: C.mist, textDecorationLine: "none" },
  identity: { flexDirection: "row", alignItems: "center", gap: 10, minWidth: 0 },
  avatar: { width: 38, height: 38, borderRadius: 19, alignItems: "center", justifyContent: "center", backgroundColor: "#213C32" },
  initials: { ...body(700), color: C.green, fontSize: 14 },
  welcomeName: { ...body(700), fontSize: 15, lineHeight: 20, color: C.white },
  welcomeDealer: { ...body(400), fontSize: 13, lineHeight: 18, color: C.paper },
  link: { display: "flex", flexDirection: "row", alignItems: "center", gap: 11, minHeight: 42, paddingHorizontal: 9, borderRadius: radius.nav, textDecorationLine: "none" },
  selected: { backgroundColor: "#213C32" },
  hover: { backgroundColor: C.slate },
  label: { ...body(500), color: C.paper, fontSize: 14, lineHeight: 21 },
  labelActive: { ...body(700), color: C.white },
  spacer: { flexGrow: 1, minHeight: 6 },
  switcher: { paddingHorizontal: 6, marginBottom: 9, gap: 4 },
  caption: { ...body(500), fontSize: 11, lineHeight: 15, color: C.sand },
  joke: { marginBottom: 6, marginHorizontal: 3, padding: 10, gap: 3, borderRadius: radius.nav, backgroundColor: C.slate },
  jokeSetup: { ...body(500), fontSize: 12, lineHeight: 17, color: C.paper },
  jokePunchline: { ...body(700), fontSize: 12, lineHeight: 17, color: C.white },
});
