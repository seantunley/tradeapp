import Activity from "lucide-react-native/icons/activity";
import Archive from "lucide-react-native/icons/archive";
import BellRing from "lucide-react-native/icons/bell-ring";
import Bot from "lucide-react-native/icons/bot";
import Mic from "lucide-react-native/icons/mic";
import Building2 from "lucide-react-native/icons/building-2";
import Car from "lucide-react-native/icons/car";
import ClipboardCheck from "lucide-react-native/icons/clipboard-check";
import Gauge from "lucide-react-native/icons/gauge";
import Gift from "lucide-react-native/icons/gift";
import Inbox from "lucide-react-native/icons/inbox";
import KeyRound from "lucide-react-native/icons/key-round";
import LayoutDashboard from "lucide-react-native/icons/layout-dashboard";
import MonitorCheck from "lucide-react-native/icons/monitor-check";
import Megaphone from "lucide-react-native/icons/megaphone";
import PlugZap from "lucide-react-native/icons/plug-zap";
import Receipt from "lucide-react-native/icons/receipt";
import ShieldCheck from "lucide-react-native/icons/shield-check";
import type { LucideIcon } from "lucide-react-native";
import type { CockpitView } from "@/src/features/admin-dashboard/types";

/** Every place the admin sidebar can go. "governance", "status" and the two consoles are their own routes; the rest are cockpit views. */
export type AdminDestination = CockpitView | "governance" | "status" | "operations" | "backups";

export type NavItem = { key: AdminDestination; label: string; icon: LucideIcon; beta?: boolean; testID: string };

export type NavGroup = { label: string; items: NavItem[] };

export function navGroupsWith(features: { rewards: boolean }, showNocs = true): NavGroup[] {
  if (features.rewards && showNocs) return NAV_GROUPS;
  return NAV_GROUPS.map((group) => ({
    ...group,
    items: group.items.filter(({ key }) =>
      key === "rewards" ? features.rewards : showNocs || (key !== "operations" && key !== "backups"),
    ),
  }));
}

export const NAV_GROUPS: NavGroup[] = [
  {
    label: "Workspace",
    items: [
      { key: "home", label: "Overview", icon: LayoutDashboard, testID: "cockpit-view-home" },
      { key: "submissions", label: "Submissions", icon: Inbox, testID: "cockpit-view-submissions" },
      { key: "recon-review", label: "Recon review", icon: ClipboardCheck, testID: "cockpit-view-recon-review" },
      { key: "dealers", label: "Accounts", icon: Building2, testID: "cockpit-view-dealers" },
      { key: "billing", label: "Billing", icon: Receipt, testID: "cockpit-view-billing" },
      { key: "rewards", label: "Rewards", icon: Gift, testID: "cockpit-view-rewards" },
    ],
  },
  {
    label: "Configuration",
    items: [
      { key: "catalogue", label: "Make catalogue", icon: Car, testID: "cockpit-view-catalogue" },
      { key: "partner-api", label: "Partner API", icon: PlugZap, testID: "cockpit-view-partner-api" },
      { key: "ai", label: "AI", icon: Bot, testID: "cockpit-view-ai" },
      { key: "ava", label: "AVA", icon: Mic, testID: "cockpit-view-ava" },
      { key: "notifications", label: "Notifications", icon: BellRing, testID: "cockpit-view-notifications" },
    ],
  },
  {
    label: "System",
    items: [
      { key: "governance", label: "Audit and logs", icon: ShieldCheck, testID: "web-admin-governance-link" },
      { key: "secrets", label: "Secrets register", icon: KeyRound, testID: "cockpit-view-secrets" },
      { key: "status", label: "NOC overview", icon: MonitorCheck, testID: "web-admin-status-link" },
      { key: "operations", label: "Operations", icon: Activity, testID: "web-admin-operations-link" },
      { key: "backups", label: "Backup NOC", icon: Archive, testID: "web-admin-backups-link" },
    ],
  },
  {
    label: "Labs",
    items: [
      { key: "rating", label: "Dealer rating", beta: true, icon: Gauge, testID: "cockpit-view-rating" },
      { key: "ads", label: "Advertising", beta: true, icon: Megaphone, testID: "cockpit-view-ads" },
    ],
  },
];
