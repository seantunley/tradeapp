import { useEffect, useState } from "react";
import { Tabs } from "expo-router";
import { Ionicons } from "@expo/vector-icons";
import { Platform, StyleSheet, useWindowDimensions, View } from "react-native";

import { useThemeColors } from "@/src/theme/ThemeContext";
import { useAuth } from "@/src/context/AuthContext";
import { isHelpdesk } from "@/src/navigation/helpdesk";
import { warmDealerPages } from "@/src/navigation/pageCode";
import { DealershipSwitcher, useActingDealership } from "@/src/features/groups/DealershipSwitcher";
import { useChooseDealership } from "@/src/features/groups/useChooseDealership";
import { AdminShell } from "@/src/features/admin-shell/AdminShell";
import { dealerWideFrom, useTokens } from "@/src/redesign/tokens";
import { useRedesignAssets } from "@/src/redesign/fonts";
import { SideEdge } from "@/src/redesign/SideEdge";
import { DealerSidebar } from "@/src/redesign/DealerSidebar";
import { DealerContextMenu } from "@/src/redesign/DealerContextMenu";
import { DealerDialogs } from "@/src/redesign/DealerDialogs";
import { TabBar } from "@/src/redesign/TabBar";
import { MainArea, SkipLink } from "@/src/redesign/SkipLink";
import { useToastPill } from "@/src/components/feedback/ToastHost";
import { TradeAppLoading } from "@/src/components/brand/TradeAppLoading";
import { desktopViewport } from "@/src/redesign/ScrollRegion";
import { RegionalWorkspace } from "@/src/redesign/regional/RegionalWorkspace";
import { TradingDeskAccess } from "@/src/redesign/trading-desk/access";

/**
 * The wide admin shell and the tabs are different navigators for this one group. A closing navigator clears its
 * history just after it closes; one opened in the same moment reads the other kind's and crashes (#1505). So when the
 * window crosses the limit, nothing is drawn for one tick. Null: between the two.
 */
function useSettled(wide: boolean): boolean | null {
  const [shown, setShown] = useState(wide);
  useEffect(() => {
    const timer = setTimeout(() => setShown(wide), 0);
    return () => clearTimeout(timer);
  }, [wide]);
  return shown === wide ? wide : null;
}

export default function AppLayout() {
  const colors = useThemeColors();
  const { user, loading } = useAuth();
  const acting = useActingDealership(); // dealer groups: switching dealership reloads every screen's data
  const choose = useChooseDealership();
  const { width } = useWindowDimensions();
  const isDealer = user?.role === "dealer";
  const isAdmin = user?.role === "admin";

  // Dealers always get the Car Feed (#476; the only dealer UI since #622): the left sidebar and full window on the desktop
  // (from 960 wide; no centred column), the five-tab bar on the phone. Admin screens are unchanged.
  const redesign = isDealer;
  const isWebDealerWide =
    Platform.OS === "web" && width >= dealerWideFrom(redesign) && isDealer;
  const t = useTokens();
  const regional = user?.role === "regional_manager";
  const adminShell = useSettled(Platform.OS === "web" && isAdmin && width >= 1024);
  const fontsReady = useRedesignAssets(redesign || regional);
  useEffect(() => (isDealer ? warmDealerPages() : undefined), [isDealer]); // the next page opens at once (#1444)
  useToastPill(redesign || regional); // the redesign's toast look while a dealer is in it
  const Area = redesign ? MainArea : View; // the redesign's content area is the skip link's target

  // A rejected or ended session can reach this render before the root redirects.
  // Keep all private screens and their data requests unmounted during that gap.
  if (!user || loading || isHelpdesk(user.role) || ((redesign || regional) && !fontsReady)) {
    return <View style={[layoutStyles.loading, { backgroundColor: t.bg }]}><TradeAppLoading size="large" /></View>;
  }

  // Regional managers never mount dealer tabs, write modals or the global admin cockpit, including deep links.
  if (regional) return <RegionalWorkspace key={user.id} />;

  // Wide-screen web admin cockpit: a left sidebar with every section (Data Governance included) beside it.
  if (adminShell === null) return <View style={{ flex: 1, backgroundColor: colors.bg }} />;
  if (adminShell) {
    return (
      <View style={{ flex: 1, backgroundColor: colors.bg }}>
        <AdminShell />
      </View>
    );
  }

  // Streamlined bottom tab bar — only the three primary destinations  // (My Vehicles, Submit, Profile) live in the bar so it stays uncluttered
  // and thumb-friendly. Everything else (History, Rewards, Dealers,
  // Kredo, Give Cover, Advertising) is surfaced as flip-tiles on the home
  // screen — see /app/(app)/index.tsx for the tile grid.
  return (
    <TradingDeskAccess>
    <DealerDialogs enabled={isWebDealerWide}>
    {redesign && Platform.OS === "web" ? <DealerContextMenu /> : null}
    <View style={[{ flex: 1 }, redesign && { backgroundColor: t.bg }, isWebDealerWide && desktopViewport.frame]}>
      {isWebDealerWide ? null : <DealershipSwitcher onChoose={choose} />}
      {redesign ? <SkipLink /> : null}
      <View style={{ flex: 1, flexDirection: "row", minHeight: 0 }}>
      {redesign && isWebDealerWide ? <DealerSidebar /> : null}
      <Area style={redesign ? [{ flex: 1, backgroundColor: t.bg }, isWebDealerWide && desktopViewport.column] : { flex: 1 }}>
      {redesign && isWebDealerWide ? <SideEdge /> : null}
      <Tabs
        key={acting ?? "home"}
        backBehavior={redesign ? "history" : undefined}
        tabBar={redesign ? () => (isWebDealerWide ? null : <TabBar />) : undefined}
        screenOptions={{
          headerShown: false,
          ...(redesign ? { sceneStyle: { backgroundColor: t.bg } } : {}),
          tabBarActiveTintColor: colors.primary,
          tabBarInactiveTintColor: colors.textSecondary,
          tabBarStyle: {
            backgroundColor: colors.paper,
            borderTopColor: colors.border,
            borderTopWidth: 1,
            // Web-specific tab-bar sizing. Expo Router's default
            // tabBarStyle inherits a mobile-first height (~49dp) that
            // doesn't reserve room for the label under the icon in
            // browsers — the "Home / Profile / …" labels + descenders
            // were being clipped at the viewport bottom edge. Enough
            // padding + height so descenders (y / p / g) have room.
            ...(Platform.OS === "web"
              ? { height: 84, paddingTop: 8, paddingBottom: 16 }
              : {}),
          },
          // Don't add extra padding on the individual item on web — it
          // shrinks the inner content area and clipped the labels of
          // every tab except Submit to 1px. The container's own padding
          // above is enough.
          tabBarLabelStyle: {
            fontSize: 11,
            fontWeight: "600",
            // Web: give the label a full 16dp line-height so descenders
            // (the "y" in "My Vehicles" was getting clipped) render in
            // full. `includeFontPadding` is intentionally omitted so
            // RN Web's natural font metrics apply.
            ...(Platform.OS === "web"
              ? { marginTop: 2, marginBottom: 2, lineHeight: 16, minHeight: 16 }
              : {}),
          },
        }}
      >
        <Tabs.Screen
          name="index"
          options={{
            // Home landing page — first tab so users always have a
            // one-tap route back to the main menu / hero panel.
            title: "Home",
            tabBarIcon: ({ color, size }) => <Ionicons name="home-outline" color={color} size={size} />,
          }}
        />
        <Tabs.Screen
          name="history"
          options={{
            // Bottom tab now routes dealers/admins straight into the
            // History screen (priced + archived vehicles) instead of the
            // legacy submissions inbox. Requested Nov 2026 — "My Vehicles"
            // was clicking through to submissions.tsx but the dealer
            // actually wanted the fuller history view.
            title: "History",
            tabBarIcon: ({ color, size }) => <Ionicons name="time-outline" color={color} size={size} />,
          }}
        />
        {/* Legacy submissions inbox — hidden from the tab bar but still
            reachable via deep-links (e.g. /submissions/... after a
            push notification) so we don't break any existing routes. */}
        <Tabs.Screen name="submissions" options={{ href: null }} />
        <Tabs.Screen
          name="submit"
          options={{
            title: "Submit",
            // Dealers only — admins don't submit vehicles.
            href: isDealer ? "/submit" : null,
            tabBarIcon: ({ color, size }) => <Ionicons name="add-circle-outline" color={color} size={size} />,
          }}
        />
        <Tabs.Screen
          name="profile"
          options={{
            title: "Profile",
            tabBarIcon: ({ color, size }) => <Ionicons name="person-outline" color={color} size={size} />,
          }}
        />
        {/* All secondary destinations are hidden from the tab bar and
            reachable via the home-page tiles or their deep-links. */}
        <Tabs.Screen name="dealers" options={{ href: null }} />
        <Tabs.Screen name="rewards" options={{ href: null }} />
        <Tabs.Screen name="deal-outcomes" options={{ href: null }} />
        <Tabs.Screen name="vehicle/[id]" options={{ href: null }} />
        <Tabs.Screen name="scan" options={{ href: null }} />
        <Tabs.Screen name="cover" options={{ href: null }} />
        <Tabs.Screen name="cover/[id]" options={{ href: null }} />
        <Tabs.Screen name="external-dealers" options={{ href: null }} />
        <Tabs.Screen name="suppliers" options={{ href: null }} />
        <Tabs.Screen name="governance" options={{ href: null }} />
        <Tabs.Screen name="vin-reports/index" options={{ href: null }} />
        <Tabs.Screen name="vin-reports/new" options={{ href: null }} />
        <Tabs.Screen name="partner-api" options={{ href: null }} />
        <Tabs.Screen name="more" options={{ href: null }} />
        <Tabs.Screen name="my-covers" options={{ href: null }} />
        <Tabs.Screen name="covers/[id]" options={{ href: null }} />
        <Tabs.Screen name="trading-desk" options={{ href: null }} />
        <Tabs.Screen name="get-cover" options={{ href: null }} />
        <Tabs.Screen name="saved-drafts" options={{ href: null }} />
        <Tabs.Screen name="design" options={{ href: null }} />
        <Tabs.Screen name="since" options={{ href: null }} />
        <Tabs.Screen name="regional" options={{ href: null }} />
      </Tabs>
      </Area>
      </View>
    </View>
    </DealerDialogs>
    </TradingDeskAccess>
  );
}

/**
 * Redesign: every dealer page sits beside the desktop sidebar (each page sets its own side padding); the
 * background still fills the window.
 */
const layoutStyles = StyleSheet.create({
  loading: { flex: 1, alignItems: "center", justifyContent: "center" },
});
