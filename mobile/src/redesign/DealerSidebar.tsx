import React, { useCallback, useEffect, useState } from "react";
import { Pressable, ScrollView, StyleSheet, Text, useWindowDimensions, View } from "react-native";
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
import Columns2 from "lucide-react-native/icons/columns-2";
import Bell from "lucide-react-native/icons/bell";
import Building from "lucide-react-native/icons/building-2";
import PanelLeftClose from "lucide-react-native/icons/panel-left-close";
import PanelLeftOpen from "lucide-react-native/icons/panel-left-open";
import { useUnreadAlerts } from "@/src/features/alerts/alerts";
import { AlertsPanel } from "./AlertsPanel";
import { TradeAppMark, Wordmark } from "@/src/components/brand/Wordmark";
import { useAuth } from "@/src/context/AuthContext";
import { useActingDealership, useRestoreActing } from "@/src/features/groups/DealershipSwitcher";
import { useChooseDealership } from "@/src/features/groups/useChooseDealership";
import { onAppVisible } from "@/src/utils/appVisible";
import { useFeatures } from "@/src/utils/features";
import { beginNavigation } from "@/src/utils/navigationPerformance";
import { body } from "./fonts";
import { jokeOfTheDay, sastDay, untilNextSastDay } from "./dadJokes";
import { useDealerDialog } from "./dealerDialogContext";
import { MENU, activeKey, shownWith, warmDealerRoute } from "./nav";
import { toggleSidebar, useSidebarCollapsed, useSidebarWidth } from "./sidebarWidth";
import { C, radius } from "./tokens";
import { initials } from "./TopBar";
import { useTradingDeskAccess } from "./trading-desk/access";

const ICONS = { home: House, getCover: ScanLine, giveCover: Send, submissions: Layers, history: History, vinReports: FileText, rewards: Gift, more: Ellipsis, tradingDesk: Columns2,
  myCovers: ShieldCheck, suppliers: Ellipsis, externalDealers: Ellipsis };
/** Below this window height a dealer group's menu, with its dealership switcher, closes up so the whole joke shows. */
const SHORT_WINDOW = 820;

/** The menu's frame. Collapsed, only icons are left, and each one's name shows to its right on hover or keyboard focus (#1551). */
export function MenuRail({ label, testID, children }: { label: string; testID: string; children: React.ReactNode }) {
  const collapsed = useSidebarCollapsed();
  return (
    <View style={[sidebar.rail, { width: useSidebarWidth() }]} testID={testID} role="navigation" accessibilityLabel={label}
      {...{ dataSet: { tooltipSide: collapsed ? "right" : undefined } } as object}>{children}</View>
  );
}

export const MenuLogo = () => (useSidebarCollapsed() ? <TradeAppMark size={32} tone="onDark" /> : <Wordmark height={40} tone="onDark" tagline />);

/** One line of the menu: its icon alone when collapsed. */
export function useMenuLine(compact?: boolean) {
  return [sidebar.link, compact && tight.link, useSidebarCollapsed() && sidebar.iconOnly];
}

export function MenuLabel({ active, children }: { active?: boolean; children: string }) {
  return useSidebarCollapsed() ? null : <Text style={[sidebar.label, active && sidebar.labelActive]}>{children}</Text>;
}

/** A line at the foot with a small button at its right, under each other when collapsed. */
export const MenuPair = ({ children }: { children: React.ReactNode }) =>
  <View style={useSidebarCollapsed() ? sidebar.stack : sidebar.settingsRow}>{children}</View>;

/** Shares a line at the foot, so the menu gets no longer and the whole joke still shows (#1560). */
export function CollapseButton({ compact }: { compact?: boolean }) {
  const collapsed = useSidebarCollapsed();
  const Icon = collapsed ? PanelLeftOpen : PanelLeftClose;
  const label = collapsed ? "Expand menu" : "Collapse menu";
  return (
    <Pressable role="button" accessibilityLabel={label} testID="web-nav-collapse" onPress={toggleSidebar} {...{ dataSet: { tooltip: label } } as object}
      style={({ hovered }) => [sidebar.small, compact && tight.small, collapsed && sidebar.wide, hovered && sidebar.hover]}>
      <Icon size={19} color={C.paper} strokeWidth={1.6} aria-hidden />
    </Pressable>
  );
}

function SidebarLink({ href, label, icon: Icon, active, compact, testID }: {
  href: Href; label: string; icon: typeof House; active: boolean; compact?: boolean; testID?: string;
}) {
  const line = useMenuLine(compact);
  return (
    <Link href={href} testID={testID} accessibilityLabel={label} aria-current={active ? "page" : undefined}
      onPressIn={() => { if (!active && typeof href === "string") warmDealerRoute(href); }}
      onPress={e => { if (!active && typeof href === "string") beginNavigation(href, e); }} style={[line, active && sidebar.selected]}>
      <Icon size={19} color={active ? C.brandGreenMuted : C.paper} strokeWidth={1.6} aria-hidden />
      <MenuLabel active={active}>{label}</MenuLabel>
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
  const { height } = useWindowDimensions();
  const compact = !!group && height < SHORT_WINDOW;
  const collapsed = useSidebarCollapsed();
  const line = useMenuLine(compact);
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
  const account = collapsed ? <Text style={sidebar.avatar}>{initials(user)}</Text> : (
    <View testID="dealer-sidebar-welcome" style={sidebar.identity}>
      <Text style={sidebar.greeting}>Signed in as</Text>
      <Text numberOfLines={2} style={sidebar.welcomeName}>{userName || name}</Text>
      {showUser ? <Text numberOfLines={2} style={sidebar.welcomeDealer}>{name}</Text> : null}
    </View>
  );
  // Reports, Recon suppliers and External dealers open from Settings (owner, 14 Dec 2026, #974; kept 25 Dec 2026),
  // so the menu stays short enough to show the whole daily joke.
  const links = shownWith(MENU, { ...features, tradingDesk: deskAccess.receiving || deskAccess.giving, covers: canGive })
    .filter(item => item.key !== "vinReports");
  const inSettings = active === "vinReports" || active === "suppliers" || active === "externalDealers";
  const signOut = async () => {
    await logout();
    router.replace("/(auth)/login");
  };

  return (
    <MenuRail testID="dealer-sidebar" label="Dealer navigation">
      <ScrollView style={sidebar.menu} contentContainerStyle={[sidebar.items, compact && tight.items]}>
        <Link href="/" style={[sidebar.brand, compact && tight.brand, collapsed && sidebar.iconOnly]} accessibilityLabel="TradeApp Home">
          <MenuLogo />
        </Link>
        {showDialog ? (
          <Pressable role="button" aria-haspopup="dialog" accessibilityLabel={`Profile: ${accountName}`} testID="web-nav-profile" {...accountTooltip}
            onPress={() => showDialog("profile")} style={({ hovered }) => [sidebar.profile, compact && tight.profile, collapsed && sidebar.iconOnly, hovered && sidebar.hover]}>
            {account}
          </Pressable>
        ) : (
          <Link href="/profile" accessibilityLabel={`Profile: ${accountName}`} aria-current={path === "/profile" ? "page" : undefined}
            testID="web-nav-profile" {...accountTooltip} style={[sidebar.profile, compact && tight.profile, collapsed && sidebar.iconOnly, path === "/profile" && sidebar.selected]}>
            {account}
          </Link>
        )}
        {group ? (
          <View style={collapsed ? line : [sidebar.switcher, compact && tight.switcher]} testID="dealership-switcher"
            {...{ dataSet: { tooltip: collapsed ? `Working in ${name}` : undefined } } as object}>
            {collapsed ? <Building size={19} color={C.paper} strokeWidth={1.6} aria-hidden /> : <Text style={sidebar.caption}>Working in</Text>}
            <select aria-label="Working dealership" value={acting ?? "all"} onChange={event => choose(event.target.value)}
              style={{ colorScheme: "dark", width: "100%", height: 34, color: C.white, background: C.void, border: `1px solid ${C.mist}`,
                borderRadius: radius.nav, paddingInline: 8, fontFamily: body(500).fontFamily, fontWeight: 500, fontSize: 13,
                // Collapsed: the same list, opened from the icon it lies over.
                ...(collapsed ? { position: "absolute", inset: 0, height: "100%", appearance: "none", color: "transparent",
                  background: "transparent", border: "none", cursor: "pointer" } : null) }}>
              <option value="all" style={choice}>All dealerships</option>
              {group.dealerships.map(dealer => <option key={dealer.id} value={dealer.id} style={choice}>{dealer.name}</option>)}
            </select>
          </View>
        ) : null}
        {links.map(item => (
          <React.Fragment key={item.key}>
            <SidebarLink href={item.to as Href} label={item.label} icon={ICONS[item.key]}
              active={active === item.key} compact={compact} testID={`web-nav-${item.key}`} />
            {item.key === "history" && <AlertsLink compact={compact} onProfile={() => showDialog ? showDialog("profile") : router.push("/profile")} />}
          </React.Fragment>
        ))}
        <View style={sidebar.spacer} />
        {collapsed ? null : <DadJoke />}
        {showDialog ? (
          <>
            <MenuPair>
              <Pressable role="button" aria-haspopup="dialog" accessibilityLabel="Help & support" testID="web-nav-help"
                onPress={() => showDialog("help")} style={({ hovered }) => [line, sidebar.settings, hovered && sidebar.hover]}>
                <CircleHelp size={19} color={C.paper} strokeWidth={1.6} aria-hidden />
                <MenuLabel>Help & support</MenuLabel>
              </Pressable>
              <CollapseButton compact={compact} />
            </MenuPair>
            <MenuPair>
              <Pressable role="button" aria-haspopup="dialog" accessibilityLabel="Settings" testID="web-nav-settings"
                aria-current={inSettings ? "location" : undefined}
                onPress={() => showDialog("settings")} style={({ hovered }) => [line, sidebar.settings, inSettings ? sidebar.selected : hovered && sidebar.hover]}>
                <Settings size={19} color={inSettings ? C.brandGreenMuted : C.paper} strokeWidth={1.6} aria-hidden />
                <MenuLabel active={inSettings}>Settings</MenuLabel>
              </Pressable>
              <Pressable role="button" accessibilityLabel="Sign out" testID="web-nav-sign-out" {...{ dataSet: { tooltip: "Sign out" } } as object}
                onPress={signOut} style={({ hovered }) => [sidebar.small, compact && tight.small, collapsed && sidebar.wide, hovered && sidebar.signOutHover]}>
                <LogOut size={19} color={C.red} strokeWidth={1.8} aria-hidden />
              </Pressable>
            </MenuPair>
          </>
        ) : (
          <>
            <SidebarLink href="/support" label="Help & support" icon={CircleHelp} active={path === "/support"} compact={compact} testID="web-nav-help" />
            <CollapseButton compact={compact} />
          </>
        )}
      </ScrollView>
    </MenuRail>
  );
}

/** #449: Alerts, under Valuation History, with the unread count; it opens the panel at the sidebar's edge. */
function AlertsLink({ onProfile, compact }: { onProfile: () => void; compact: boolean }) {
  const unread = useUnreadAlerts();
  const collapsed = useSidebarCollapsed();
  const line = useMenuLine(compact);
  const width = useSidebarWidth();
  const label = unread ? `Alerts, ${unread} unread` : "Alerts";
  const [open, setOpen] = useState(false);
  const close = useCallback(() => setOpen(false), []);
  return (
    <>
      <Pressable role="button" aria-haspopup="dialog" aria-expanded={open} testID="web-nav-alerts"
        accessibilityLabel={label} {...{ dataSet: { tooltip: collapsed ? label : undefined } } as object} onPress={() => setOpen(o => !o)}
        style={({ hovered }) => [line, (open || hovered) && sidebar.hover]}>
        <Bell size={19} color={C.paper} strokeWidth={1.6} aria-hidden />
        <MenuLabel>Alerts</MenuLabel>
        {unread ? <Text style={[sidebar.count, collapsed && sidebar.countOnIcon]} testID="web-nav-alerts-count">{unread > 99 ? "99+" : unread}</Text> : null}
      </Pressable>
      {open ? <AlertsPanel desk left={width} onClose={close} onProfile={onProfile} /> : null}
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

const choice = { color: C.white, background: C.void };

/** Also the regional manager's menu (regional/RegionalWorkspace). */
export const sidebar = StyleSheet.create({
  rail: { flexShrink: 0, backgroundColor: C.ink, borderRightWidth: 1, borderColor: C.mist },
  menu: { flex: 1, minHeight: 0 },
  items: { flexGrow: 1, paddingHorizontal: 6, paddingBottom: 10, gap: 3 },
  brand: { display: "flex", flexDirection: "row", alignItems: "center", justifyContent: "flex-start", paddingLeft: 9, height: 84, flexShrink: 0, textDecorationLine: "none" },
  profile: { display: "flex", paddingVertical: 7, paddingHorizontal: 9, borderRadius: radius.nav, marginBottom: 12, textDecorationLine: "none" },
  identity: { gap: 2, minWidth: 0 },
  greeting: { ...body(400), fontSize: 13, lineHeight: 18, color: C.paper },
  welcomeName: { ...body(700), fontSize: 18, lineHeight: 23, color: C.white },
  welcomeDealer: { ...body(400), fontSize: 13, lineHeight: 18, color: C.paper },
  link: { display: "flex", flexDirection: "row", alignItems: "center", gap: 11, minHeight: 42, paddingHorizontal: 9, borderRadius: radius.nav, textDecorationLine: "none" },
  selected: { backgroundColor: "#213C32" },
  hover: { backgroundColor: C.slate },
  label: { ...body(500), color: C.paper, fontSize: 14, lineHeight: 21 },
  labelActive: { ...body(700), color: C.white },
  settingsRow: { flexDirection: "row", alignItems: "center", gap: 3 },
  settings: { flex: 1, minWidth: 0 },
  stack: { gap: 3 },
  small: { alignItems: "center", justifyContent: "center", width: 34, height: 42, flexShrink: 0, borderRadius: radius.nav },
  wide: { width: "100%" },
  iconOnly: { justifyContent: "center", alignItems: "center", paddingLeft: 0, paddingHorizontal: 0 },
  avatar: { ...body(700), width: 34, height: 34, borderRadius: 999, borderWidth: 1, borderColor: C.dusk, overflow: "hidden",
    color: C.white, fontSize: 13, lineHeight: 32, textAlign: "center" },
  signOutHover: { backgroundColor: "rgba(255,107,107,0.12)" },
  spacer: { flexGrow: 1, minHeight: 6 },
  switcher: { paddingHorizontal: 6, marginBottom: 9, gap: 4 },
  caption: { ...body(500), fontSize: 11, lineHeight: 15, color: C.sand },
  joke: { marginBottom: 6, marginHorizontal: 3, padding: 10, gap: 3, borderRadius: radius.nav, backgroundColor: C.slate },
  jokeSetup: { ...body(500), fontSize: 12, lineHeight: 17, color: C.paper },
  jokePunchline: { ...body(700), fontSize: 12, lineHeight: 17, color: C.white },
  count: { ...body(700), marginLeft: "auto", minWidth: 22, height: 20, paddingHorizontal: 7, borderRadius: 999, overflow: "hidden",
    backgroundColor: C.amber, color: C.void, fontSize: 12, lineHeight: 20, textAlign: "center" },
  countOnIcon: { position: "absolute", top: 1, right: 1, minWidth: 16, height: 16, paddingHorizontal: 4, fontSize: 10, lineHeight: 16 },
});

/** The closed-up spacing (SHORT_WINDOW). Every word and icon keeps its size. */
const tight = StyleSheet.create({
  items: { gap: 2, paddingBottom: 6 },
  brand: { height: 68 },
  profile: { marginBottom: 4 },
  switcher: { marginBottom: 6 },
  link: { minHeight: 35 },
  small: { height: 35 },
});
