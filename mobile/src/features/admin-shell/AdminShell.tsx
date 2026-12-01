import React, { useCallback, useEffect, useState } from "react";
import { View } from "react-native";
import { Slot, usePathname, useRouter } from "expo-router";
import WebAdminDashboard from "@/src/components/WebAdminDashboard";
import { useAuth } from "@/src/context/AuthContext";
import type { CockpitView } from "@/src/features/admin-dashboard/types";
import { darkPalette } from "@/src/theme/ThemeContext";
import { storage } from "@/src/utils/storage";
import { AdminSidebar } from "./AdminSidebar";
import type { AdminDestination } from "./nav";

const COLLAPSED_KEY = "admin.sidebar.collapsed";

function initialsOf(
  user: { name?: string | null; email?: string; dealer_info?: { first_name: string; last_name: string } } | null,
) {
  const first = user?.dealer_info?.first_name || user?.name?.split(" ")[0] || "";
  const last = user?.dealer_info?.last_name || user?.name?.split(" ").slice(1).join(" ") || "";
  const init = (first.trim().charAt(0) + last.trim().charAt(0)).toUpperCase();
  return init || (user?.email ? user.email.charAt(0).toUpperCase() : "A");
}

/**
 * Wide-screen web admin: a left sidebar and the selected section beside it. Data Governance is a route (rendered
 * through the Slot); every other section is a view of the cockpit dashboard.
 */
export function AdminShell() {
  const c = darkPalette; // matches the dark-only cockpit screens
  const router = useRouter();
  const pathname = usePathname() || "/";
  const { user, logout } = useAuth();
  const onGovernance = pathname.startsWith("/governance");
  const [view, setView] = useState<CockpitView>("home");
  const [collapsed, setCollapsed] = useState(false);
  const [incoming, setIncoming] = useState(0);

  useEffect(() => {
    void storage.getItem<boolean>(COLLAPSED_KEY, false).then((v) => setCollapsed(!!v));
  }, []);

  const toggleCollapsed = useCallback(() => {
    setCollapsed((prev) => {
      void storage.setItem(COLLAPSED_KEY, !prev);
      return !prev;
    });
  }, []);

  const navigate = useCallback(
    (to: AdminDestination) => {
      if (to === "governance") {
        if (!onGovernance) router.push("/(app)/governance");
        return;
      }
      setView(to);
      if (onGovernance) router.replace("/(app)");
    },
    [onGovernance, router],
  );

  const onLogout = useCallback(async () => {
    await logout();
    router.replace("/(auth)/login");
  }, [logout, router]);

  return (
    <View style={{ flex: 1, flexDirection: "row", backgroundColor: c.bg }}>
      <AdminSidebar
        active={onGovernance ? "governance" : view}
        onNavigate={navigate}
        collapsed={collapsed}
        onToggleCollapsed={toggleCollapsed}
        incomingCount={incoming}
        user={{ name: user?.name, email: user?.email, initials: initialsOf(user as never) }}
        onLogout={onLogout}
      />
      <View style={{ flex: 1, minWidth: 0 }}>
        {onGovernance ? <Slot /> : <WebAdminDashboard nav={{ view, setView }} onIncomingCount={setIncoming} />}
      </View>
    </View>
  );
}
