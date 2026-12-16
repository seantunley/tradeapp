import Activity from "lucide-react-native/icons/activity";
import Archive from "lucide-react-native/icons/archive";
import BellRing from "lucide-react-native/icons/bell-ring";
import Bot from "lucide-react-native/icons/bot";
import Building2 from "lucide-react-native/icons/building-2";
import Car from "lucide-react-native/icons/car";
import Gauge from "lucide-react-native/icons/gauge";
import Gift from "lucide-react-native/icons/gift";
import Inbox from "lucide-react-native/icons/inbox";
import KeyRound from "lucide-react-native/icons/key-round";
import LayoutDashboard from "lucide-react-native/icons/layout-dashboard";
import Megaphone from "lucide-react-native/icons/megaphone";
import PlugZap from "lucide-react-native/icons/plug-zap";
import Receipt from "lucide-react-native/icons/receipt";
import ShieldCheck from "lucide-react-native/icons/shield-check";
import type { LucideIcon } from "lucide-react-native";
import type { CockpitView } from "@/src/features/admin-dashboard/types";

/** Every place the admin sidebar can go. "governance" and "operations" are their own routes; the rest are cockpit views. */
export type AdminDestination = CockpitView | "governance" | "operations" | "backups";

export type NavItem = { key: AdminDestination; label: string; icon: LucideIcon; testID: string };

export type NavGroup = { label: string; items: NavItem[] };

/** The sidebar as the server's switched-on modules allow (src/utils/features): without Rewards while it is off
 *  (#440), its group then named for what is left. */
export function navGroupsWith(features: { rewards: boolean }): NavGroup[] {
  if (features.rewards) return NAV_GROUPS;
  return NAV_GROUPS.map((g) => ({
    label: g.label === "Rewards and ads" ? "Advertising" : g.label,
    items: g.items.filter((i) => i.key !== "rewards"),
  })).filter((g) => g.items.length > 0);
}

/** Grouped by the job: the daily trade desk first, money next, set-up last. */
export const NAV_GROUPS: NavGroup[] = [
  {
    label: "Trade desk",
    items: [
      { key: "home", label: "Overview", icon: LayoutDashboard, testID: "cockpit-view-home" },
      { key: "submissions", label: "Submissions", icon: Inbox, testID: "cockpit-view-submissions" },
      { key: "dealers", label: "Accounts", icon: Building2, testID: "cockpit-view-dealers" },
      { key: "rating", label: "Dealer rating (trial)", icon: Gauge, testID: "cockpit-view-rating" },
    ],
  },
  {
    label: "Money",
    items: [{ key: "billing", label: "Billing", icon: Receipt, testID: "cockpit-view-billing" }],
  },
  {
    label: "Rewards and ads",
    items: [
      { key: "rewards", label: "Rewards", icon: Gift, testID: "cockpit-view-rewards" },
      { key: "ads", label: "Advertising", icon: Megaphone, testID: "cockpit-view-ads" },
    ],
  },
  {
    label: "Set-up",
    items: [
      { key: "catalogue", label: "Make catalogue", icon: Car, testID: "cockpit-view-catalogue" },
      { key: "partner-api", label: "Partner API", icon: PlugZap, testID: "cockpit-view-partner-api" },
      { key: "ai", label: "AI", icon: Bot, testID: "cockpit-view-ai" },
      { key: "notifications", label: "Notifications", icon: BellRing, testID: "cockpit-view-notifications" },
      { key: "secrets", label: "Secrets register", icon: KeyRound, testID: "cockpit-view-secrets" },
      { key: "governance", label: "Audit and logs", icon: ShieldCheck, testID: "web-admin-governance-link" },
      { key: "operations", label: "Operations", icon: Activity, testID: "web-admin-operations-link" },
      { key: "backups", label: "Backup NOC", icon: Archive, testID: "web-admin-backups-link" },
    ],
  },
];
