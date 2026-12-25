import React, { useCallback, useEffect, useMemo, useState } from "react";
import { AdminBar } from "./AdminBar";
import { View } from "react-native";
import { Navigator, Slot, useGlobalSearchParams, usePathname, useRouter, useSegments } from "expo-router";
import WebAdminDashboard from "@/src/features/admin-shell/DashboardPanel";
import type { CockpitView } from "@/src/features/admin-dashboard/types";
import { useCockpitColors } from "@/src/theme/cockpit";
import { useFeatures } from "@/src/utils/features";
import { CockpitMenu } from "./CockpitMenu";
import { NAV_GROUPS, type AdminDestination } from "./nav";

const SYSTEM_PAGES = ["/status", "/operations", "/backups"];
// Cockpit sections that live in the address (?view=), so a link, the back button and a refresh land on the same one.
const VIEWS = new Set<string>(NAV_GROUPS.flatMap((g) => g.items.map((i) => i.key)).filter((k) => !["governance", "status", "backups", "operations"].includes(k)));

/**
 * Wide-screen web admin: a left sidebar and the selected section beside it. Data Governance is a route (rendered
 * through the navigator); every other section is a view of the cockpit dashboard, named in the address (?view=rewards) so
 * deep links, back/forward and refresh work.
 *
 * This group's navigator stays mounted on every section (#1505). Without it the router has nowhere inside the shell to
 * put the next section: it stacked another whole shell on each click, and crashed after Governance.
 */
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
  const onGovernance = pathname.startsWith("/governance");
  const params = useGlobalSearchParams<{ view?: string; car?: string; person?: string }>(); // the address belongs to the route inside the Slot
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
  // An open car or person is in the address too (#1536), so Back closes it, and a refresh or a link opens it again.
  const setCar = useCallback((car: string | null) =>
    router.push({ pathname: "/(app)", params: car ? { view: "submissions", car } : { view: "submissions" } }), [router]);
  const setPerson = useCallback((person: string | null) =>
    router.push({ pathname: "/(app)", params: person ? { view: "dealers", person } : { view: "dealers" } }), [router]);
  const nav = { view, setView, car: (view === "submissions" && params.car) || null, setCar,
    person: (view === "dealers" && params.person) || null, setPerson };
  // The shell has no other routes: an address such as /profile shows the Overview, under the Overview's own address.
  // Operations, status and backups open over the shell, outside its group, and are left alone.
  const [group, screen] = useSegments() as string[];
  const elsewhere = group === "(app)" && !!screen && screen !== "governance";
  useEffect(() => {
    if (elsewhere) router.replace("/(app)");
  }, [elsewhere, router]);
  const [attention, setAttention] = useState(0);
  // Operations, the NOC overview and the Backup NOC open over the shell with this same menu (CockpitFrame).
  const covered = SYSTEM_PAGES.includes(pathname);

  const navigate = useCallback(
    (to: AdminDestination) => {
      if (to === "status" || to === "operations" || to === "backups") {
        router.push(("/" + to) as never); // each is its own route, drawn inside the same menu and header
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

  return (
    <View nativeID="trade-admin" style={{ flex: 1, flexDirection: "row", backgroundColor: c.bg }}>
      <CockpitMenu active={onGovernance ? "governance" : view} navigate={navigate} attention={attention} idle={covered} />
      <View style={{ flex: 1, minWidth: 0 }}>
        <AdminBar active={onGovernance ? "governance" : view} />
        {onGovernance ? null : <WebAdminDashboard nav={nav} onAttentionCount={setAttention} />}
        <View style={onGovernance ? { flex: 1 } : { display: "none" }}>
          <Navigator><GovernanceOnly /></Navigator>
        </View>
      </View>
    </View>
  );
}
