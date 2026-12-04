/** Display formats from the design (README §4): money "R 338 000" / "R 338k", "86 000 km", short dates and ages. */

const group = (n: number) => Math.round(Math.abs(n)).toString().replace(/\B(?=(\d{3})+(?!\d))/g, " ");

export const rand = (n: number | null | undefined) => (n == null || Number.isNaN(n) ? "—" : `${n < 0 ? "−" : ""}R ${group(n)}`);

export const randK = (n: number) => `R ${Math.round(n / 1000)}k`;

export const km = (n: number | null | undefined) => (n == null ? "—" : `${group(n)} km`);

/** A signed difference: "+R 8 000", "−R 8 000" (long) or "+R 8k" (short). */
export const signed = (n: number, short = false) => `${n >= 0 ? "+" : "−"}${short ? randK(Math.abs(n)) : rand(Math.abs(n))}`;

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

export const dayMonth = (iso?: string | null) => {
  const d = iso ? new Date(iso) : null;
  return d && !Number.isNaN(d.getTime()) ? `${d.getDate()} ${MONTHS[d.getMonth()]}` : "—";
};

/** "3 Dec 2026" */
export const dayMonthYear = (iso?: string | null) => {
  const d = iso ? new Date(iso) : null;
  return d && !Number.isNaN(d.getTime()) ? `${dayMonth(iso)} ${d.getFullYear()}` : "—";
};

/** "28 Nov · 11:02" */
export const dayMonthTime = (iso?: string | null) => {
  const d = iso ? new Date(iso) : null;
  if (!d || Number.isNaN(d.getTime())) return "—";
  return `${dayMonth(iso)} · ${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
};

const HOUR = 3_600_000;

/** "2h ago", "Yesterday", "3d ago". */
export function ago(iso: string | null | undefined, now = Date.now()) {
  const t = iso ? Date.parse(iso) : NaN;
  if (Number.isNaN(t)) return "";
  const h = Math.max(0, Math.floor((now - t) / HOUR));
  if (h < 1) return "Just now";
  if (h < 24) return `${h}h ago`;
  const d = Math.floor(h / 24);
  return d === 1 ? "Yesterday" : `${d}d ago`;
}

/** Time left on a cover: "13d 10h" / "40h"-style, amber and bold under 48 hours (README §5). */
export function expiry(expiresAt: string | null | undefined, now = Date.now()) {
  const t = expiresAt ? Date.parse(expiresAt) : NaN;
  if (Number.isNaN(t)) return { text: "", warn: false, expired: false };
  const h = Math.floor((t - now) / HOUR);
  if (h <= 0) return { text: "Expired", warn: true, expired: true };
  const left = h >= 24 ? `${Math.floor(h / 24)}d ${h % 24}h` : `${h}h`;
  return { text: `Expires in ${left}`, warn: h <= 48, expired: false };
}

/** Whole days left until a date (never negative). */
export const daysLeft = (iso: string | null | undefined, now = Date.now()) => {
  const t = iso ? Date.parse(iso) : NaN;
  return Number.isNaN(t) ? null : Math.max(0, Math.ceil((t - now) / (24 * HOUR)));
};

/** Digits typed into a money field, as a number (null when empty). */
export const parseRand = (s: string) => {
  const digits = s.replace(/\D/g, "");
  return digits ? parseInt(digits, 10) : null;
};
