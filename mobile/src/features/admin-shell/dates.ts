import { dayMonthYear } from "@/src/redesign/format";
import { parseTime, sastParts } from "@/src/utils/sast";

/** How the cockpit writes a date and a time, whatever the browser's language (#1536): "5 Dec 2026" and
 *  "5 Dec 2026, 11:24", in SAST, the same as the dealer screens. "" when it isn't a time. */
type Stored = string | null | undefined;
const two = (n: number) => String(n).padStart(2, "0");

export const adminDay = (v: Stored) => (parseTime(v) ? dayMonthYear(v) : "");
export const adminTime = (v: Stored) => {
  const d = parseTime(v);
  return d ? `${dayMonthYear(v)}, ${two(sastParts(d).hours)}:${two(sastParts(d).minutes)}` : "";
};
/** With seconds, for the audit trail. */
export const adminSeconds = (v: Stored) => {
  const d = parseTime(v);
  return d ? `${adminTime(v)}:${two(sastParts(d).seconds)}` : "";
};
