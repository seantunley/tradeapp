// Central number formatting helpers. Uses the en-ZA locale on every device, which groups thousands with
// spaces and uses a decimal comma (e.g. "R 1 234 567", "R 1 234,50"), the South African convention.
// All price renders in the app should route through here for consistency (APP-11).

const zar = new Intl.NumberFormat("en-ZA", {
  maximumFractionDigits: 0,
  minimumFractionDigits: 0,
});

const zarDecimal = new Intl.NumberFormat("en-ZA", {
  maximumFractionDigits: 2,
  minimumFractionDigits: 2,
});

/** Format a rand value as "R 1 234 567" (no decimals). No value shows "—", never a false "R 0" (APP-11). */
export function formatZAR(n: number | null | undefined): string {
  if (n == null || Number.isNaN(n)) return "—";
  return `R ${zar.format(Math.round(n))}`;
}

/** Format a rand value with two decimals, e.g. "R 1 234,50". */
export function formatZARDecimal(n: number | null | undefined): string {
  if (n == null || Number.isNaN(n)) return "R 0.00";
  return `R ${zarDecimal.format(n)}`;
}

/** Format any number with thousands separators (no currency symbol). */
export function formatNumber(n: number | null | undefined): string {
  if (n == null || Number.isNaN(n)) return "0";
  return zar.format(n);
}

/** Format a kilometre reading, e.g. "23,000 km". */
export function formatKm(n: number | null | undefined): string {
  return `${formatNumber(n)} km`;
}

/**
 * Live formatter for user-typed money / integer inputs. Strips every
 * character that isn't a digit or a decimal point, then re-inserts
 * comma-thousand separators so an input reads "1,234,500" as the user
 * types. Preserves a trailing "." while decimals are still being typed.
 * Empty input returns "" so any placeholder can shine through.
 */
/**
 * Parse a typed rand amount. Accepts "150000", "150 000", "R150 000", "150,000.50" and the SA decimal comma
 * "150 000,50". Returns null when it isn't a valid amount. (APP-11: the old parser deleted the comma, so
 * "150 000,50" became 15,000,050.)
 */
export function parseRand(input: string): number | null {
  let s = (input || "").replace(/[\sR\u00a0]/gi, "");
  if (!s) return null;
  if (s.includes(",") && s.includes(".")) s = s.replace(/,/g, ""); // "150,000.50": commas group thousands
  else if (/^\d+,\d{1,2}$/.test(s)) s = s.replace(",", "."); // "150000,50": decimal comma
  else s = s.replace(/,/g, ""); // "150,000": commas group thousands
  if (!/^\d+(\.\d{1,2})?$/.test(s)) return null;
  return parseFloat(s);
}

export function formatMoneyInput(raw: string): string {
  // A decimal comma ("1500,5") is a decimal point, not a digit to drop.
  const cleaned = (raw || "").replace(/,(\d{0,2})$/, ".$1").replace(/[^0-9.]/g, "");
  if (!cleaned) return "";
  const [intPart, ...rest] = cleaned.split(".");
  const withCommas = intPart.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  return rest.length ? `${withCommas}.${rest.join("")}` : withCommas;
}

/**
 * Parse a comma / R / whitespace-tolerant user input back to a plain
 * number. Returns null when the string is empty; returns NaN when the
 * remaining characters can't be interpreted as a number (caller decides
 * how to handle).
 */
export function parseMoneyInput(raw: string): number | null {
  const s = (raw || "").trim().replace(/[Rr]/g, "").replace(/[,\s]/g, "");
  if (!s) return null;
  const n = Number(s);
  return Number.isFinite(n) ? n : NaN;
}


/**
 * Compute the elapsed time (months) and mileage delta between the last-service
 * datapoint on a submission and today's data. Returns null slots when inputs
 * are missing or nonsensical.
 *
 * `lastServiceDate` is expected in "YYYY-MM" format (the MonthYearPicker's
 * canonical output). Non-parseable / "TBC" values are ignored.
 */
export function computeServiceGap(
  lastServiceDate?: string | null,
  lastServiceMileage?: number | null,
  currentMileage?: number | null,
): { monthsAgo: number | null; kmSince: number | null } {
  const out: { monthsAgo: number | null; kmSince: number | null } = {
    monthsAgo: null,
    kmSince: null,
  };
  if (lastServiceDate && lastServiceDate !== "TBC") {
    const m = /^(\d{4})-(\d{2})/.exec(lastServiceDate);
    if (m) {
      const year = parseInt(m[1], 10);
      const month = parseInt(m[2], 10);
      if (!isNaN(year) && !isNaN(month)) {
        const now = new Date();
        const months =
          (now.getFullYear() - year) * 12 + (now.getMonth() + 1 - month);
        out.monthsAgo = Math.max(0, months);
      }
    }
  }
  if (
    typeof lastServiceMileage === "number" &&
    typeof currentMileage === "number" &&
    lastServiceMileage > 0
  ) {
    out.kmSince = Math.max(0, currentMileage - lastServiceMileage);
  }
  return out;
}

/**
 * Render an elapsed-months count in human terms:
 *   0  -> "This month"
 *   1-11 -> "N month(s) ago"
 *   12+ -> "Xy Ym ago" (or "N years ago" when clean)
 */
export function formatMonthsAgo(months: number | null | undefined): string {
  if (months == null || Number.isNaN(months)) return "—";
  const m = Math.max(0, Math.round(months));
  if (m === 0) return "This month";
  if (m < 12) return `${m} month${m === 1 ? "" : "s"} ago`;
  const y = Math.floor(m / 12);
  const rem = m % 12;
  if (rem === 0) return `${y} year${y === 1 ? "" : "s"} ago`;
  return `${y}y ${rem}m ago`;
}
