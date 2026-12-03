/**
 * The redesigned web top nav (docs/design/README.md, "Web chrome"): its items in order, and which one a path makes
 * active. Give cover shows only for cover dealers, as on Home. Pure, so it is tested without rendering.
 */
export type NavItem = { key: string; label: string; to: string };

const ITEMS: (NavItem & { coverOnly?: boolean })[] = [
  { key: "home", label: "Home", to: "/(app)" },
  { key: "get", label: "Get cover", to: "/(app)/submit?intent=cover" },
  { key: "give", label: "Give cover", to: "/(app)/cover", coverOnly: true },
  { key: "submissions", label: "Submissions", to: "/(app)/submissions" },
  { key: "history", label: "History", to: "/(app)/history" },
  { key: "vin", label: "VIN reports", to: "/(app)/vin-reports" },
  { key: "rewards", label: "Rewards", to: "/(app)/rewards" },
  { key: "billing", label: "Billing", to: "/(app)/billing" },
];

export function navItems(canCover: boolean): NavItem[] {
  return ITEMS.filter((i) => canCover || !i.coverOnly).map(({ key, label, to }) => ({ key, label, to }));
}

const PREFIXES: [string, string][] = [
  ["/submit", "get"], ["/scan", "get"], ["/get-cover", "get"],
  ["/cover", "give"],
  ["/submissions", "submissions"], ["/deal-outcomes", "submissions"], ["/vehicle", "submissions"],
  ["/history", "history"], ["/vin-reports", "vin"], ["/rewards", "rewards"], ["/billing", "billing"],
];

/** The active item's key for a pathname (with or without the `(app)` group); "" for pages outside the nav. */
export function activeNav(pathname: string): string {
  const p = (pathname || "/").replace(/^\/\(app\)/, "") || "/";
  if (p === "/") return "home";
  return PREFIXES.find(([prefix]) => p === prefix || p.startsWith(`${prefix}/`) || p.startsWith(`${prefix}?`))?.[1] ?? "";
}

/** Up to two initials for the avatar. */
export function initials(name: string | undefined | null): string {
  return (name || "").trim().split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]!.toUpperCase()).join("") || "?";
}
