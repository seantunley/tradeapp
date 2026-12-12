import { parseTime } from "@/src/utils/sast";
import type { Cover } from "./model";

export type CoverEvent = {
  key: string;
  cover: Cover;
  at: number;
  amount: number | null;
  previous: number | null;
  kind: "placed" | "raised" | "reduced";
};

const epoch = (date?: string | null) => typeof date === "string" && date.trim().length > 10 ? parseTime(date)?.getTime() : undefined;

export function offerAge(at: number, now: number) {
  const minutes = Math.max(0, Math.floor((now - at) / 60_000));
  const hours = Math.floor(minutes / 60);
  if (minutes < 1) return "Just now";
  if (minutes < 60) return `${minutes} min ago`;
  if (hours < 24) return `${hours}h ${minutes % 60}m ago`;
  return `${Math.floor(hours / 24)}d ${hours % 24}h ago`;
}

export function coverEvents(covers: Cover[]): CoverEvent[] {
  const events: CoverEvent[] = [];
  for (const cover of covers) {
    const placed = epoch(cover.created_at);
    const updated = epoch(cover.updated_at);
    const history = Array.isArray(cover.history) ? cover.history : [];
    // Keep gaps in their stored position. A change can only be proved between adjacent versions.
    const prices = [...history, { at: cover.updated_at, price_zar: cover.price_zar }].map(item => {
      const at = epoch(item?.at), amount = item?.price_zar;
      return at !== undefined && typeof amount === "number" && Number.isFinite(amount) && amount > 0 ? { at, amount } : null;
    });

    if (placed !== undefined) {
      const original = prices[0]?.at === placed ? prices[0].amount : null;
      // An older cover can lack its first price, including when retained history was capped.
      events.push({ key: `${cover.id}:placed`, cover, at: placed, amount: original,
        previous: null, kind: "placed" });
    }
    for (let i = 1; i < prices.length; i += 1) {
      const previous = prices[i - 1], current = prices[i];
      if (!previous || !current || previous.amount === current.amount || current.at <= previous.at
          || (placed !== undefined && previous.at < placed) || (updated !== undefined && current.at > updated)) continue;
      events.push({
        key: `${cover.id}:${current.at}:${i}`, cover, at: current.at, amount: current.amount, previous: previous.amount,
        kind: current.amount > previous.amount ? "raised" : "reduced",
      });
    }
    const revision = cover.price_revision;
    const revisedAt = epoch(revision?.at);
    if (revision && revisedAt !== undefined && !events.some(event => event.cover === cover && event.at === revisedAt && event.kind !== "placed")) {
      events.push({ key: `${cover.id}:revision:${revisedAt}`, cover, at: revisedAt, amount: revision.to_zar,
        previous: revision.from_zar, kind: revision.to_zar > revision.from_zar ? "raised" : "reduced" });
    }
  }
  return events.sort((a, b) => b.at - a.at);
}
