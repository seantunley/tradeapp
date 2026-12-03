/** Rewards (13, prototype #2d) on today's rules: one voucher, points from the ledger (owner's decision). */

export type Ledger = { id: string; type: string; delta: number; note?: string; at: string; referral_of_reference?: string | null };
export type Redemption = { id: string; status: string; voucher_code?: string | null; requested_at: string; points_cost: number;
  voucher_provider?: string; voucher_value_zar?: number };
export type Rewards = {
  balance: number; points_per_voucher: number; voucher_value_zar: number; voucher_provider: string;
  totals: { earned: number; spent: number; refunded: number };
  ledger: Ledger[]; redemptions: Redemption[]; referral_code?: string | null; referred_dealers?: unknown[];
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

/** The redeem button: pick the voucher first, then redeem it if the balance covers it. */
export function redeemLabel(chosen: boolean, sent: boolean, points: number) {
  return sent ? "Sent to your email" : chosen ? `Redeem · ${group(points)} pts` : "Choose a voucher";
}
