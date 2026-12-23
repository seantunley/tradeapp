/** Dealer navigation (README §3): the desktop menu, the phone tab bar and the fallback More links. */
import { Platform } from "react-native";
import type { IconName } from "./NavIcon";
import type { Href, ImperativeRouter } from "expo-router";
import { offline } from "@/src/utils/connection";

/** Finish a native capture tab without leaving it in Back history. Expo's tab replace
 * removes an entry by tab index, which can drop the caller instead of Scan or Submit. */
export function advanceCapture(router: ImperativeRouter, to: Href) {
  if (router.canGoBack()) router.back();
  else router.push("/get-cover");
  router.push(to);
}

let cars = 0;
/** Submit with a clean form for another car (#1499). Each visit has an address of its own, so the car left unfinished
 * keeps its form's contents as its own draft. "scan": a disc just read is waiting to be filled in; "new": nothing is. */
export const newCar = (how: "scan" | "new" = "new") => `/submit?${how}=${Date.now().toString(36)}${(cars += 1)}` as const;

export type NavKey = "home" | "getCover" | "giveCover" | "submissions" | "history" | "vinReports" | "rewards" | "more" | "tradingDesk";
export type NavItem = { key: NavKey; label: string; icon: IconName; to: string };

const item = (key: NavKey, label: string, to: string): NavItem => ({ key, label, icon: key, to });
const home = item("home", "Home", "/");
const giveCover = item("giveCover", "Give cover", "/cover");
const submissions = item("submissions", "My Valuations", "/submissions");
const history = item("history", "Valuation History", "/history");

export const MENU: NavItem[] = [
  home,
  item("tradingDesk", "Trading desk", "/trading-desk"),
  item("getCover", "Get cover", "/get-cover"),
  giveCover,
  submissions,
  history,
  item("vinReports", "Reports", "/vin-reports"),
  item("rewards", "Rewards", "/rewards"),
];

/** One set of dealer tabs for native, installed web and browser phones. */
export const TABS: NavItem[] = [
  home, item("getCover", "Get cover", "/get-cover"), giveCover,
  { ...submissions, label: "Valuations" }, item("more", "More", "/more"),
];

/** The web fallback menu. Dealer phones use MoreApp. */
export const MORE_LIST: { label: string; to: string; icon: IconName }[] = [
  { label: "Get cover", to: "/get-cover", icon: "getCover" },
  { label: "Trading desk", to: "/trading-desk", icon: "tradingDesk" },
  { label: "Reports", to: "/vin-reports", icon: "info" },
  { label: "Rewards", to: "/rewards", icon: "rewards" },
  { label: "Profile", to: "/profile", icon: "user" },
  { label: "Recon suppliers", to: "/suppliers", icon: "phone" },
  { label: "Support & FAQs", to: "/support", icon: "help" },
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
  ["/regional", "more"],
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
  return /^\/(vehicle|covers|cover)\/[^/]+/.test(path) || under(path, "/scan") || under(path, "/submit");
}

/** The phone tab for a path: sections without a tab of their own sit under More. */
export function activeTab(pathname: string): NavKey | "" {
  const key = activeKey(pathname);
  return TABS.some(tab => tab.key === key) ? key : "more";
}

/** Start just the route module on intent. Do not mount a screen or read dealer data. */
export async function warmDealerRoute(path: string): Promise<void> {
  if (Platform.OS !== "web" || typeof window === "undefined") return;
  const connection = (window.navigator as Navigator & { connection?: { saveData?: boolean; effectiveType?: string } })?.connection;
  if (connection?.saveData || connection?.effectiveType?.endsWith("2g")) return;
  const route = path === "/" ? import("../../app/(app)/index")
    : path === "/cover" ? import("../../app/(app)/cover")
    : path === "/get-cover" ? import("../../app/(app)/get-cover")
    : path === "/submissions" ? import("../../app/(app)/submissions")
    : path === "/vehicle/[id]" ? import("../../app/(app)/vehicle/[id]")
    : path === "/history" ? import("../../app/(app)/history")
    : path === "/more" ? import("../../app/(app)/more")
    : path === "/saved-drafts" ? import("../../app/(app)/saved-drafts")
    : path === "/scan" ? import("../../app/(app)/scan")
    : null;
  await route?.catch(() => undefined); // silent-ok: navigation handles failures when the user opens the route
}

const BESIDE_SUBMIT = ["/", "/get-cover", "/submissions", "/vehicle/[id]", "/cover", "/history", "/more", "/saved-drafts", "/scan"];
/** With the Submit form open the main screens are fetched one after another, so they still open when the signal goes
 * (#1499). Code only; the browser keeps each file until the next web version. */
export async function warmBesideSubmit(): Promise<void> {
  for (const path of BESIDE_SUBMIT) {
    if (offline()) return;
    await warmDealerRoute(path);
  }
}
