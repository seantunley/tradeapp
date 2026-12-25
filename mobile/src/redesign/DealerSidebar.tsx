import React, { useCallback, useEffect, useState } from "react";
import { Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { Link, useGlobalSearchParams, usePathname, useRouter, type Href } from "expo-router";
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
import LogOut from "lucide-react-native/icons/log-out";
import Settings from "lucide-react-native/icons/settings";
import Phone from "lucide-react-native/icons/phone";
import Users from "lucide-react-native/icons/users";
import ChevronRight from "lucide-react-native/icons/chevron-right";
import Columns2 from "lucide-react-native/icons/columns-2";
import Search from "lucide-react-native/icons/search";
import Bell from "lucide-react-native/icons/bell";
import { useUnreadAlerts } from "@/src/features/alerts/alerts";
import { AlertsPanel } from "./AlertsPanel";
import { Wordmark } from "@/src/components/brand/Wordmark";
import { useAuth } from "@/src/context/AuthContext";
import { useActingDealership, useRestoreActing } from "@/src/features/groups/DealershipSwitcher";
import { useChooseDealership } from "@/src/features/groups/useChooseDealership";
import { onAppVisible } from "@/src/utils/appVisible";
import { useFeatures } from "@/src/utils/features";
import { beginNavigation } from "@/src/utils/navigationPerformance";
import { body } from "./fonts";
import { jokeOfTheDay, sastDay, untilNextSastDay } from "./dadJokes";
import { useDealerDialog } from "./dealerDialogContext";
import { MENU, activeKey, managesDealers, shownWith, warmDealerRoute } from "./nav";
import { SIDES, sideOf, type Side } from "./side";
import { C, radius } from "./tokens";
import { useTradingDeskAccess } from "./trading-desk/access";

const ICONS = { home: House, getCover: ScanLine, giveCover: Send, submissions: Layers, history: History, vinReports: FileText, rewards: Gift, more: Ellipsis, tradingDesk: Columns2,
  myCovers: ShieldCheck, suppliers: Phone, externalDealers: Users };
export const DEALER_SIDEBAR_WIDTH = 200;
const FIND_KEYS = typeof navigator !== "undefined" && /Mac/.test(navigator.userAgent ?? "") ? "⌘K" : "Ctrl K";

/** Green for getting cover, blue for giving it, in the menu as on the page (#1546). */
function SidebarLink({ href, label, icon: Icon, active, side, testID }: {
  href: Href; label: string; icon: typeof House; active: boolean; side?: Side; testID?: string;
}) {
  return (
    <Link href={href} testID={testID} accessibilityLabel={label} aria-current={active ? "page" : undefined}
      onPressIn={() => { if (!active && typeof href === "string") warmDealerRoute(href); }}
      onPress={e => { if (!active && typeof href === "string") beginNavigation(href, e); }} style={[sidebar.link, active && (side ? { backgroundColor: SIDES[side].tint } : sidebar.neutral)]}>
      {active ? <View style={[sidebar.edge, { backgroundColor: side ? SIDES[side].accent : C.paper }]} testID="sidebar-edge" /> : null}
      <Icon size={19} color={side ? SIDES[side].accent : active ? C.white : C.paper} strokeWidth={1.6} aria-hidden />
      <Text style={[sidebar.label, active && sidebar.labelActive]}>{label}</Text>
    </Link>
  );
}

export function DealerSidebar() {
  const path = usePathname() || "/";
  const { resubmit_from } = useGlobalSearchParams<{ resubmit_from?: string }>();
  const router = useRouter();
  const { user, logout } = useAuth();
  const showDialog = useDealerDialog();
  const features = useFeatures();
  const deskAccess = useTradingDeskAccess();
  useRestoreActing(user);
  const acting = useActingDealership();
  const choose = useChooseDealership();
  const group = user?.dealer_group;
  const userName = [user?.dealer_info?.first_name, user?.dealer_info?.last_name].map(part => part?.trim()).filter(Boolean).join(" ")
    || user?.name?.trim();
  const name = (acting === "all" ? group?.name || "All dealerships" : group?.dealerships.find(d => d.id === acting)?.name)
    || user?.dealership?.name || user?.company_info?.company_name || userName || "My dealership";
  const showUser = !!userName && userName !== name;
  const accountName = showUser ? `${userName} · ${name}` : name;
  const accountTooltip = { dataSet: { tooltip: accountName } } as object;
  const canGive = !!(user?.is_cover_agent ?? user?.is_pricing_agent);
  // Editing a car is part of My Valuations, not of Get cover.
  const active = path === "/submit" && resubmit_from ? "submissions" : activeKey(path);
  const account = (
    <View style={sidebar.account}>
      <View testID="dealer-sidebar-welcome" style={sidebar.identity}>
        <Text style={sidebar.greeting}>Signed in as</Text>
        <Text numberOfLines={2} style={sidebar.welcomeName}>{userName || name}</Text>
        {showUser ? <Text numberOfLines={2} style={sidebar.welcomeDealer}>{name}</Text> : null}
      </View>
      <ChevronRight size={17} color={C.sand} aria-hidden />
    </View>
  );
  // Every tool has its own line (owner, 25 Dec 2026, #1536): Reports and the suppliers no longer sit in a Settings popup.
  const links = shownWith(MENU, { ...features, tradingDesk: deskAccess.receiving || deskAccess.giving, covers: canGive, manager: managesDealers(user) });
  const signOut = async () => {
    await logout();
    router.replace("/(auth)/login");
  };

  return (
    <View style={sidebar.rail} testID="dealer-sidebar" role="navigation" accessibilityLabel="Dealer navigation">
      <ScrollView style={sidebar.menu} contentContainerStyle={sidebar.items}>
        <Link href="/" style={sidebar.brand} accessibilityLabel="TradeApp Home">
          <Wordmark height={40} tone="onDark" tagline />
        </Link>
        <View>
          {showDialog ? (
            <Pressable role="button" aria-haspopup="dialog" accessibilityLabel={`Profile: ${accountName}`} testID="web-nav-profile" {...accountTooltip}
              onPress={() => showDialog("profile")} style={({ hovered }) => [sidebar.profile, hovered && sidebar.hover]}>
              {account}
            </Pressable>
          ) : (
            <Link href="/profile" accessibilityLabel={`Profile: ${accountName}`} aria-current={path === "/profile" ? "page" : undefined}
              testID="web-nav-profile" {...accountTooltip} style={[sidebar.profile, path === "/profile" && sidebar.selected]}>
              {account}
            </Link>
          )}
          {/* On the "Signed in as" line, so it takes no height: the menu keeps room for the whole daily joke. */}
          {showDialog ? (
            <Pressable role="button" aria-haspopup="dialog" accessibilityLabel="Find anything" testID="web-nav-find"
              {...({ "aria-keyshortcuts": FIND_KEYS === "Ctrl K" ? "Control+K" : "Meta+K", dataSet: { tooltip: `Find anything (${FIND_KEYS})` } } as object)}
              onPress={() => showDialog("find")} style={({ hovered }) => [sidebar.find, hovered && sidebar.hover]}>
              <Search size={14} color={C.paper} strokeWidth={2} aria-hidden />
              <Text style={sidebar.findLabel}>Find</Text>
            </Pressable>
          ) : null}
        </View>
        {group ? (
          <View style={sidebar.switcher} testID="dealership-switcher">
            <Text style={sidebar.caption}>Working in</Text>
            <select aria-label="Working dealership" value={acting ?? "all"} onChange={event => choose(event.target.value)}
              style={{ colorScheme: "dark", width: "100%", height: 34, color: C.white, background: C.void, border: `1px solid ${C.mist}`,
                borderRadius: radius.nav, paddingInline: 8, fontFamily: body(500).fontFamily, fontWeight: 500, fontSize: 13 }}>
              <option value="all">All dealerships</option>
              {group.dealerships.map(dealer => <option key={dealer.id} value={dealer.id}>{dealer.name}</option>)}
            </select>
          </View>
        ) : null}
        {links.map(item => (
          <React.Fragment key={item.key}>
            <SidebarLink href={item.to as Href} label={item.label} icon={ICONS[item.key]}
              side={sideOf(item.key)} active={active === item.key} testID={`web-nav-${item.key}`} />
            {item.key === "history" && <AlertsLink onProfile={() => showDialog ? showDialog("profile") : router.push("/profile")} />}
          </React.Fragment>
        ))}
        <View style={sidebar.spacer} />
        <DadJoke />
      </ScrollView>
      {/* Outside the scrolling part, so help and the way out are always on screen. */}
      <View style={sidebar.foot}>
        {showDialog ? (
          <>
            <Pressable role="button" aria-haspopup="dialog" accessibilityLabel="Help & support" testID="web-nav-help"
              onPress={() => showDialog("help")} style={({ hovered }) => [sidebar.link, hovered && sidebar.hover]}>
              <CircleHelp size={19} color={C.paper} strokeWidth={1.6} aria-hidden />
              <Text style={sidebar.label}>Help & support</Text>
            </Pressable>
            <Pressable role="button" aria-haspopup="dialog" accessibilityLabel="Profile & settings" testID="web-nav-settings"
              aria-current={path === "/profile" ? "page" : undefined}
              onPress={() => showDialog("profile")} style={({ hovered }) => [sidebar.link, path === "/profile" ? sidebar.selected : hovered && sidebar.hover]}>
              <Settings size={19} color={path === "/profile" ? C.brandGreenMuted : C.paper} strokeWidth={1.6} aria-hidden />
              <Text style={[sidebar.label, path === "/profile" && sidebar.labelActive]}>Profile & settings</Text>
            </Pressable>
          </>
        ) : (
          <SidebarLink href="/support" label="Help & support" icon={CircleHelp} active={path === "/support"} testID="web-nav-help" />
        )}
        <Pressable role="button" accessibilityLabel="Sign out" testID="web-nav-sign-out" onPress={signOut}
          style={({ hovered }) => [sidebar.link, hovered && sidebar.hover]}>
          <LogOut size={19} color={C.paper} strokeWidth={1.6} aria-hidden />
          <Text style={sidebar.label}>Sign out</Text>
        </Pressable>
      </View>
    </View>
  );
}

/** #449: Alerts, under Valuation History, with the unread count; it opens the panel at the sidebar's edge. */
function AlertsLink({ onProfile }: { onProfile: () => void }) {
  const unread = useUnreadAlerts();
  const [open, setOpen] = useState(false);
  const close = useCallback(() => setOpen(false), []);
  return (
    <>
      <Pressable role="button" aria-haspopup="dialog" aria-expanded={open} testID="web-nav-alerts"
        accessibilityLabel={unread ? `Alerts, ${unread} unread` : "Alerts"} onPress={() => setOpen(o => !o)}
        style={({ hovered }) => [sidebar.link, (open || hovered) && sidebar.hover]}>
        <Bell size={19} color={C.paper} strokeWidth={1.6} aria-hidden />
        <Text style={[sidebar.label, { flex: 1 }]}>Alerts</Text>
        {unread ? <Text style={sidebar.count} testID="web-nav-alerts-count">{unread > 99 ? "99+" : unread}</Text> : null}
      </Pressable>
      {open ? <AlertsPanel desk left={DEALER_SIDEBAR_WIDTH} onClose={close} onProfile={onProfile} /> : null}
    </>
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
    <View style={sidebar.joke} testID="dad-joke">
      <Text style={sidebar.caption}>Dad joke of the day</Text>
      <Text style={sidebar.jokeSetup}>{setup}</Text>
      <Text style={sidebar.jokePunchline}>{punchline}</Text>
    </View>
  );
}

/** Also the regional manager's menu (regional/RegionalWorkspace). */
export const sidebar = StyleSheet.create({
  rail: { width: DEALER_SIDEBAR_WIDTH, flexShrink: 0, backgroundColor: C.ink, borderRightWidth: 1, borderColor: C.mist },
  menu: { flex: 1, minHeight: 0 },
  items: { flexGrow: 1, paddingHorizontal: 6, paddingBottom: 6, gap: 2 },
  brand: { display: "flex", flexDirection: "row", alignItems: "center", justifyContent: "flex-start", paddingLeft: 9, height: 72, flexShrink: 0, textDecorationLine: "none" },
  profile: { display: "flex", paddingVertical: 7, paddingHorizontal: 9, borderRadius: radius.nav, marginBottom: 6, textDecorationLine: "none" },
  account: { flexDirection: "row", alignItems: "center", gap: 6 },
  identity: { gap: 2, minWidth: 0, flex: 1 },
  greeting: { ...body(400), fontSize: 13, lineHeight: 18, color: C.paper },
  welcomeName: { ...body(700), fontSize: 18, lineHeight: 23, color: C.white },
  welcomeDealer: { ...body(400), fontSize: 13, lineHeight: 18, color: C.paper },
  link: { display: "flex", flexDirection: "row", alignItems: "center", gap: 11, minHeight: 35, paddingHorizontal: 9, borderRadius: radius.nav, textDecorationLine: "none" },
  selected: { backgroundColor: "#213C32" },
  neutral: { backgroundColor: "#2A3033" },
  edge: { position: "absolute", left: 0, top: 6, bottom: 6, width: 3, borderRadius: 2 },
  find: { position: "absolute", right: 3, top: 2, height: 26, flexDirection: "row", alignItems: "center", gap: 5, paddingHorizontal: 8,
    borderRadius: 8, borderWidth: 1, borderColor: C.mist, backgroundColor: C.void },
  findLabel: { ...body(600), color: C.paper, fontSize: 12.5, lineHeight: 16 },
  hover: { backgroundColor: C.slate },
  label: { ...body(500), color: C.paper, fontSize: 14, lineHeight: 21 },
  labelActive: { ...body(700), color: C.white },
  signOutHover: { backgroundColor: "rgba(255,107,107,0.12)" },
  foot: { flexShrink: 0, padding: 6, gap: 2, borderTopWidth: 1, borderColor: C.mist },
  spacer: { flexGrow: 1, minHeight: 6 },
  switcher: { paddingHorizontal: 6, marginBottom: 9, gap: 4 },
  caption: { ...body(500), fontSize: 11, lineHeight: 15, color: C.sand },
  joke: { marginBottom: 6, marginHorizontal: 3, padding: 10, gap: 3, borderRadius: radius.nav, backgroundColor: C.slate },
  jokeSetup: { ...body(500), fontSize: 12, lineHeight: 17, color: C.paper },
  jokePunchline: { ...body(700), fontSize: 12, lineHeight: 17, color: C.white },
  count: { ...body(700), minWidth: 22, height: 20, paddingHorizontal: 7, borderRadius: 999, overflow: "hidden",
    backgroundColor: C.amber, color: C.void, fontSize: 12, lineHeight: 20, textAlign: "center" },
});
