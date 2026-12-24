import { type OwnershipSchedule } from "@/src/utils/ownershipSchedule";
import type { TuPrevious } from "@/src/features/vehicle/tuAnswer";



export // -------- TU Values (Phase B) --------
  // Dealer web-desktop replaces the Kredo /api/kredo/value snapshot with
  // TransUnion trade+retail (plus M&M code) sourced via /api/kredo/tu-values.
  // Cache lives on the submission as `tu_values_*`; we read from there
  // on mount and only fire the POST if the cache is empty. The 502
  // handler covers Cloudflare's ~5s ingress timeout: the backend
  // usually completes the ~6s Kredo call anyway, so a short GET-poll
  // after 8s surfaces the cached values without the user retrying.
  //
  // Native + narrow web + admin desktop keep using `marketValues` /
  // `refreshMarketValues` above — this block only drives the web-desktop
  // Market Values card at _winWidth >= 1024.
  type TuValuesState =
    | { kind: "idle" }
    | { kind: "loading" }
    | { kind: "ok"; trade: number | null; retail: number | null; mmCode: string | null; fetchedAt: string | null }
    | { kind: "error"; message: string }
    | { kind: "vin_required" }
    // previous / note: the latest answer had no price and an older one is kept (src/features/vehicle/tuAnswer.ts, #571)
    | { kind: "not_in_catalogue"; resultCode: string | null; fetchedAt: string | null; previous?: TuPrevious | null; note?: string }
    | { kind: "catalogued_no_values"; mmCode: string; listPrice: number | null; fetchedAt: string | null; previous?: TuPrevious | null; note?: string };

export // Kredo VIN accident history (admin-only)
  type KredoClaim = {
    id: string;
    accident_date: string | null;
    creation_date: string | null;
    country: string | null;
    manufacturer: string | null;
    model: string | null;
    mileage_at_claim: string | null;
    first_registration: string | null;
    damage_locations: string[];
    glass_damage: boolean;
  };

export type KredoHistory = {
    result: { claim_count: number; claims: KredoClaim[] };
    cached_at: string | null;
    source: "kredo" | "cache";
  };

export type CoverPriceRevision = { at: string; from_zar: number; to_zar: number };

export type CoverActivitySummary = {
  latest_placed_at: string | null;
  latest_revision_at: string | null;
  placement_incomplete: boolean;
  revision_incomplete: boolean;
  truncated: boolean;
};

export // Cover Offers received on this submission (from Pricing Agents).
  // Visible only to the owning dealer + admins — the backend enforces
  // this and simply returns [] for non-authorised users.
  type CoverOffer = {
    id: string;
    price_zar: number;
    note?: string | null;
    status?: string;
    created_at: string;
    updated_at?: string;
    price_revision?: CoverPriceRevision | null;
    price_history_incomplete?: boolean;
    agent_name?: string | null;
    agent_phone?: string | null;
    agent_dealership_name?: string | null;
    agent_profile_pic?: string | null;
    binding_caveat?: string | null;
  };

export // Tri-state outcome CHOICES held locally until the user hits Save.
  // "pending" is the default; "yes"/"no" are set when the user taps a
  // pill. Persisted state (`sub.deal.done`) only changes on save.
  type OutcomeChoice = "pending" | "yes" | "no";

export // Kredo CarTrust PDF (async report, order + webhook; PDF kept with the report)
  type CartrustReport = OwnershipSchedule & {
    status: "ordering" | "pending" | "completed" | "failed";
    ordered_at?: string | null;
    completed_at?: string | null;
    failed_at?: string | null;
    ordered_by_email?: string | null;
    pdf_url?: string | null;
    cost_zar?: number | null;
    error?: string | null;
    // Derived server-side (`_derive_ownership_status`). Values:
    //   "populated" — at least one ownership field has a real value.
    //   "pending"   — every ownership field is "No Record Found" (Kredo's
    //                 downstream feed hasn't backfilled yet).
    //   "unknown"   — couldn't locate an ownership block (schema drift).
    //   "no_record" — a finished report whose JSON and PDF hold no owners (#467).
    //   "not_included" — a finished report without an ownership section: its owners weren't included (#527).
    ownership_status?: "populated" | "no_record" | "not_included" | "pending" | "unknown" | null;
    ownership_summary?: {
      count?: number;
      last_change?: string;
      complete?: boolean;
      timeline?: { name?: string; kind?: "current" | "previous"; role?: "owner" | "title_holder"; date_iso?: string }[];
    } | null;
    last_callback_at?: string | null;
  };

// Live comma-thousands formatter for numeric money inputs. Given any
// user-typed string, strip out everything except digits + optional
// decimal, then re-insert commas every three digits from the right so
// the value on screen reads "1,234,500" as they type. Empty input
// returns "" so the placeholder can show through.
export function formatMoneyString(raw: string): string {
  const cleaned = (raw || "").replace(/[^0-9.]/g, "");
  if (!cleaned) return "";
  // Preserve a trailing "." while the user is mid-typing decimals.
  const [intPart, ...rest] = cleaned.split(".");
  const withCommas = intPart.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  return rest.length ? `${withCommas}.${rest.join("")}` : withCommas;
}
