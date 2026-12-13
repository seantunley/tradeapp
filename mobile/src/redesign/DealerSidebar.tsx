import React, { useEffect, useRef, useState } from "react";
import { Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { Link, useGlobalSearchParams, usePathname, useRouter, type Href } from "expo-router";
import House from "lucide-react-native/icons/house";
import ScanLine from "lucide-react-native/icons/scan-line";
import Send from "lucide-react-native/icons/send";
import Layers from "lucide-react-native/icons/layers";
import Clock from "lucide-react-native/icons/clock";
import FileText from "lucide-react-native/icons/file-text";
import ShieldCheck from "lucide-react-native/icons/shield-check";
import Gift from "lucide-react-native/icons/gift";
import CircleHelp from "lucide-react-native/icons/circle-help";
import Ellipsis from "lucide-react-native/icons/ellipsis";
import Settings from "lucide-react-native/icons/settings";
import ArrowRightLeft from "lucide-react-native/icons/arrow-right-left";
import ChevronDown from "lucide-react-native/icons/chevron-down";
import LogOut from "lucide-react-native/icons/log-out";
import UserRound from "lucide-react-native/icons/user-round";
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

const ICONS = { home: House, getCover: ScanLine, giveCover: Send, submissions: Layers, history: Clock, vinReports: FileText, rewards: Gift, more: Ellipsis, tradingDesk: ArrowRightLeft };
const LABELS: Partial<Record<NavKey, string>> = { submissions: "My valuations", history: "Valuation history" };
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
  const home = path === "/";
  const canGive = !!(user?.is_cover_agent ?? user?.is_pricing_agent);
  const coversActive = home && canGive && view === "covers";
  const active = coversActive ? "" : activeKey(path);
  const links = shownWith(MENU, { ...features, tradingDesk: deskAccess.receiving || deskAccess.giving });

  return (
    <View style={s.rail} testID="dealer-sidebar" role="navigation" accessibilityLabel="Dealer navigation">
      <Link href="/" style={s.brand} accessibilityLabel="TradeApp Home">
        <Wordmark height={40} tone="onDark" tagline />
      </Link>
      <ScrollView style={s.menu} contentContainerStyle={s.items}>
        <View style={s.welcome} testID="dealer-sidebar-welcome">
          <Text style={s.greeting}>Welcome</Text>
          <Text style={s.welcomeName}>{userName || name}</Text>
          {showUser ? <Text style={s.welcomeDealer}>{name}</Text> : null}
        </View>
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
        {links.filter(item => item.key !== "vinReports").map(item => (
          <React.Fragment key={item.key}>
            <SidebarLink href={item.to as Href} label={LABELS[item.key] ?? item.label} icon={ICONS[item.key]}
              active={active === item.key} testID={`web-nav-${item.key}`} />
            {canGive && item.key === "submissions" && (
              <SidebarLink href={{ pathname: "/", params: { view: "covers" } }} label="My covers"
                icon={ShieldCheck} active={coversActive} testID="web-nav-my-covers" />
            )}
          </React.Fragment>
        ))}
        <View style={s.spacer} />
        <DadJoke />
      </ScrollView>
      <AccountMenu name={name} userName={showUser ? userName : undefined} />
    </View>
  );
}

/** The dealership at the foot of the sidebar. Its arrow opens the pages that are not in the menu above (#974). */
function AccountMenu({ name, userName }: { name: string; userName?: string }) {
  const path = usePathname() || "/";
  const router = useRouter();
  const { logout } = useAuth();
  const showDialog = useDealerDialog();
  const [open, setOpen] = useState(false);
  const footer = useRef<View>(null);
  const trigger = useRef<View>(null);
  const initials = name.trim().split(/\s+/).slice(0, 2).map(part => part[0]).join("").toUpperCase();
  const accountName = userName ? `${userName} · ${name}` : name;

  useEffect(() => {
    if (!open) return;
    const outside = (event: Event) => {
      if (!(footer.current as unknown as HTMLElement | null)?.contains(event.target as Node)) setOpen(false);
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      setOpen(false);
      trigger.current?.focus();
    };
    document.addEventListener("pointerdown", outside);
    document.addEventListener("focusin", outside);
    document.addEventListener("keydown", escape);
    return () => {
      document.removeEventListener("pointerdown", outside);
      document.removeEventListener("focusin", outside);
      document.removeEventListener("keydown", escape);
    };
  }, [open]);

  // Focus goes back to the trigger first, so a dialog returns it there when it closes.
  const choose = (action: () => void) => () => { trigger.current?.focus(); setOpen(false); action(); };
  const go = (to: string) => { if (path !== to) router.push(to as Href); };
  const items = [
    { key: "profile", label: "Profile", icon: UserRound, to: "/profile", onPress: () => showDialog ? showDialog("profile") : go("/profile") },
    { key: "vinReports", label: "VIN reports", icon: FileText, to: "/vin-reports", onPress: () => go("/vin-reports") },
    { key: "help", label: "Help & support", icon: CircleHelp, to: "/support", onPress: () => showDialog ? showDialog("help") : go("/support") },
    ...(showDialog ? [{ key: "settings", label: "Settings", icon: Settings, to: "", onPress: () => showDialog("settings") }] : []),
    { key: "sign-out", label: "Sign out", icon: LogOut, to: "", onPress: async () => { await logout(); router.replace("/(auth)/login"); } },
  ];

  return (
    <View ref={footer} style={s.footer}>
      {open ? (
        <View style={s.accountMenu} testID="dealer-account-menu">
          {items.map(({ key, label, icon: Icon, to, onPress }) => (
            <Pressable key={key} role={key === "vinReports" ? "link" : "button"} accessibilityLabel={label} testID={`web-nav-${key}`} onPress={choose(onPress)}
              aria-current={path === to ? "page" : undefined} style={({ hovered }) => [s.link, path === to ? s.selected : hovered && s.hover]}>
              <Icon size={19} color={key === "sign-out" ? C.red : C.paper} strokeWidth={1.6} aria-hidden />
              <Text style={[s.label, path === to && s.labelActive]}>{label}</Text>
            </Pressable>
          ))}
        </View>
      ) : null}
      <Pressable ref={trigger} role="button" aria-expanded={open} accessibilityLabel={`Account menu: ${accountName}`} testID="web-nav-account"
        {...{ dataSet: { tooltip: accountName } } as object} onPress={() => setOpen(value => !value)}
        style={({ hovered }) => [s.account, (open || hovered) && s.hover]}>
        <View style={s.avatar}><Text style={s.initials}>{initials}</Text></View>
        <Text numberOfLines={1} style={s.dealer}>{name}</Text>
        <ChevronDown size={17} color={C.paper} strokeWidth={1.8} aria-hidden />
      </Pressable>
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
  items: { flexGrow: 1, paddingHorizontal: 6, paddingBottom: 8, gap: 3 },
  brand: { display: "flex", alignItems: "center", justifyContent: "center", height: 80, flexShrink: 0, textDecorationLine: "none" },
  welcome: { paddingHorizontal: 12, paddingTop: 4, paddingBottom: 14, gap: 3 },
  greeting: { ...body(400), fontSize: 14, lineHeight: 19, color: C.paper },
  welcomeName: { ...body(700), fontSize: 23, lineHeight: 28, color: C.white },
  welcomeDealer: { ...body(400), fontSize: 14, lineHeight: 19, color: C.paper },
  link: { display: "flex", flexDirection: "row", alignItems: "center", gap: 11, minHeight: 38, paddingHorizontal: 12, borderRadius: radius.nav, textDecorationLine: "none" },
  selected: { backgroundColor: "#213C32" },
  hover: { backgroundColor: C.slate },
  label: { ...body(500), color: C.paper, fontSize: 14, lineHeight: 21 },
  labelActive: { ...body(700), color: C.white },
  spacer: { flexGrow: 1, minHeight: 6 },
  switcher: { paddingHorizontal: 6, marginBottom: 9, gap: 4 },
  caption: { ...body(500), fontSize: 11, lineHeight: 15, color: C.sand },
  footer: { marginHorizontal: 6, paddingVertical: 8, borderTopWidth: 1, borderColor: C.mist, zIndex: 1 },
  account: { flexDirection: "row", alignItems: "center", gap: 9, minHeight: 44, paddingHorizontal: 6, borderRadius: radius.nav },
  avatar: { width: 28, height: 28, borderRadius: 14, alignItems: "center", justifyContent: "center", backgroundColor: C.paper },
  initials: { ...body(700), color: C.void, fontSize: 12 },
  dealer: { ...body(700), fontSize: 13, lineHeight: 18, color: C.white, flex: 1, minWidth: 0 },
  accountMenu: { position: "absolute", bottom: "100%", left: 0, right: 0, marginBottom: 6, padding: 4, gap: 2, borderRadius: radius.nav,
    borderWidth: 1, borderColor: C.fog, backgroundColor: C.ink, boxShadow: "0 10px 26px rgba(0,0,0,.45)" },
  joke: { marginHorizontal: 3, padding: 10, gap: 3, borderRadius: radius.nav, backgroundColor: C.slate },
  jokeSetup: { ...body(500), fontSize: 12, lineHeight: 17, color: C.paper },
  jokePunchline: { ...body(700), fontSize: 12, lineHeight: 17, color: C.white },
});
