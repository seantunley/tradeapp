import { Tabs } from "expo-router";
import { Ionicons } from "@expo/vector-icons";
import { Platform, useWindowDimensions, View } from "react-native";

import { useThemeColors } from "@/src/theme/ThemeContext";
import { useAuth } from "@/src/context/AuthContext";
import { DealershipSwitcher, useActingDealership } from "@/src/features/groups/DealershipSwitcher";
import { AdminShell } from "@/src/features/admin-shell/AdminShell";
import AgreementModal from "@/src/components/AgreementModal";
import { DealerHeader } from "@/src/features/shell/DealerHeader";
import { DealerTabBar } from "@/src/features/shell/DealerTabBar";
import { WalletSuspendBanner } from "@/src/components/billing/WalletCard";

export default function AppLayout() {
  const colors = useThemeColors();
  const { user } = useAuth();
  const acting = useActingDealership(); // dealer groups: switching dealership reloads every screen's data
  const { width } = useWindowDimensions();
  const isDealer = user?.role === "dealer";
  const isAdmin = user?.role === "admin";

  // The UI refresh (docs/design/ui-refresh.md): on web at 1024 px and wider a dealer gets the desktop header
  // (DealerHeader) on every page; phones and narrow web get the refresh's tab bar (DealerTabBar). Admins keep their
  // own screens (the cockpit on wide web, the standard tab bar elsewhere).
  const isWebDealerWide =
    Platform.OS === "web" && width >= 1024 && isDealer;

  // Wide-screen web admin cockpit: a left sidebar with every section (Data Governance included) beside it.
  if (Platform.OS === "web" && isAdmin && width >= 1024) {
    return (
      <View style={{ flex: 1, backgroundColor: colors.bg }}>
        <AdminShell />
        <AgreementModal />
      </View>
    );
  }

  // Five tabs (Home, History, Submit, Billing, Profile); everything else is reached from Home, the header and Profile.
  return (
    <View style={{ flex: 1 }}>
      <WalletSuspendBanner />
      <DealershipSwitcher />
      {isWebDealerWide ? <DealerHeader /> : null}
      <Tabs
        key={acting ?? "home"}
        tabBar={isDealer ? (props) => (isWebDealerWide ? null : <DealerTabBar {...props} />) : undefined}
        screenOptions={{
          headerShown: false,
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
          name="billing"
          options={{
            // Billing lives in the bottom tab bar (moved out of the
            // home-screen flip-tiles Nov 2026). Kept visible for both
            // dealers and admins so it's always one tap away.
            title: "Billing",
            tabBarIcon: ({ color, size }) => <Ionicons name="receipt-outline" color={color} size={size} />,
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
        <Tabs.Screen name="why" options={{ href: null }} />
      </Tabs>
      <AgreementModal />
    </View>
  );
}
