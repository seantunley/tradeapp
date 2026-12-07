/** Dealer navigation (README §3): the desktop menu, the phone tab bar and the phone "More" list. */
import type { IconName } from "./NavIcon";

export type NavKey = "home" | "getCover" | "giveCover" | "submissions" | "history" | "vinReports" | "rewards" | "more";
export type NavItem = { key: NavKey; label: string; icon: IconName; to: string };

const item = (key: NavKey, label: string, to: string): NavItem => ({ key, label, icon: key, to });

export const MENU: NavItem[] = [
  item("home", "Home", "/"),
  item("getCover", "Get cover", "/get-cover"),
  item("giveCover", "Give cover", "/cover"),
  item("submissions", "Submissions", "/submissions"),
  item("history", "History", "/history"),
  item("vinReports", "VIN reports", "/vin-reports"),
  item("rewards", "Rewards", "/rewards"),
];

export const TABS: NavItem[] = [MENU[0], MENU[3], MENU[2], MENU[4], item("more", "More", "/more")];

/** The phone's "More" list (owner's decision); Sign out is added by the screen. */
export const MORE_LIST = [
  { label: "Get cover", to: "/get-cover" },
  { label: "VIN reports", to: "/vin-reports" },
  { label: "Rewards", to: "/rewards" },
  { label: "Profile", to: "/profile" },
  { label: "Support", to: "/support" },
] as const;

/** A menu as the server's switched-on modules allow (src/utils/features): no Rewards while it is off (#440). */
export function shownWith<T extends { to: string }>(items: readonly T[], features: { rewards: boolean }): T[] {
  return items.filter((i) => features.rewards || i.to !== "/rewards");
}

const SECTIONS: [string, NavKey][] = [
  ["/get-cover", "getCover"],
  ["/submit", "getCover"],
  ["/scan", "getCover"],
  ["/covers", "getCover"],
  ["/cover", "giveCover"],
  ["/submissions", "submissions"],
  ["/deal-outcomes", "submissions"],
  ["/vehicle", "submissions"],
  ["/history", "history"],
  ["/vin-reports", "vinReports"],
  ["/rewards", "rewards"],
  ["/more", "more"],
  ["/profile", "more"],
];

const under = (path: string, base: string) => path === base || path.startsWith(base + "/");

/** The menu item a path belongs to ("" for pages outside the menu, such as Profile on the desktop). */
export function activeKey(pathname: string): NavKey | "" {
  const path = pathname.replace(/^\/\(app\)/, "") || "/";
  if (path === "/") return "home";
  return SECTIONS.find(([base]) => under(path, base))?.[1] ?? "";
}

/** Full-screen phone pages with their own back button and no tab bar (vehicle detail #1d, car detail, scan). */
export function hidesTabBar(pathname: string): boolean {
  const path = pathname.replace(/^\/\(app\)/, "") || "/";
  return /^\/(vehicle|cover|covers)\/[^/]+/.test(path) || under(path, "/scan");
}

/** The phone tab for a path: sections without a tab of their own sit under More. */
export function activeTab(pathname: string): NavKey | "" {
  const key = activeKey(pathname);
  return key === "getCover" || key === "vinReports" || key === "rewards" ? "more" : key;
}
