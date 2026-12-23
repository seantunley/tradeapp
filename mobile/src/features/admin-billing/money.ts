/** Billing amounts are whole cents, excluding VAT, as the billing API sends them (#862). */
import { parseRand } from "@/src/utils/format";
import { sastDate, sastDay, sastLocaleString } from "@/src/utils/sast";

export const MAX_CENTS = 100_000_000; // R1,000,000: the server's limit on a price or payment

export const MAX_CREDITS = 100_000; // the server's limit on a credit price, a bundle or an adjustment (#1479)

/** Typed whole credits ("12", "-3" when `signed`) as a number; null when it isn't one or is past MAX_CREDITS. */
export function creditsOf(text: string, signed = false): number | null {
  const t = text.trim();
  if (!(signed ? /^-?\d+$/ : /^\d+$/).test(t)) return null;
  const n = Number(t);
  return Math.abs(n) <= MAX_CREDITS ? n : null;
}

/** "R 1 234.56" from cents; "—" when there is no amount. Built by hand so every device prints the same. */
export function formatCents(cents: number | null | undefined): string {
  if (cents == null || !Number.isFinite(cents)) return "—";
  const [whole, part] = (Math.abs(Math.round(cents)) / 100).toFixed(2).split(".");
  return `${cents < 0 ? "−" : ""}R ${whole.replace(/\B(?=(\d{3})+(?!\d))/g, " ")}.${part}`;
}

/** Typed rands ("1 234.56", "1234,56", "R150") as whole cents; null when it isn't an amount. */
export function randsToCents(text: string): number | null {
  const r = parseRand(text);
  return r == null ? null : Math.round(r * 100);
}

/** Cents as an editable rand amount: "1234.56". */
export const centsToInput = (cents: number) => (cents / 100).toFixed(2);

/** Today's SAST date, "2026-12-11". */
export const todaySast = () => sastDate(new Date());

/** A stored date or time as its SAST day, "2026-12-11"; "—" when there is none. */
export const day = (v?: string | null) => (v ? sastDay(v) || "—" : "—");

/** A stored time in SAST, "11 Dec 2026, 14:05"; "—" when there is none. */
export const when = (v?: string | null) =>
  (v && sastLocaleString(v, "en-ZA", { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" })) || "—";

/** The problem with a manual payment, or null when the server should take it. `dueCents`: what is still owed. */
export function paymentProblem(amount: string, paidOn: string, reference: string, dueCents: number): string | null {
  const cents = randsToCents(amount);
  if (cents == null || cents <= 0) return "Enter the amount paid in rands, for example 1 234.56.";
  if (cents > dueCents) return `That is more than the ${formatCents(dueCents)} still due.`;
  if (cents > MAX_CENTS) return "That amount is too large.";
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(paidOn.trim());
  const d = m ? new Date(Date.UTC(+m[1], +m[2] - 1, +m[3])) : null;
  if (!m || !d || d.toISOString().slice(0, 10) !== paidOn.trim()) return "Enter the payment date as YYYY-MM-DD.";
  if (paidOn.trim() > todaySast()) return "The payment date can't be in the future.";
  if (!reference.trim()) return "Enter the payment reference.";
  if (reference.trim().length > 120) return "Keep the reference to 120 characters.";
  return null;
}
