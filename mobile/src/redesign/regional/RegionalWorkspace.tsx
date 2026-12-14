/**
 * A regional manager's own sign-in, in the dealer design (#972): regional reporting beside a short menu (a bar at the
 * foot on the phone) with Overview, Security and Sign out. It takes the place of the navigator, so a
 * regional manager never mounts a dealer or admin page, whatever address is opened.
 */
import React, { useState } from "react";
import { Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import ChartColumn from "lucide-react-native/icons/chart-column";
import LogOut from "lucide-react-native/icons/log-out";
import ShieldCheck from "lucide-react-native/icons/shield-check";

import { apiFetch } from "@/src/api";
import { Wordmark } from "@/src/components/brand/Wordmark";
import { toast } from "@/src/components/feedback/toast";
import { useAuth } from "@/src/context/AuthContext";
import { sidebar } from "../DealerSidebar";
import { body, TYPE } from "../fonts";
import { PageHead } from "../Page";
import { SecurityCard } from "../profile/cards";
import { desktopViewport } from "../ScrollRegion";
import { MainArea, SkipLink } from "../SkipLink";
import { C, LAYOUT, useDesk } from "../tokens";
import { Btn, Panel } from "../ui";
import { RegionalPage } from "./parts";
import { RegionalOverview } from "./RegionalOverview";

const MENU = [{ key: "overview", label: "Overview", Icon: ChartColumn }, { key: "security", label: "Security", Icon: ShieldCheck }] as const;

function Security() {
  const { logout } = useAuth();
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
    <RegionalPage testID="regional-security">
      <PageHead title="Security" sub="Your password and how you sign in." />
      <View style={s.cards}>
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
  const [place, go] = useState<"overview" | "security">("overview");
  const name = [user?.dealer_info?.first_name, user?.dealer_info?.last_name].filter(Boolean).join(" ") || user?.name || user?.email;
  // The Overview stays mounted behind Security, so its period, search and chosen dealership are kept.
  const page = (
    <>
      <View style={place === "overview" ? s.fill : s.hidden}><RegionalOverview /></View>
      {place === "security" ? <Security /> : null}
    </>
  );
  const items = MENU.map((item) => ({ ...item, on: item.key === place, open: () => go(item.key) }));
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
        <View style={sidebar.rail} role="navigation" accessibilityLabel="Regional navigation" testID="regional-sidebar">
          <ScrollView style={sidebar.menu} contentContainerStyle={sidebar.items}>
            <View style={sidebar.brand}><Wordmark height={40} tone="onDark" tagline /></View>
            <View style={sidebar.profile}>
              <Text style={sidebar.greeting}>Signed in as</Text>
              <Text numberOfLines={2} style={sidebar.welcomeName}>{name}</Text>
              <Text style={sidebar.welcomeDealer}>Regional manager</Text>
            </View>
            {items.map(({ key, label, Icon, on, open }) => (
              <Pressable key={key} role="button" aria-current={on ? "page" : undefined} accessibilityLabel={label} onPress={open} testID={`regional-nav-${key}`}
                style={({ hovered }) => [sidebar.link, on ? sidebar.selected : hovered && sidebar.hover]}>
                <Icon size={19} color={on ? C.brandGreenMuted : C.paper} strokeWidth={1.6} aria-hidden />
                <Text style={[sidebar.label, on && sidebar.labelActive]}>{label}</Text>
              </Pressable>))}
            <View style={sidebar.spacer} />
            <Pressable role="button" accessibilityLabel="Sign out" onPress={() => { void logout(); }} testID="regional-nav-sign-out"
              style={({ hovered }) => [sidebar.link, hovered && sidebar.signOutHover]}>
              <LogOut size={19} color={C.red} strokeWidth={1.8} aria-hidden />
              <Text style={sidebar.label}>Sign out</Text>
            </Pressable>
          </ScrollView>
        </View>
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
  actions: { flexDirection: "row", flexWrap: "wrap", gap: 10, paddingVertical: 6 },
  bar: { flexDirection: "row", backgroundColor: C.void, borderTopWidth: 1, borderTopColor: C.mist },
  tab: { flex: 1, alignItems: "center", justifyContent: "center", gap: 4 },
  label: { fontSize: 12, lineHeight: 18 },
});
