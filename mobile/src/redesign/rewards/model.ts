/** Rewards (13, prototype #2d) on today's rules: one voucher, points from the ledger (owner's decision). */
import { parseTime, sastParts } from "@/src/utils/sast";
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
  const d = parseTime(iso); // a stored time: UTC when it has no zone (#671)
  if (!d || Number.isNaN(d.getTime())) return "";
  const p = sastParts(d); // SAST (#671)
  return `${p.day} ${MONTHS[p.month]} ${p.year}`;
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

/** Where an attempt without a definite answer is kept on the device: one per user, whichever dealership is acting,
 * because the points and the server's idempotency keys are the user's (re-review of #230). */
export const attemptStore = (userId: string) => `rewards-redeem-attempt:${userId}`;

const tails = new Map<string, Promise<unknown>>();
const flying = new Set<string>();
/** One redeem or resume at a time per stored attempt, across remounts: each waits for the one before it. */
function serial<T>(store: string, op: () => Promise<T>): Promise<T> {
  const next = (tails.get(store) ?? Promise.resolve()).then(op);
  tails.set(store, next.catch(() => undefined));  // silent-ok: the caller gets this promise and its error; this copy only keeps the queue going
  return next;
}

/** Clears the stored attempt only if it is still this one, never a newer attempt stored since. */
async function clearIf(store: string, key: string) {
  if ((await loadUnconfirmed<RedeemBody>(store))?.key === key) await clearUnconfirmed(store);
}

/**
 * Redeem, one request at a time (#243). A second tap while one is in flight is ignored synchronously (returns null).
 * Each attempt has one Idempotency-Key and one body, stored on the device before it is sent and cleared on a definite
 * answer, so a retry after a remount, a change of session or an app restart sends the same key with the same body
 * (never the email as edited since). With no definite answer (timeout, network, 408, 5xx) it looks for the attempt's
 * request before allowing a retry.
 */
export function makeRedeemer(post: (key: string, body: RedeemBody) => Promise<Redemption>,
  lookup: (key: string) => Promise<Redemption | null>, store: string, newKey: () => string = newAttemptKey) {
  const run = async (body: RedeemBody) => {
    let a = await loadUnconfirmed<RedeemBody>(store);
    if (!a) {
      a = { key: newKey(), body };
      // Unsaved, a lost answer could not be retried with this key: nothing is sent.
      if (!(await keepUnconfirmed(store, a))) throw new Error("Couldn't keep the request on this device, so it wasn't sent. Try again.");
    }
    const { key } = a;
    try {
      const made = await post(key, a.body);
      await clearIf(store, key);
      return made;
    } catch (e) {
      if (!isUnconfirmed(e)) { await clearIf(store, key); throw e; }
      const found = await lookup(key).catch(() => null);  // silent-ok: apiFetch reports a failed request; with no answer the attempt stays unconfirmed and is sent again with the same key
      if (found) { await clearIf(store, key); return found; }
      throw e; // kept: the retry sends the same key and body
    }
  };
  return {
    /** Null while this user's redeem is already on its way (in this mount or one before it). */
    redeem: (body: RedeemBody): Promise<Redemption> | null => {
      if (flying.has(store)) return null;
      flying.add(store);
      return serial(store, () => run(body)).finally(() => flying.delete(store));
    },
    /** The attempt still without an answer, if any. */
    pending: () => loadUnconfirmed<RedeemBody>(store),
    /** On opening: an attempt left without an answer (even before a restart) is looked up; found, it is done. Waits
     * for a redeem still on its way, so the two never read and clear the stored attempt at once. */
    resume: () => serial(store, async (): Promise<{ made: Redemption | null; pending: MoneyAttempt<RedeemBody> | null }> => {
      const a = await loadUnconfirmed<RedeemBody>(store);
      if (!a) return { made: null, pending: null };
      const found = await lookup(a.key).catch(() => null);  // silent-ok: apiFetch reports a failed request; with no answer the attempt stays unconfirmed and is offered again
      if (!found) return { made: null, pending: a };
      await clearIf(store, a.key);
      return { made: found, pending: null };
    }),
  };
}
