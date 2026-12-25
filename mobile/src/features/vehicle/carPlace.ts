/** Where a car would fit in a list of adverts sorted by price (#1532). It gives a place, never a price:
 *  TradeAPP gives no valuation of its own.
 *
 *  Among adverts for the same derivative and year, the usual price change per kilometre (the median over every pair, so
 *  a few odd prices don't move it) gives the car's mileage a place in the price order. Each advert is then left out in
 *  turn and placed the same way, which tells how far to trust it. Tried on real lists on 25 December 2026: typically 5
 *  places out among 54 Ranger Raptors, where naming the middle of the list is 14 out. */

type Advert = { price: number | null; mileage_km: number | null };
export type CarPlace = {
  /** The adverts it is placed by: those that state both a price and a mileage. */
  adverts: number;
  /** The car goes before the advert at this index of the list. null: too few adverts to place it. */
  at: number | null;
  /** How many of `adverts` are listed for less, and for more. The rest are level with the place. */
  below: number;
  above: number;
  /** How many places out it typically is; never fewer than the adverts level with it, where any order is as good. */
  give: number;
  /** Why it is only a rough guide: few adverts, or mileage does little better than naming the middle of the list. */
  rough: "few" | "loose" | null;
};

/** Fewer than this many adverts: no place at all. */
export const PLACE_MIN = 5;
/** Fewer than this many: a rough guide. */
export const PLACE_FEW = 8;

const middle = (sorted: number[]) => {
  const m = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[m] : (sorted[m - 1] + sorted[m]) / 2;
};
const middleOf = (xs: number[]) => middle([...xs].sort((a, b) => a - b));

export function placeOf(list: Advert[], mileage: number): CarPlace {
  const used = list.filter((l): l is { price: number; mileage_km: number } => !!l.price && l.mileage_km != null)
    .sort((a, b) => a.price - b.price);
  const n = used.length;
  if (n < PLACE_MIN) return { adverts: n, at: null, below: 0, above: 0, give: 0, rough: null };

  // Sorted once, so leaving an advert out is one pass. The server sends at most 75 adverts: 2 775 pairs.
  const pairs = used.flatMap((a, i) => used.slice(i + 1).flatMap((b, k) =>
    (a.mileage_km === b.mileage_km ? [] : [{ i, j: i + 1 + k, perKm: (b.price - a.price) / (b.mileage_km - a.mileage_km) }])))
    .sort((a, b) => a.perKm - b.perKm);
  const without = (out: number) => used.filter((_, i) => i !== out);
  const level = (km: number, out = -1) => {
    const steps = pairs.filter((p) => p.i !== out && p.j !== out).map((p) => p.perKm);
    const perKm = steps.length ? Math.min(0, middle(steps)) : 0; // more kilometres never move a car up in price
    return Math.round(middleOf(without(out).map((u) => u.price - perKm * u.mileage_km)) + perKm * km); // whole rand, so a tie is a tie
  };
  const cheaper = (rows: Advert[], than: number) => rows.filter((r) => r.price! < than).length;

  const mine = level(mileage);
  const give = Math.round(middleOf(used.map((u, i) => Math.abs(cheaper(without(i), level(u.mileage_km, i)) - i))));
  const guess = middleOf(used.map((_, i) => Math.abs(Math.floor((n - 1) / 2) - i)));
  const below = cheaper(used, mine), above = used.filter((u) => u.price > mine).length;
  const next = list.findIndex((l) => !!l.price && l.price >= mine);
  return {
    adverts: n, at: next < 0 ? list.length : next, below, above, give: Math.max(1, give, n - below - above),
    rough: n < PLACE_FEW ? "few" : give > guess * 0.75 ? "loose" : null,
  };
}
