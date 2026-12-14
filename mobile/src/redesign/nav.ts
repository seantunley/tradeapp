/** Dealer navigation (README §3): the desktop menu, the phone tab bar and the phone "More" list. */
import type { IconName } from "./NavIcon";

export type NavKey = "home" | "getCover" | "giveCover" | "submissions" | "history" | "vinReports" | "rewards" | "more" | "tradingDesk";
export type NavItem = { key: NavKey; label: string; icon: IconName; to: string };

const item = (key: NavKey, label: string, to: string): NavItem => ({ key, label, icon: key, to });
const home = item("home", "Home", "/");
const giveCover = item("giveCover", "Give cover", "/cover");
const submissions = item("submissions", "My Valuations", "/submissions");
const history = item("history", "History", "/history");

export const MENU: NavItem[] = [
  home,
  item("tradingDesk", "Trading desk", "/trading-desk"),
  item("getCover", "Get cover", "/get-cover"),
  giveCover,
  submissions,
  history,
  item("vinReports", "VIN reports", "/vin-reports"),
  item("rewards", "Rewards", "/rewards"),
];

export const TABS: NavItem[] = [home, submissions, giveCover, history, item("more", "More", "/more")];

/** The phone's "More" list, in the prototype's order and icons (app.js vMore, #485); Sign out is added by the screen. */
export const MORE_LIST: { label: string; to: string; icon: IconName }[] = [
  { label: "Get cover", to: "/get-cover", icon: "getCover" },
  { label: "Trading desk", to: "/trading-desk", icon: "tradingDesk" },
  { label: "VIN reports", to: "/vin-reports", icon: "info" },
  { label: "Rewards", to: "/rewards", icon: "rewards" },
  { label: "Profile", to: "/profile", icon: "user" },
  { label: "Recon suppliers", to: "/suppliers", icon: "phone" },
  { label: "Support & FAQs", to: "/support", icon: "help" },
  { label: "Privacy policy", to: "/privacy", icon: "submissions" },
  { label: "Why TradeAPP", to: "/why", icon: "check" },
];

export function dealerTools(items: typeof MORE_LIST, user?: { role: string; is_manager?: boolean; is_pricing_agent?: boolean } | null) {
  if (user?.role !== "dealer" || !(user.is_manager ?? user.is_pricing_agent)) return items;
  const result = [...items];
  result.splice(items.findIndex(i => i.to === "/suppliers") + 1, 0,
    { label: "External dealers", to: "/external-dealers", icon: "user" });
  return result;
}

/** A menu as the server's switched-on modules allow (src/utils/features): no Rewards while it is off (#440). */
export function shownWith<T extends { to: string }>(items: readonly T[], features: { rewards: boolean; tradingDesk?: boolean }): T[] {
  return items.filter(({ to }) => (features.rewards || to !== "/rewards") && (features.tradingDesk || to !== "/trading-desk"));
}

const SECTIONS: [string, NavKey][] = [
  ["/get-cover", "getCover"],
  ["/saved-drafts", "getCover"],
  ["/submit", "getCover"],
  ["/scan", "getCover"],
  ["/covers", "getCover"],
  ["/cover", "giveCover"],
  ["/submissions", "submissions"],
  ["/deal-outcomes", "history"],
  ["/vehicle", "submissions"],
  ["/history", "history"],
  ["/vin-reports", "vinReports"],
  ["/rewards", "rewards"],
  ["/trading-desk", "tradingDesk"],
  ["/more", "more"],
  ["/profile", "more"],
  ["/suppliers", "more"],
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
  // A covering dealer's car page (/cover/{id}) keeps the tab bar, as the prototype's cover/<id> does (#621).
  return /^\/(vehicle|covers)\/[^/]+/.test(path) || under(path, "/scan");
}

/** The phone tab for a path: sections without a tab of their own sit under More. */
export function activeTab(pathname: string): NavKey | "" {
  const key = activeKey(pathname);
  return key === "getCover" || key === "vinReports" || key === "rewards" || key === "tradingDesk" ? "more" : key;
}
