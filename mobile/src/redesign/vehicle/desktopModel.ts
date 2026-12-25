import { parseTime, sastDay, sastParts } from "@/src/utils/sast";
import { C } from "../tokens";
import { bandSide } from "../give/view";
import { isOpen, type Cover } from "./model";
const pad = (n: number) => String(n).padStart(2, "0");
const months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
export function detailTime(value?: string | null) {
  const date = parseTime(value);
  if (!date || !Number.isFinite(date.getTime())) return "—";
  const d = sastParts(date);
  return `${pad(d.day)} ${months[d.month]} ${d.year}, ${pad(d.hours)}:${pad(d.minutes)}`;
}
/** "10:11" today, "9 Dec, 10:11" on any other day: covers stay open for days. */
export function coverTime(c: Pick<Cover, "updated_at" | "created_at">, now: number) {
  const value = c.updated_at || c.created_at;
  const date = parseTime(value);
  if (!date || !Number.isFinite(date.getTime())) return "—";
  const d = sastParts(date);
  const time = `${pad(d.hours)}:${pad(d.minutes)}`;
  return sastDay(value) === sastDay(now) ? time : `${d.day} ${months[d.month]}, ${time}`;
}
/** The same in the covers table's two lines: the day, then the time. */
export function coverTimeLines(c: Pick<Cover, "updated_at" | "created_at">, now: number): [string, string?] {
  const text = coverTime(c, now), at = text.indexOf(", ");
  return at > 0 ? [text.slice(0, at), text.slice(at + 2)] : text === "—" ? [text] : ["Today", text];
}
export function feedCountdown(until: string | null | undefined, now: number, format: "remaining" | "open-for-cover" = "remaining") {
  const time = parseTime(until)?.getTime();
  if (time == null || !Number.isFinite(time)) return "Closing time unavailable";
  if (time <= now) return "Covers closed";
  const minutes = Math.ceil((time - now) / 60000);
  const hours = Math.floor(minutes / 60);
  const duration = hours >= 24 ? `${Math.floor(hours / 24)}d ${hours % 24}h` : `${hours}h ${minutes % 60}m`;
  return format === "open-for-cover" ? `Open for cover for ${duration}` : `${duration} left open for covers`;
}
/** Against trade, on every screen (#1536): red below the trade band, green inside it, amber above it. */
export const BAND_COLOR = { below: C.red, inside: C.green, above: C.amber } as const;

export function coverPosition(covers: Cover[], trade?: number | null) {
  const prices = covers.filter(isOpen).map(c => c.price_zar).filter(p => Number.isFinite(p) && p > 0);
  return pricePosition(prices.length ? Math.max(...prices) : undefined, trade);
}
export function pricePosition(highest?: number, trade?: number | null) {
  if (highest == null || !Number.isFinite(highest) || highest <= 0 || trade == null || !Number.isFinite(trade) || trade <= 0) return null;
  return { highest, percent: (highest / trade - 1) * 100, side: bandSide(highest, trade) };
}

/** What the latest update did. The API keeps the last true revision across same-price renewals, so it counts only when it
 *  is that update: one before it means the cover was renewed unchanged since. A gap is never a new cover. "New" is today's
 *  only. */
export function coverChange(c: Cover, now: number) {
  if (c.price_history_incomplete) return null;
  const revision = c.price_revision;
  const updated = parseTime(c.updated_at)?.getTime();
  if (revision) {
    const { from_zar: from, to_zar: to } = revision;
    const at = parseTime(revision.at)?.getTime();
    if (at == null || updated == null || !Number.isFinite(at) || !(updated >= at)) return null;
    if (!(Number.isFinite(from) && from > 0 && to === c.price_zar && to > 0 && to !== from)) return null;
    return updated > at ? "Unchanged" : to - from;
  }
  const placed = parseTime(c.created_at)?.getTime();
  if (placed == null || updated == null || !Number.isFinite(placed) || updated < placed) return null;
  if (placed === updated) return sastDay(placed) === sastDay(now) ? "New" : "Unchanged";
  return c.price_history_incomplete === false ? "Unchanged" : null;
}
export function submissionTimeline(sub: any, now: number) {
  const closed = sub?.deal?.done != null;
  const priced = sub?.status === "priced" || (closed && !!sub?.priced_at);
  const until = parseTime(sub?.feed_until)?.getTime();
  const ended = until != null && Number.isFinite(until) && until <= now;
  return [
    { label: "Submitted", detail: detailTime(sub?.created_at), complete: !!sub?.created_at, current: false },
    // This is the submission's valuation check, not a claim that optional purchased reports are delivered.
    { label: priced ? "Checks completed" : "Valuation checks", detail: priced ? detailTime(sub?.priced_at) : "In progress", complete: priced, current: !priced },
    { label: ended ? "Covers closed" : "Open for covers", detail: sub?.feed_until ? `Until ${detailTime(sub.feed_until)}` : "—", complete: closed || ended, current: priced && !closed && !ended },
    { label: "Outcome recorded", detail: closed ? detailTime(sub.deal.updated_at) : "—", complete: closed, current: false },
  ];
}
