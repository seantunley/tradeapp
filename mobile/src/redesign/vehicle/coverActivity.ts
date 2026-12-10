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

const epoch = (date?: string | null) => parseTime(date)?.getTime();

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
    const prices = history.flatMap(item => {
      const at = epoch(item?.at);
      const amount = item?.price_zar;
      return at !== undefined && typeof amount === "number" && Number.isFinite(amount) ? [{ at, amount }] : [];
    }).sort((a, b) => a.at - b.at);

    if (placed !== undefined) {
      const original = prices.find(version => version.at === placed)?.amount;
      // An older cover can lack its first price, including when retained history was capped.
      const unchanged = !history.length && (updated === undefined || updated === placed);
      events.push({ key: `${cover.id}:placed`, cover, at: placed, amount: original ?? (unchanged ? cover.price_zar : null),
        previous: null, kind: "placed" });
    }
    if (updated !== undefined && Number.isFinite(cover.price_zar)) {
      prices.push({ at: updated, amount: cover.price_zar });
    }
    for (let i = 1; i < prices.length; i += 1) {
      const previous = prices[i - 1], current = prices[i];
      if (previous.amount === current.amount || current.at < previous.at) continue;
      events.push({
        key: `${cover.id}:${current.at}:${i}`, cover, at: current.at, amount: current.amount, previous: previous.amount,
        kind: current.amount > previous.amount ? "raised" : "reduced",
      });
    }
  }
  return events.sort((a, b) => b.at - a.at);
}
