/** Rewards (13, prototype #2d) on today's rules: one voucher, points from the ledger (owner's decision). */
import { isUnconfirmed, newAttemptKey } from "@/src/utils/moneyAttempt";

export type Ledger = { id: string; type: string; delta: number; note?: string; at: string; referral_of_reference?: string | null };
export type Redemption = { id: string; status: string; voucher_code?: string | null; requested_at: string; points_cost: number;
  voucher_provider?: string; voucher_value_zar?: number; requested_email?: string; idempotency_key?: string };
export type Rewards = {
  balance: number; points_per_voucher: number; voucher_value_zar: number; voucher_provider: string;
  totals: { earned: number; spent: number; refunded: number };
  ledger: Ledger[]; redemptions: Redemption[]; referral_code?: string | null; referral_url?: string | null; referred_dealers?: unknown[];
};

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
export const group = (n: number) => Math.round(Math.abs(n)).toString().replace(/\B(?=(\d{3})+(?!\d))/g, " ");
export const signedPts = (n: number) => `${n > 0 ? "+" : n < 0 ? "−" : ""}${group(n)}`;

/** "28 Nov 2026". */
export function dayMonthYear(iso?: string | null) {
  const d = iso ? new Date(iso) : null;
  return d && !Number.isNaN(d.getTime()) ? `${d.getDate()} ${MONTHS[d.getMonth()]} ${d.getFullYear()}` : "";
}

export const voucherName = (provider: string, value: number) => `${provider} R${group(value)}`;

export const activityLine = (e: Ledger) =>
  e.type === "referral_earn" ? `Referral · ${e.referral_of_reference || "a dealer you referred"}` : e.note || e.type;

export const redemptionLine = (r: Redemption, fallback: Rewards) =>
  `${voucherName(r.voucher_provider || fallback.voucher_provider, r.voucher_value_zar ?? fallback.voucher_value_zar)} · ${
    r.voucher_code || (r.status === "pending" ? "Pending" : r.status === "rejected" ? "Refunded" : r.status)}`;

/** What Share sends: the link on the configured public address from the server, else the code alone, never a guessed host. */
export const referralMessage = (code: string, url?: string | null) => url
  ? `Join me on TradeApp, the dealer-to-dealer trade platform: ${url}`
  : `Join me on TradeApp, the dealer-to-dealer trade platform. Use my referral code ${code} when you register.`;

/** The redeem button: pick the voucher first, then redeem it if the balance covers it. A request stays pending until an
 * admin issues the voucher, so delivery is confirmed only once it is fulfilled (#243). */
export function redeemLabel(chosen: boolean, status: string | null | undefined, points: number) {
  if (status === "fulfilled") return "Sent to your email";
  if (status === "pending") return "Request received";
  return chosen ? `Redeem · ${group(points)} pts` : "Choose a voucher";
}

/**
 * Redeem, one request at a time (#243). A second tap while one is in flight is ignored synchronously (returns null).
 * Each attempt has one Idempotency-Key, kept until the server answers definitely, so a retry can't make a second
 * request. With no definite answer (timeout, network, 5xx) it looks for the attempt's request before allowing a retry.
 */
export function makeRedeemer(post: (key: string) => Promise<Redemption>, lookup: (key: string) => Promise<Redemption | null>,
  newKey: () => string = newAttemptKey) {
  let flying = false;
  let key: string | null = null;
  const attempt = async (k: string) => {
    try {
      const made = await post(k);
      key = null;
      return made;
    } catch (e) {
      if (!isUnconfirmed(e)) { key = null; throw e; }
      const found = await lookup(k).catch(() => null);
      if (found) { key = null; return found; }
      throw e; // the retry sends the same key
    } finally {
      flying = false;
    }
  };
  return (): Promise<Redemption> | null => {
    if (flying) return null;
    flying = true;
    key ??= newKey();
    return attempt(key);
  };
}
