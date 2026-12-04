/** Rewards (13, prototype #2d) on today's rules: one voucher, points from the ledger (owner's decision). */
import { clearUnconfirmed, isUnconfirmed, keepUnconfirmed, loadUnconfirmed, type MoneyAttempt, newAttemptKey } from "@/src/utils/moneyAttempt";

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
 * admin issues the voucher. Issued is not delivered: the code is emailed on issue (#230), but nothing confirms it arrived, so
 * no arrival is claimed (#243). */
export function redeemLabel(chosen: boolean, status: string | null | undefined, points: number, retry = false) {
  if (status === "fulfilled") return "Voucher issued";
  if (status === "pending") return "Request received";
  if (retry) return "Try again";
  return chosen ? `Redeem · ${group(points)} pts` : "Choose a voucher";
}

export type RedeemBody = { desired_email: string };

/** Where an attempt without a definite answer is kept on the device: one per user and acting dealership. */
export const attemptStore = (scope: string) => `rewards-redeem-attempt:${scope}`;

/**
 * Redeem, one request at a time (#243). A second tap while one is in flight is ignored synchronously (returns null).
 * Each attempt has one Idempotency-Key and one body, stored on the device before it is sent and cleared on a definite
 * answer, so a retry after a remount, a change of session or an app restart sends the same key with the same body
 * (never the email as edited since). With no definite answer (timeout, network, 408, 5xx) it looks for the attempt's
 * request before allowing a retry.
 */
export function makeRedeemer(post: (key: string, body: RedeemBody) => Promise<Redemption>,
  lookup: (key: string) => Promise<Redemption | null>, store: string, newKey: () => string = newAttemptKey) {
  let flying = false;
  const run = async (body: RedeemBody) => {
    try {
      let a = await loadUnconfirmed<RedeemBody>(store);
      if (!a) {
        a = { key: newKey(), body };
        await keepUnconfirmed(store, a);
      }
      try {
        const made = await post(a.key, a.body);
        await clearUnconfirmed(store);
        return made;
      } catch (e) {
        if (!isUnconfirmed(e)) { await clearUnconfirmed(store); throw e; }
        const found = await lookup(a.key).catch(() => null);
        if (found) { await clearUnconfirmed(store); return found; }
        throw e; // kept: the retry sends the same key and body
      }
    } finally {
      flying = false;
    }
  };
  return {
    redeem: (body: RedeemBody): Promise<Redemption> | null => {
      if (flying) return null;
      flying = true;
      return run(body);
    },
    /** The attempt still without an answer, if any. */
    pending: () => loadUnconfirmed<RedeemBody>(store),
    /** On opening: an attempt left without an answer (even before a restart) is looked up; found, it is done. */
    resume: async (): Promise<{ made: Redemption | null; pending: MoneyAttempt<RedeemBody> | null }> => {
      const a = await loadUnconfirmed<RedeemBody>(store);
      if (!a) return { made: null, pending: null };
      const found = await lookup(a.key).catch(() => null);
      if (!found) return { made: null, pending: a };
      await clearUnconfirmed(store);
      return { made: found, pending: null };
    },
  };
}
