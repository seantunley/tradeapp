/** Dealer navigation (README §3): the desktop menu, the phone tab bar and the fallback More links. */
import { canWarm, loadPage } from "@/src/navigation/pageCode";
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

export type NavKey = "home" | "getCover" | "giveCover" | "submissions" | "history" | "vinReports" | "rewards" | "more" | "tradingDesk" | "myCovers" | "suppliers" | "externalDealers";
export type NavItem = { key: NavKey; label: string; icon: IconName; to: string };

const item = (key: NavKey, label: string, to: string, icon = key as IconName): NavItem => ({ key, label, icon, to });
const home = item("home", "Home", "/");
const giveCover = item("giveCover", "Give cover", "/cover");
const submissions = item("submissions", "My Valuations", "/submissions");
const history = item("history", "Valuation History", "/history");
/** The covers this dealer gave: a page of its own on the desktop, for dealers who may give cover. */
const myCovers = item("myCovers", "My Covers", "/my-covers", "giveCover");

export const MENU: NavItem[] = [
  home,
  item("tradingDesk", "Trading desk", "/trading-desk"),
  item("getCover", "Get cover", "/get-cover"),
  giveCover,
  submissions,
  myCovers,
  history,
  item("vinReports", "Reports", "/vin-reports"),
  item("suppliers", "Recon suppliers", "/suppliers", "phone"),
  item("externalDealers", "External dealers", "/external-dealers", "user"),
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
  { label: "Reports", to: "/vin-reports", icon: "vinReports" },
  { label: "Rewards", to: "/rewards", icon: "rewards" },
  { label: "Profile", to: "/profile", icon: "user" },
  { label: "Recon suppliers", to: "/suppliers", icon: "phone" },
  { label: "Support & FAQs", to: "/support", icon: "help" },
];

type Manager = { role: string; is_manager?: boolean; is_pricing_agent?: boolean } | null;
/** Only managers keep external dealers (the server refuses anyone else). */
export const managesDealers = (user?: Manager) => user?.role === "dealer" && !!(user.is_manager ?? user.is_pricing_agent);

export function dealerTools(items: typeof MORE_LIST, user?: Manager) {
  if (!managesDealers(user)) return items;
  const result = [...items];
  result.splice(items.findIndex(i => i.to === "/suppliers") + 1, 0,
    { label: "External dealers", to: "/external-dealers", icon: "user" });
  return result;
}

/** A menu as the server's switched-on modules (src/utils/features) and the user's own rights allow: no Rewards while it
 * is off (#440), My Covers for dealers who may give cover, External dealers for managers. */
export function shownWith<T extends { to: string; key?: NavKey }>(items: readonly T[],
  features: { rewards: boolean; tradingDesk?: boolean; covers?: boolean; manager?: boolean }): T[] {
  return items.filter(({ to, key }) => (features.rewards || to !== "/rewards") && (features.tradingDesk || to !== "/trading-desk")
    && (features.covers || key !== "myCovers") && (features.manager || key !== "externalDealers"));
}

const SECTIONS: [string, NavKey][] = [
  ["/get-cover", "getCover"],
  ["/saved-drafts", "getCover"],
  ["/submit", "getCover"],
  ["/scan", "getCover"],
  ["/covers", "submissions"],
  ["/cover", "giveCover"],
  ["/submissions", "submissions"],
  ["/deal-outcomes", "history"],
  ["/vehicle", "submissions"],
  ["/my-covers", "myCovers"],
  ["/history", "history"],
  ["/vin-reports", "vinReports"],
  ["/rewards", "rewards"],
  ["/trading-desk", "tradingDesk"],
  ["/more", "more"],
  ["/profile", "more"],
  ["/suppliers", "suppliers"],
  ["/external-dealers", "externalDealers"],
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
export function warmDealerRoute(path: string) {
  if (canWarm()) void loadPage(path);
}

const BESIDE_SUBMIT = ["/", "/get-cover", "/submissions", "/vehicle/[id]", "/cover", "/history", "/more", "/saved-drafts", "/scan"];
/** With the Submit form open the main screens are fetched one after another, so they still open when the signal goes
 * (#1499). A page that is here already answers at once; the idle fetch after launch stops for good at its first failure. */
export async function warmBesideSubmit(): Promise<void> {
  for (const path of BESIDE_SUBMIT) {
    if (!canWarm() || offline()) return;
    await loadPage(path);
  }
}
