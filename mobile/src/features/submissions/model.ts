

// Accent colours for the three-offer panel on submission cards.
// Redesigned Nov 2026 — replaced the loud gold "My Offer" chip with
// a unified emerald/indigo/neutral palette so the three offers read
// as one grouped panel rather than a mismatched stack of pills.
//   • TradeAPP Offer  → neutral text / soft chip (informational)
//   • Highest Cover  → brand primary (blue) — the market's answer
//   • My Offer       → emerald — the dealer's own stake, positive but calm
export const TRADEAPP_OFFER_ACCENT = "#94A3B8";

     // slate — neutral
export const COVER_OFFER_ACCENT   = "#3B82F6";

     // brand blue — external market
export const MY_OFFER_ACCENT      = "#10B981";

     // emerald — dealer's own number

// Fixed emerald for the "Done Deal" outcome. Not tied to `colors.success`
// because the app's monochrome theme swaps success between black/white
// depending on light/dark mode, which read as washed-out on photo
// overlays. `#22C55E` is Tailwind's `green-500` — solid, readable on
// both dark and light backgrounds.
export const DONE_DEAL_GREEN      = "#22C55E";

export type Submission = {
  id: string;
  reference?: string;
  dealer_name?: string;
  submitted_by_name?: string | null;
  submitted_by_job_title?: string | null;
  company_name?: string;
  make_name: string;
  model_name: string;
  derivative_name: string;
  year: number;
  mileage: number;
  condition: number;
  colour: string;
  status: "pending" | "priced" | "declined";
  bucket?: "incoming" | "priced" | "archived";
  price: number | null;
  priced_at?: string | null;
  created_at: string;
  front_photo?: string | null;
  unseen?: boolean;
  // Three-offer summary — enriched by the backend so the list UI can
  // show all pricing signals at a glance without a per-row query.
  dealer_offer_zar?: number | null;   // dealer's own recorded My Offer
  highest_cover_zar?: number | null;  // max pricing-agent cover on this sub
  cover_count?: number;
  // Deal-tracking outcome — set by the dealer AFTER pricing lands:
  //   deal.done === true  → "Done Deal"  (deal_bucket = "deal_done")
  //   deal.done === false → "No Deal"    (deal_bucket = "no_deal")
  //   otherwise / missing → "Pending"    (deal_bucket = "pending")
  deal?: { done?: boolean | null; sold?: boolean | null } | null;
  // Rev C (Feb 2026) — list-level alias fields emitted by the backend
  // so the web dealer-desktop table can render recon totals + the
  // 4-component condition tiles without a per-row fetch.
  recon_total_zar?: number | null;
  condition_mechanical?: number | null;
  condition_cosmetic?: number | null;
  condition_interior?: number | null;
  condition_general?: number | null;
  // Authoritative M&M catalogue code (populated at submit time from
  // the Kredo flatfile) and the TU-sourced fallback. Either feeds the
  // muted "· MM {code}" suffix on the derivative subtitle. Legacy
  // submissions without either simply show the derivative on its own.
  mm_code?: string | null;
  tu_values_mm_code?: string | null;
};

// Resolve the M&M catalogue code for a list row with priority:
// stored submission mm_code (non-"FREETEXT") → tu_values_mm_code.
// Returns null when nothing is resolvable so the subtitle suffix is
// simply omitted.
export function resolveSubMmCode(s: {
  mm_code?: string | null;
  tu_values_mm_code?: string | null;
}): string | null {
  const stored = s.mm_code;
  if (stored && String(stored).toUpperCase() !== "FREETEXT") {
    const t = String(stored).trim();
    if (t) return t;
  }
  const tu = s.tu_values_mm_code;
  if (tu) {
    const t = String(tu).trim();
    if (t) return t;
  }
  return null;
}

export type DealBucket = "pending" | "deal_done" | "no_deal";

// Map a submission's `deal.done` value into one of the three outcome
// buckets. Aug 2026: dealers can mark deal-done / no-deal on any
// submission (including pending / not-yet-priced ones), so the
// bucketing now looks at `deal.done` FIRST regardless of the pricing
// status and only falls back to "pending" when the dealer hasn't
// answered yet.
export function computeDealBucket(s: Submission): DealBucket {
  const done = s.deal?.done;
  if (done === true) return "deal_done";
  if (done === false) return "no_deal";
  return "pending";
}

// Crash-hardening helpers — shared between native and web branches so
// a missing `mileage` / `dealer_offer_zar` field on the submission
// payload no longer tears down the whole list. Output format matches
// what the row card used to render pre-hardening (`"62,450"` style),
// so the native render tree is visually byte-identical.
export function fmtKm(x: number | null | undefined): string {
  if (x == null || typeof x !== "number" || !Number.isFinite(x)) return "—";
  try {
    return `${x.toLocaleString()} km`;
  } catch {
    return `${x} km`;
  }
}

export function fmtMoneyZar(x: number | null | undefined): string {
  if (x == null || typeof x !== "number" || !Number.isFinite(x)) return "—";
  try {
    return `R ${x.toLocaleString()}`;
  } catch {
    return `R ${x}`;
  }
}

export type BucketCounts = { partial?: boolean; incoming: number; priced: number; archived: number };

export type Draft = {
  id: string;
  label: string;
  updated_at: string;
  data?: any;
};
