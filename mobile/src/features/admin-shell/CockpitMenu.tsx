import React, { useCallback, useEffect, useState, useSyncExternalStore } from "react";
import { usePathname, useRouter } from "expo-router";
import { apiFetch } from "@/src/api";
import { manualMonitoring } from "@/src/features/operations/economy";
import { useAuth } from "@/src/context/AuthContext";
import { authGeneration, subscribeAuthGeneration } from "@/src/context/authGeneration";
import { storage } from "@/src/utils/storage";
import { isAppVisible, onAppVisible } from "@/src/utils/appVisible";
import { startVisibleRefresh } from "./visibleRefresh";
import { AdminSidebar } from "./AdminSidebar";
import { AdminDetailsDialog } from "@/src/features/admin-users/AdminDetailsDialog";
import type { AdminDestination } from "./nav";

const COLLAPSED_KEY = "admin.sidebar.collapsed";

type Person = { name?: string | null; email?: string; dealer_info?: { first_name: string; last_name: string } } | null;

/** The signed-in administrator's own name, and the initials beside it. */
export function personOf(user: Person) {
  const first = (user?.dealer_info?.first_name || user?.name?.split(" ")[0] || "").trim();
  const last = (user?.dealer_info?.last_name || user?.name?.split(" ").slice(1).join(" ") || "").trim();
  const initials = (first.charAt(0) + last.charAt(0)).toUpperCase() || (user?.email || "A").charAt(0).toUpperCase();
  return { name: `${first} ${last}`.trim() || null, email: user?.email, initials };
}

/** How often the open-findings count is re-read while an admin screen stays open: each minute, or never in economy
 * mode (it is still read on every navigation). */
export function findingsRefreshMs(): number | null {
  return manualMonitoring() ? null : 60000;
}

/**
 * The cockpit's menu with what it needs: the signed-in admin, sign out, the open-findings count and whether it is
 * folded. The dashboard and the system pages (Operations, NOC overview, Backup NOC) both draw this one.
 * `rail`: the page has a menu of its own, so this one starts folded there. Unfolding it there isn't remembered.
 * `idle`: another copy is on screen, so this one doesn't read the count.
 */
export function CockpitMenu({ active, navigate, attention = 0, rail = false, idle = false, onWidth }: {
  active: AdminDestination; navigate: (to: AdminDestination) => void; attention?: number; rail?: boolean; idle?: boolean;
  onWidth?: (collapsed: boolean) => void;
}) {
  const router = useRouter();
  const pathname = usePathname() || "/";
  const { user, logout } = useAuth();
  const [collapsed, setCollapsed] = useState(rail);
  const [editing, setEditing] = useState(false);
  const generation = useSyncExternalStore(subscribeAuthGeneration, authGeneration, authGeneration);
  const badgeScope = JSON.stringify([user?.id, generation]);
  const [badge, setBadge] = useState<{ scope: string; open: number } | null>(null);
  const findings = badge?.scope === badgeScope ? badge.open : 0;

  // Rapid navigation shares a five-second start limit. Economy mode never schedules recurring reads.
  // A failed read keeps this login's last count. The full findings screen has its own immediate refresh.
  useEffect(() => {
    if (idle || user?.role !== "admin") return;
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
  }, [idle, user?.role, badgeScope, generation, pathname]);

  useEffect(() => {
    if (!rail) void storage.getItem<boolean>(COLLAPSED_KEY, false).then((v) => setCollapsed(!!v));
  }, [rail]);
  useEffect(() => onWidth?.(collapsed), [collapsed, onWidth]);

  const toggleCollapsed = useCallback(() => {
    const next = !collapsed;
    setCollapsed(next);
    // Outside the state update (it may run twice); storage never throws, so a failure only means it isn't remembered.
    if (!rail) void storage.setItem(COLLAPSED_KEY, next);
  }, [collapsed, rail]);

  const onLogout = useCallback(async () => {
    await logout();
    router.replace("/(auth)/login");
  }, [logout, router]);

  return (<>
    <AdminSidebar
      active={active}
      onNavigate={navigate}
      collapsed={collapsed}
      onToggleCollapsed={toggleCollapsed}
      attentionCount={attention}
      findingsCount={findings}
      user={personOf(user as Person)}
      onLogout={onLogout}
      onMyDetails={() => setEditing(true)}
    />
    {editing ? <AdminDetailsDialog onClose={() => setEditing(false)} /> : null}
  </>);
}
