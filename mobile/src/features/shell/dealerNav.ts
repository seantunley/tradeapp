/** The dealer's destinations in the refresh, shared by the desktop header and the Home links (one list, one source). */
export type DealerDest = {
  key: string;
  label: string;
  to: string;
  /** Pathname prefixes (without the "(app)" group) that make this destination the current one. */
  match: string[];
  /** Get cover and Give cover go through the suspended-account guard (useGuardedNavigate) under this name. */
  guarded?: "Get Cover" | "Give Cover";
  /** Give cover: only dealers who are cover agents. */
  coverAgentsOnly?: boolean;
};

export const DEALER_NAV: DealerDest[] = [
  { key: "home", label: "Home", to: "/(app)", match: [] },
  { key: "get", label: "Get cover", to: "/(app)/submit?intent=cover", match: ["/submit", "/scan"], guarded: "Get Cover" },
  { key: "give", label: "Give cover", to: "/(app)/cover", match: ["/cover"], guarded: "Give Cover", coverAgentsOnly: true },
  { key: "submissions", label: "Submissions", to: "/(app)/submissions", match: ["/submissions"] },
  { key: "history", label: "History", to: "/(app)/history", match: ["/history"] },
  { key: "vin", label: "VIN reports", to: "/(app)/vin-reports", match: ["/vin-reports"] },
  { key: "rewards", label: "Rewards", to: "/(app)/rewards", match: ["/rewards"] },
  { key: "billing", label: "Billing", to: "/(app)/billing", match: ["/billing"] },
];

export function isCoverAgent(user: { is_cover_agent?: boolean; is_pricing_agent?: boolean } | null | undefined): boolean {
  return !!(user?.is_cover_agent ?? user?.is_pricing_agent);
}

export function currentKey(pathname: string): string {
  const path = pathname.replace(/^\/\(app\)/, "") || "/";
  if (path === "/") return "home";
  return DEALER_NAV.find((d) => d.match.some((m) => path.startsWith(m)))?.key ?? "";
}

export function initials(user: { name?: string; email?: string; dealer_info?: { first_name?: string; last_name?: string } } | null | undefined): string {
  const first = user?.dealer_info?.first_name || user?.name?.split(" ")[0] || user?.email || "";
  const last = user?.dealer_info?.last_name || user?.name?.split(" ").slice(1).join(" ") || "";
  return ((first[0] || "") + (last[0] || "")).toUpperCase() || "?";
}
