import { Slot, Tabs, useRouter, usePathname } from "expo-router";
import { Ionicons } from "@expo/vector-icons";
import { Platform, Pressable, StyleSheet, Text, useWindowDimensions, View } from "react-native";

import { useThemeColors } from "@/src/theme/ThemeContext";
import { useAuth } from "@/src/context/AuthContext";
import { DealershipSwitcher, useActingDealership } from "@/src/features/groups/DealershipSwitcher";
import { AdminShell } from "@/src/features/admin-shell/AdminShell";
import { dealerWideFrom, REDESIGN, useTokens } from "@/src/redesign/tokens";
import { useRedesignAssets } from "@/src/redesign/fonts";
import { TopBar } from "@/src/redesign/TopBar";
import { TabBar } from "@/src/redesign/TabBar";
import { MainArea, SkipLink } from "@/src/redesign/SkipLink";
import { useToastPill } from "@/src/components/feedback/ToastHost";

export default function AppLayout() {
  const colors = useThemeColors();
  const { user, logout } = useAuth();
  const acting = useActingDealership(); // dealer groups: switching dealership reloads every screen's data
  const router = useRouter();
  const { width } = useWindowDimensions();
  const pathname = usePathname() || "/";
  const isDealer = user?.role === "dealer";
  const isAdmin = user?.role === "admin";

  // Feb 2027 — the dealer-portal web chrome (top nav strip + "Trade with
  // confidence." footer) was previously inlined in (app)/index.tsx so
  // only Home showed it. Dave wants it on every dealer page at
  // viewport >= 1024px, so it moves up here into the layout and
  // wraps the Tabs tree. Native (iOS/Android) and narrow web still
  // see nothing — the gate below returns false and the wrap renders
  // null. Admins have a dedicated WebAdminDashboard above, so this
  // chrome is scoped to dealers only.
  // Dealer portal redesign (#211, re-skinned to Car Feed in #476), behind EXPO_PUBLIC_DEALER_REDESIGN: the top bar and
  // full window on the desktop (from 960 wide; no centred column), the five-tab bar on the phone. Admin and classic screens are unchanged
  // (classic keeps its 1024 breakpoint).
  const redesign = REDESIGN && isDealer;
  const isWebDealerWide =
    Platform.OS === "web" && width >= dealerWideFrom(redesign) && isDealer;
  const t = useTokens();
  const fontsReady = useRedesignAssets(redesign);
  useToastPill(redesign); // the redesign's toast look while a dealer is in it
  const Area = redesign ? MainArea : View; // the redesign's content area is the skip link's target

  // Active-pill resolution: Expo Router's usePathname() returns paths
  // WITHOUT the (app) group prefix, so we match on the simple suffix.
  // `/` and `/(app)` both resolve to the Home tab. Everything else is
  // the segment after the leading slash.
  const normalisedPath = pathname.replace(/^\/\(app\)/, "") || "/";
  const activeNavKey = (() => {
    if (normalisedPath === "/" || normalisedPath === "") return "home";
    if (normalisedPath.startsWith("/history")) return "history";
    if (normalisedPath.startsWith("/submit")) return "submit";
    if (normalisedPath.startsWith("/profile")) return "profile";
    return "";
  })();

  // Nav items mirror the native bottom-tab bar 1:1 — same icons,
  // same labels, same route paths (reused verbatim from the pre-move
  // index.tsx top nav so there's no routing drift).
  const navItems: Array<{
    key: string;
    label: string;
    icon: React.ComponentProps<typeof Ionicons>["name"];
    to: string;
  }> = [
    { key: "home", label: "Home", icon: "home-outline", to: "/(app)" },
    { key: "history", label: "History", icon: "time-outline", to: "/(app)/history" },
    { key: "submit", label: "Submit", icon: "add-circle-outline", to: "/(app)/submit" },
    { key: "profile", label: "Profile", icon: "person-outline", to: "/(app)/profile" },
  ];

  // Wide-screen web admin cockpit: a left sidebar with every section (Data Governance included) beside it.
  if (Platform.OS === "web" && isAdmin && width >= 1024) {
    return (
      <View style={{ flex: 1, backgroundColor: colors.bg }}>
        <AdminShell />
      </View>
    );
  }

  // The fonts are bundled, so this is a moment at most; it keeps a fallback font from flashing up first.
  if (redesign && !fontsReady) return <View style={{ flex: 1, backgroundColor: t.bg }} />;

  // Streamlined bottom tab bar — only the three primary destinations  // (My Vehicles, Submit, Profile) live in the bar so it stays uncluttered
  // and thumb-friendly. Everything else (History, Rewards, Dealers,
  // Kredo, Give Cover, Advertising) is surfaced as flip-tiles on the home
  // screen — see /app/(app)/index.tsx for the tile grid.
  return (
    <View style={{ flex: 1, ...(redesign ? { backgroundColor: t.bg } : {}) /* the design's background fills the window */ }}>
      <DealershipSwitcher />
      {redesign ? <SkipLink /> : null}
      {redesign && isWebDealerWide ? <TopBar /> : null}
      {!redesign && isWebDealerWide ? (
        <View style={webChromeStyles.topNav} testID="web-top-nav">
          <View style={webChromeStyles.topNavInner}>
            {/* Left: brand + portal label */}
            <View style={webChromeStyles.navLeft}>
              <View style={webChromeStyles.brandRow}>
                <Text style={webChromeStyles.brandTrade}>TRADE</Text>
                <View style={webChromeStyles.brandBadge}>
                  <Text style={webChromeStyles.brandBadgeText}>APP</Text>
                </View>
              </View>
              <Text style={webChromeStyles.portalLabel}>DEALER PORTAL</Text>
            </View>
            {/* Right: 5 native-styled tab items */}
            <View style={webChromeStyles.navRight}>
              {navItems.map((item) => {
                const active = item.key === activeNavKey;
                return (
                  <Pressable
                    key={item.key}
                    testID={`web-nav-${item.key}`}
                    onPress={() => router.push(item.to as never)}
                    style={({ hovered }: any) => [
                      webChromeStyles.navTab,
                      hovered && !active && webChromeStyles.navTabHover,
                    ]}
                  >
                    <Ionicons
                      name={item.icon}
                      size={22}
                      color={active ? "#FFFFFF" : "#8E8E93"}
                    />
                    <Text
                      style={[
                        webChromeStyles.navTabLabel,
                        { color: active ? "#FFFFFF" : "#8E8E93" },
                      ]}
                    >
                      {item.label}
                    </Text>
                    {active ? <View style={webChromeStyles.navTabUnderline} /> : null}
                  </Pressable>
                );
              })}
            </View>
          </View>
        </View>
      ) : null}
      <Area style={redesign ? [{ flex: 1, backgroundColor: t.bg }, isWebDealerWide && layoutStyles.column] : { flex: 1 }}>
      <Tabs
        key={acting ?? "home"}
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
            // Feb 2027 — on web viewports >= 1024px the dealer Home
            // renders its own top-nav tab bar inside index.tsx that
            // mirrors this one 1:1 (same icons, same labels, same
            // active / inactive colors). Showing two tab bars on wide
            // web was confusing Dave — hide the bottom one on wide
            // web only. Native iOS / Android and narrow web still
            // render it exactly as before.
            ...(Platform.OS === "web" && width >= 1024 && isDealer
              ? { display: "none" }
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
        <Tabs.Screen name="suppliers" options={{ href: null }} />
        <Tabs.Screen name="governance" options={{ href: null }} />
        <Tabs.Screen name="vin-reports/index" options={{ href: null }} />
        <Tabs.Screen name="vin-reports/new" options={{ href: null }} />
        <Tabs.Screen name="partner-api" options={{ href: null }} />
        <Tabs.Screen name="more" options={{ href: null }} />
        <Tabs.Screen name="covers/[id]" options={{ href: null }} />
        <Tabs.Screen name="get-cover" options={{ href: null }} />
        <Tabs.Screen name="design" options={{ href: null }} />
        <Tabs.Screen name="since" options={{ href: null }} />
      </Tabs>
      </Area>
      {!redesign && isWebDealerWide ? (
        <View style={webChromeStyles.footer} testID="web-footer">
          <View style={webChromeStyles.footerInner}>
            <Text style={webChromeStyles.footerLeft}>
              Trade with confidence.
            </Text>
            <Pressable
              testID="web-footer-link"
              onPress={() => router.push("/support" as never)}
              style={({ hovered }: any) => [
                webChromeStyles.footerLinkWrap,
                hovered && { opacity: 0.8 },
              ]}
            >
              <Text style={webChromeStyles.footerRight}>Why Trade App</Text>
              <Ionicons
                name="open-outline"
                size={13}
                color="#8E8E93"
                style={{ marginLeft: 6 }}
              />
            </Pressable>
          </View>
        </View>
      ) : null}
    </View>
  );
}

/**
 * Redesign: every dealer page sits in the top bar's 1600 column (each page sets its own side padding); the
 * background still fills the window.
 */
const layoutStyles = StyleSheet.create({
  column: { width: "100%" },
});

// =====================================================================
// Web-only chrome shared by every dealer page at viewport >= 1024px.
// Rendered only when `isWebDealerWide` is true (Platform.OS === "web"
// && width >= 1024 && role === "dealer"). Native iOS / Android and
// narrow web never mount these. Colors are pinned to the native
// dark-theme palette from `src/theme/ThemeContext.tsx` (bg #000000,
// paper #0A0A0A, border #222222, active #FFFFFF, inactive #8E8E93).
// =====================================================================
const webChromeStyles = StyleSheet.create({
  topNav: {
    width: "100%",
    height: 72,
    backgroundColor: "#151515",
    borderBottomWidth: 1,
    borderBottomColor: "#3E3E3E",
    justifyContent: "center",
    paddingHorizontal: 40,
  },
  topNavInner: {
    width: "100%",
    maxWidth: 1600,
    marginHorizontal: "auto",
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 24,
  },
  navLeft: {
    flexDirection: "row",
    alignItems: "center",
    gap: 16,
    minWidth: 0,
  },
  brandRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
  },
  brandTrade: {
    color: "#FFFFFF",
    fontSize: 18,
    fontWeight: "800",
    letterSpacing: 1,
  },
  brandBadge: {
    backgroundColor: "#FFFFFF",
    borderRadius: 8,
    paddingHorizontal: 8,
    paddingVertical: 2,
  },
  brandBadgeText: {
    color: "#151515",
    fontSize: 14,
    fontWeight: "800",
    letterSpacing: 0.5,
  },
  portalLabel: {
    color: "#B9B9B9",
    fontSize: 11,
    fontWeight: "700",
    letterSpacing: 1.5,
    textTransform: "uppercase",
  },
  navRight: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    flex: 1,
    justifyContent: "flex-end",
  },
  navTab: {
    position: "relative",
    alignItems: "center",
    justifyContent: "center",
    gap: 2,
    paddingHorizontal: 20,
    paddingVertical: 8,
    borderRadius: 10,
    minWidth: 72,
  },
  navTabHover: {
    backgroundColor: "#202020",
  },
  navTabLabel: {
    fontSize: 11,
    fontWeight: "600",
    marginTop: 2,
  },
  navTabUnderline: {
    position: "absolute",
    bottom: 0,
    left: 20,
    right: 20,
    height: 2,
    borderRadius: 2,
    backgroundColor: "#FFFFFF",
  },
  footer: {
    width: "100%",
    backgroundColor: "#151515",
    borderTopWidth: 1,
    borderTopColor: "#3E3E3E",
    paddingVertical: 20,
    paddingHorizontal: 40,
  },
  footerInner: {
    width: "100%",
    maxWidth: 1600,
    marginHorizontal: "auto",
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
  },
  footerLeft: {
    color: "#B9B9B9",
    fontSize: 13,
    fontWeight: "500",
  },
  footerLinkWrap: {
    flexDirection: "row",
    alignItems: "center",
  },
  footerRight: {
    color: "#F6F6F4",
    fontSize: 13,
    fontWeight: "600",
  },
});
