import React, { useCallback, useEffect, useMemo, useState } from "react";
import { View } from "react-native";
import { Slot, useLocalSearchParams, usePathname, useRouter } from "expo-router";
import WebAdminDashboard from "@/src/components/WebAdminDashboard";
import { apiFetch } from "@/src/api";
import { manualMonitoring } from "@/src/features/operations/economy";
import { useAuth } from "@/src/context/AuthContext";
import { authGeneration, subscribeAuthGeneration } from "@/src/context/authGeneration";
import { useSyncExternalStore } from "react";
import { isAppVisible, onAppVisible } from "@/src/utils/appVisible";
import { startVisibleRefresh } from "./visibleRefresh";
import type { CockpitView } from "@/src/features/admin-dashboard/types";
import { useCockpitColors } from "@/src/theme/cockpit";
import { storage } from "@/src/utils/storage";
import { AdminSidebar } from "./AdminSidebar";
import { NAV_GROUPS, type AdminDestination } from "./nav";

const COLLAPSED_KEY = "admin.sidebar.collapsed";
// Cockpit sections that live in the address (?view=), so a link, the back button and a refresh land on the same one.
const VIEWS = new Set<string>(NAV_GROUPS.flatMap((g) => g.items.map((i) => i.key)).filter((k) => k !== "governance"));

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
 * through the Slot); every other section is a view of the cockpit dashboard, named in the address (?view=rewards) so
 * deep links, back/forward and refresh work.
 */
/** How often the open-findings count is re-read while an admin screen stays open: each minute, or never in economy
 * mode (it is still read on every navigation). */
export function findingsRefreshMs(): number | null {
  return manualMonitoring() ? null : 60000;
}

export function AdminShell() {
  const c = useCockpitColors();
  const router = useRouter();
  const pathname = usePathname() || "/";
  const { user, logout } = useAuth();
  const generation = useSyncExternalStore(subscribeAuthGeneration, authGeneration, authGeneration);
  const scope = JSON.stringify([generation, user?.id, user?.role]);
  const onGovernance = pathname.startsWith("/governance");
  const params = useLocalSearchParams<{ view?: string }>();
  const view = useMemo<CockpitView>(
    () => (params.view && VIEWS.has(params.view) ? (params.view as CockpitView) : "home"),
    [params.view],
  );
  const setView = useCallback(
    (to: CockpitView) => router.push({ pathname: "/(app)", params: to === "home" ? {} : { view: to } }),
    [router],
  );
  const [collapsed, setCollapsed] = useState(false);
  const [incomingState, setIncomingState] = useState({ scope, count: 0 });
  const [findingsState, setFindingsState] = useState({ scope, count: 0 });
  const incoming = incomingState.scope === scope ? incomingState.count : 0;
  const findings = findingsState.scope === scope ? findingsState.count : 0;
  const setIncoming = useCallback((count: number) => { if (generation === authGeneration()) setIncomingState({ scope, count }); }, [scope, generation]);

  // Open findings from the log scans, beside "Audit and logs" on every admin screen (#293). Read on each navigation,
  // and each minute while the screen stays open. In economy mode (hosted development, where the database is meant
  // to sleep when idle, #314) there is no timer: an open tab would otherwise wake the database every minute for
  // nothing. A failed read keeps the last count; apiFetch has reported it if the server failed.
  useEffect(() => {
    if (user?.role !== "admin") return;
    const controller = new AbortController();
    const read = () => apiFetch("/api/admin/findings/summary", { signal: controller.signal, generation })
      .then((s: any) => { if (!controller.signal.aborted && generation === authGeneration() && typeof s?.open === "number") setFindingsState({ scope, count: s.open }); })
      .catch((e: any) => { if (!controller.signal.aborted) console.warn("[admin] open findings not read", e?.message); });
    const every = findingsRefreshMs();
    const stop = startVisibleRefresh(read, every, () =>
      isAppVisible() && (typeof document === "undefined" || document.visibilityState !== "hidden") &&
      (typeof navigator === "undefined" || navigator.onLine !== false),
      (resume) => {
        const off = onAppVisible(resume);
        const visible = () => { if (document.visibilityState === "visible") resume(); };
        if (typeof document !== "undefined" && typeof document.addEventListener === "function") document.addEventListener("visibilitychange", visible);
        if (typeof window !== "undefined" && typeof window.addEventListener === "function") window.addEventListener("online", resume);
        return () => {
          off();
          if (typeof document !== "undefined" && typeof document.removeEventListener === "function") document.removeEventListener("visibilitychange", visible);
          if (typeof window !== "undefined" && typeof window.removeEventListener === "function") window.removeEventListener("online", resume);
        };
      });
    return () => { stop(); controller.abort(); };
  }, [user?.role, user?.id, pathname, scope, generation]);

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
      if (to === "operations") {
        router.push("/operations" as never); // the operations console is its own full-screen route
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
    <View style={{ flex: 1, flexDirection: "row", backgroundColor: c.bg }}>
      <AdminSidebar
        active={onGovernance ? "governance" : view}
        onNavigate={navigate}
        collapsed={collapsed}
        onToggleCollapsed={toggleCollapsed}
        incomingCount={incoming}
        findingsCount={findings}
        user={{ name: user?.name, email: user?.email, initials: initialsOf(user as never) }}
        onLogout={onLogout}
      />
      <View style={{ flex: 1, minWidth: 0 }}>
        {onGovernance ? <Slot /> : <WebAdminDashboard nav={{ view, setView }} onIncomingCount={setIncoming} />}
      </View>
    </View>
  );
}
