/**
 * A regional manager's own sign-in, in the dealer design (#972): regional reporting beside a short menu (a bar at the
 * foot on the phone) with Overview, Profile, Help & support and Sign out. It takes the place of the navigator, so a
 * regional manager never mounts a dealer or admin page, whatever address is opened.
 */
import React, { useState } from "react";
import { Linking, Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import ChartColumn from "lucide-react-native/icons/chart-column";
import LogOut from "lucide-react-native/icons/log-out";
import CircleHelp from "lucide-react-native/icons/circle-help";
import CircleUserRound from "lucide-react-native/icons/circle-user-round";

import { apiFetch } from "@/src/api";
import { toast } from "@/src/components/feedback/toast";
import { useAuth } from "@/src/context/AuthContext";
import { CollapseButton, MenuLabel, MenuLogo, MenuPair, MenuRail, sidebar, useMenuLine } from "../DealerSidebar";
import { body, TYPE } from "../fonts";
import { PageHead } from "../Page";
import { SecurityCard } from "../profile/cards";
import { desktopViewport } from "../ScrollRegion";
import { useSidebarCollapsed } from "../sidebarWidth";
import { MainArea, SkipLink } from "../SkipLink";
import { C, LAYOUT, useDesk } from "../tokens";
import { initials } from "../TopBar";
import { CONTACT } from "../support/content";
import { Btn, Panel, Rows } from "../ui";
import { RegionalPage } from "./parts";
import { usePlace } from "./place";
import { RegionalOverview } from "./RegionalOverview";

const MENU = [{ key: "overview", label: "Overview", Icon: ChartColumn }, { key: "profile", label: "Profile", Icon: CircleUserRound },
  { key: "help", label: "Help & support", Icon: CircleHelp }] as const;

const nameOf = (user: ReturnType<typeof useAuth>["user"]) =>
  [user?.dealer_info?.first_name, user?.dealer_info?.last_name].filter(Boolean).join(" ") || user?.name || user?.email || "";

function Facts({ rows }: { rows: [string, string][] }) {
  return <Rows>{rows.map(([label, text]) => (
    <View key={label} style={s.fact}>
      <Text style={[TYPE.textSm, { color: C.sand }]}>{label}</Text>
      <Text selectable style={[TYPE.textMd, s.value]}>{text}</Text>
    </View>))}</Rows>;
}

/** Who to ask, as on the dealer's Help & support. */
function Help() {
  return (
    <RegionalPage testID="regional-help">
      <PageHead title="Help & support" sub="Call, message or email the TradeApp support team." />
      <View style={s.cards}>
        <View style={s.card}>
          <Panel title="Contact us" style={{ flexGrow: 1 }}>
            <Facts rows={[["Phone", CONTACT.phone], ["Email", CONTACT.email], ["Hours", CONTACT.hours]]} />
            <View style={s.actions}>
              <Btn small label="Call" onPress={() => { void Linking.openURL("tel:" + CONTACT.phone.replace(/ /g, "")); }} testID="regional-help-call" />
              <Btn small label="WhatsApp" onPress={() => { void Linking.openURL("https://wa.me/" + CONTACT.whatsapp); }} testID="regional-help-whatsapp" />
              <Btn small label="Email" onPress={() => { void Linking.openURL("mailto:" + CONTACT.email); }} testID="regional-help-email" />
            </View>
          </Panel>
        </View>
        <View style={s.card}>
          <Panel title="What you can see here" style={{ flexGrow: 1 }}>
            <Text style={[TYPE.textMd, { color: C.paper }]}>Overview shows the results of the dealerships assigned to you. Choose a dealership, then View the cars, to see the cars behind its numbers.</Text>
            <Text style={[TYPE.textMd, { color: C.paper }]}>Everything here is view only. To add or remove a dealership, contact support.</Text>
          </Panel>
        </View>
      </View>
    </RegionalPage>
  );
}

function Profile() {
  const { user, logout } = useAuth();
  const [busy, setBusy] = useState(false);
  const everywhere = async () => {
    setBusy(true);
    try {
      await apiFetch("/api/auth/regional-sign-out", { method: "POST" });
      await logout();
    } catch (e: any) {
      toast.error("Couldn't sign out everywhere", e);
      setBusy(false);
    }
  };
  return (
    <RegionalPage testID="regional-profile">
      <PageHead title="Profile" sub="Your details, your password and how you sign in." />
      <View style={s.cards}>
        <View style={s.card}>
          <Panel title="Your details" style={{ flexGrow: 1 }}>
            <Facts rows={[["Name", nameOf(user)], ["Email", user?.email ?? "—"], ["Role", "Regional manager"]]} />
          </Panel>
        </View>
        <View style={s.card}><SecurityCard /></View>
        <View style={s.card}>
          <Panel title="Signed in" style={{ flexGrow: 1 }}>
            <Text style={[TYPE.textMd, { color: C.sand }]}>Sign out here, or on every phone and computer where you are signed in.</Text>
            <View style={s.actions}>
              <Btn small label="Sign out" onPress={() => { void logout(); }} testID="regional-sign-out" />
              <Btn small kind="danger" label="Sign out everywhere" disabled={busy} onPress={everywhere} testID="regional-sign-out-all" />
            </View>
          </Panel>
        </View>
      </View>
    </RegionalPage>
  );
}

export function RegionalWorkspace() {
  const desk = useDesk();
  const insets = useSafeAreaInsets();
  const { user, logout } = useAuth();
  const collapsed = useSidebarCollapsed();
  const line = useMenuLine();
  const [place, go] = usePlace();
  const name = nameOf(user);
  // The Overview stays mounted behind the other pages, so its period, search and chosen dealership are kept.
  const page = (
    <>
      <View style={place.page === "overview" ? s.fill : s.hidden}><RegionalOverview place={place} go={go} /></View>
      {place.page === "profile" ? <Profile /> : place.page === "help" ? <Help /> : null}
    </>
  );
  const items = MENU.map((item) => ({ ...item, on: item.key === place.page, open: () => go({ page: item.key, dealership: null, cars: false, car: null }) }));
  if (!desk) return (
    <View style={s.root}>
      <View style={s.fill}>{page}</View>
      <View role="navigation" accessibilityLabel="Regional navigation" style={[s.bar, { height: LAYOUT.tab + insets.bottom, paddingBottom: insets.bottom }]}>
        {items.map(({ key, label, Icon, on, open }) => (
          <Pressable key={key} role="button" aria-current={on ? "page" : undefined} accessibilityLabel={label} onPress={open} style={s.tab} testID={`regional-nav-${key}`}>
            <Icon size={22} color={on ? C.white : C.dusk} strokeWidth={1.8} aria-hidden />
            <Text style={[body(on ? 600 : 400), s.label, { color: on ? C.white : C.dusk }]}>{label}</Text>
          </Pressable>))}
      </View>
    </View>
  );
  return (
    <View style={[s.root, desktopViewport.frame]}>
      <SkipLink />
      <View style={s.row}>
        <MenuRail label="Regional navigation" testID="regional-sidebar">
          <ScrollView style={sidebar.menu} contentContainerStyle={sidebar.items}>
            <View style={[sidebar.brand, collapsed && sidebar.iconOnly]}><MenuLogo /></View>
            {collapsed ? <View style={[sidebar.profile, sidebar.iconOnly]} {...{ dataSet: { tooltip: `${name} · Regional manager` } } as object}>
              <Text style={sidebar.avatar} accessibilityLabel={`Signed in as ${name}`}>{initials(user)}</Text>
            </View> : <View style={sidebar.profile}>
              <Text style={sidebar.greeting}>Signed in as</Text>
              <Text numberOfLines={2} style={sidebar.welcomeName}>{name}</Text>
              <Text style={sidebar.welcomeDealer}>Regional manager</Text>
            </View>}
            {items.map(({ key, label, Icon, on, open }) => (
              <Pressable key={key} role="button" aria-current={on ? "page" : undefined} accessibilityLabel={label} onPress={open} testID={`regional-nav-${key}`}
                style={({ hovered }) => [line, on ? sidebar.selected : hovered && sidebar.hover]}>
                <Icon size={19} color={on ? C.brandGreenMuted : C.paper} strokeWidth={1.6} aria-hidden />
                <MenuLabel active={on}>{label}</MenuLabel>
              </Pressable>))}
            <View style={sidebar.spacer} />
            <MenuPair>
              <Pressable role="button" accessibilityLabel="Sign out" onPress={() => { void logout(); }} testID="regional-nav-sign-out"
                style={({ hovered }) => [line, sidebar.settings, hovered && sidebar.signOutHover]}>
                <LogOut size={19} color={C.red} strokeWidth={1.8} aria-hidden />
                <MenuLabel>Sign out</MenuLabel>
              </Pressable>
              <CollapseButton />
            </MenuPair>
          </ScrollView>
        </MenuRail>
        <MainArea style={[s.fill, desktopViewport.column]}>{page}</MainArea>
      </View>
    </View>
  );
}

const s = StyleSheet.create({
  root: { flex: 1, backgroundColor: C.void },
  row: { flex: 1, flexDirection: "row", minHeight: 0 },
  fill: { flex: 1, minHeight: 0 },
  hidden: { display: "none" },
  cards: { flexDirection: "row", flexWrap: "wrap", alignItems: "stretch", gap: 14 },
  card: { flexGrow: 1, flexBasis: 320, minWidth: 0 },
  fact: { flexDirection: "row", flexWrap: "wrap", justifyContent: "space-between", gap: 10, paddingVertical: 9 },
  value: { color: C.white, flexShrink: 1, textAlign: "right" },
  actions: { flexDirection: "row", flexWrap: "wrap", gap: 10, paddingVertical: 6 },
  bar: { flexDirection: "row", backgroundColor: C.void, borderTopWidth: 1, borderTopColor: C.mist },
  tab: { flex: 1, alignItems: "center", justifyContent: "center", gap: 4 },
  label: { fontSize: 12, lineHeight: 18 },
});
