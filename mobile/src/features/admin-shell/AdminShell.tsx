import React, { useCallback, useEffect, useMemo, useState, useSyncExternalStore } from "react";
import { AdminBar } from "./AdminBar";
import { View } from "react-native";
import { Navigator, Slot, useGlobalSearchParams, usePathname, useRouter, useSegments } from "expo-router";
import WebAdminDashboard from "@/src/features/admin-shell/DashboardPanel";
import { apiFetch } from "@/src/api";
import { manualMonitoring } from "@/src/features/operations/economy";
import { useAuth } from "@/src/context/AuthContext";
import { authGeneration, subscribeAuthGeneration } from "@/src/context/authGeneration";
import type { CockpitView } from "@/src/features/admin-dashboard/types";
import { useCockpitColors } from "@/src/theme/cockpit";
import { useFeatures } from "@/src/utils/features";
import { storage } from "@/src/utils/storage";
import { isAppVisible, onAppVisible } from "@/src/utils/appVisible";
import { startVisibleRefresh } from "./visibleRefresh";
import { AdminSidebar } from "./AdminSidebar";
import { NAV_GROUPS, type AdminDestination } from "./nav";

const COLLAPSED_KEY = "admin.sidebar.collapsed";
// Cockpit sections that live in the address (?view=), so a link, the back button and a refresh land on the same one.
const VIEWS = new Set<string>(NAV_GROUPS.flatMap((g) => g.items.map((i) => i.key)).filter((k) => !["governance", "status", "backups", "operations"].includes(k)));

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
 * through the navigator); every other section is a view of the cockpit dashboard, named in the address (?view=rewards) so
 * deep links, back/forward and refresh work.
 *
 * This group's navigator stays mounted on every section (#1505). Without it the router has nowhere inside the shell to
 * put the next section: it stacked another whole shell on each click, and crashed after Governance.
 */
/** How often the open-findings count is re-read while an admin screen stays open: each minute, or never in economy
 * mode (it is still read on every navigation). */
export function findingsRefreshMs(): number | null {
  return manualMonitoring() ? null : 60000;
}

/** The one route the shell draws. Any other never starts, not even for the moment before the Overview replaces it: a
 * phone screen such as /scan clears the kept scan and asks for the camera as it opens (#1505). */
function GovernanceOnly() {
  const { state } = Navigator.useContext();
  return state.routes[state.index].name === "governance" ? <Slot /> : null;
}

export function AdminShell() {
  const c = useCockpitColors();
  const router = useRouter();
  const pathname = usePathname() || "/";
  const { user, logout } = useAuth();
  const onGovernance = pathname.startsWith("/governance");
  const params = useGlobalSearchParams<{ view?: string }>(); // the address belongs to the route inside the Slot
  const { rewards } = useFeatures();
  const requested = useMemo<CockpitView>(
    // ?view=users was Users & permissions, now part of Accounts (#1081): old links still land there. A voucher alert
    // opens /rewards, the phone's page, which here is the Rewards section (#1499).
    () => (params.view === "users" ? "dealers" : params.view && VIEWS.has(params.view) ? (params.view as CockpitView)
      : pathname === "/rewards" ? "rewards" : "home"),
    [params.view, pathname],
  );
  const view = requested === "rewards" && !rewards ? "home" : requested;
  const setView = useCallback(
    (to: CockpitView) => router.push({ pathname: "/(app)", params: to === "home" ? {} : { view: to } }),
    [router],
  );
  // The shell has no other routes: an address such as /profile shows the Overview, under the Overview's own address.
  // Operations, status and backups open over the shell, outside its group, and are left alone.
  const [group, screen] = useSegments() as string[];
  const elsewhere = group === "(app)" && !!screen && screen !== "governance";
  useEffect(() => {
    if (elsewhere) router.replace("/(app)");
  }, [elsewhere, router]);
  const [collapsed, setCollapsed] = useState(false);
  const [attention, setAttention] = useState(0);
  const generation = useSyncExternalStore(subscribeAuthGeneration, authGeneration, authGeneration);
  const badgeScope = JSON.stringify([user?.id, generation]);
  const [badge, setBadge] = useState<{ scope: string; open: number } | null>(null);
  const findings = badge?.scope === badgeScope ? badge.open : 0;

  // Rapid navigation shares a five-second start limit. Economy mode never schedules recurring reads.
  // A failed read keeps this login's last count. The full findings screen has its own immediate refresh.
  useEffect(() => {
    if (user?.role !== "admin") return;
    const controller = new AbortController();
    const read = () => apiFetch("/api/admin/findings/summary?badge=1", { signal: controller.signal, generation })
      .then((s: any) => {
        if (!controller.signal.aborted && generation === authGeneration() && typeof s?.open === "number") {
          setBadge({ scope: badgeScope, open: s.open });
        }
      })
      .catch((e: any) => { if (!controller.signal.aborted) console.warn("[admin] open findings not read", e?.message); });
    const every = findingsRefreshMs();
    const stop = startVisibleRefresh(read, every, () =>
      isAppVisible() && (typeof document === "undefined" || document.visibilityState !== "hidden"),
      (resume) => {
        const off = onAppVisible(resume);
        const visible = () => { if (document.visibilityState === "visible") resume(); };
        if (typeof document !== "undefined") document.addEventListener("visibilitychange", visible);
        return () => {
          off();
          if (typeof document !== "undefined") document.removeEventListener("visibilitychange", visible);
        };
      }, badgeScope);
    return () => { stop(); controller.abort(); };
  }, [user?.role, badgeScope, generation, pathname]);

  useEffect(() => {
    void storage.getItem<boolean>(COLLAPSED_KEY, false).then((v) => setCollapsed(!!v));
  }, []);

  const toggleCollapsed = useCallback(() => {
    const next = !collapsed;
    setCollapsed(next);
    // Outside the state update (it may run twice); storage never throws, so a failure only means it isn't remembered.
    void storage.setItem(COLLAPSED_KEY, next);
  }, [collapsed]);

  const navigate = useCallback(
    (to: AdminDestination) => {
      if (to === "status" || to === "operations" || to === "backups") {
        router.push(("/" + to) as never); // each is its own full-screen route
        return;
      }
      if (to === "governance") {
        if (!onGovernance) router.push("/(app)/governance");
        return;
      }
      setView(to);
    },
    [onGovernance, router, setView],
  );

  const onLogout = useCallback(async () => {
    await logout();
    router.replace("/(auth)/login");
  }, [logout, router]);

  return (
    <View nativeID="trade-admin" style={{ flex: 1, flexDirection: "row", backgroundColor: c.bg }}>
      <AdminSidebar
        active={onGovernance ? "governance" : view}
        onNavigate={navigate}
        collapsed={collapsed}
        onToggleCollapsed={toggleCollapsed}
        attentionCount={attention}
        findingsCount={findings}
        user={{ name: user?.name, email: user?.email, initials: initialsOf(user as never) }}
        onLogout={onLogout}
      />
      <View style={{ flex: 1, minWidth: 0 }}>
        <AdminBar active={onGovernance ? "governance" : view} />
        {onGovernance ? null : <WebAdminDashboard nav={{ view, setView }} onAttentionCount={setAttention} />}
        <View style={onGovernance ? { flex: 1 } : { display: "none" }}>
          <Navigator><GovernanceOnly /></Navigator>
        </View>
      </View>
    </View>
  );
}
