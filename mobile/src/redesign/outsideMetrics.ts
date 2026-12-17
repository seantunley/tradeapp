export type Sale = {
  id: string; vehicle: string; buyer?: string | null; contact_id?: string | null;
  amount?: number | null; best?: number | null; state: string; date: string; sale_reason?: string | null; phase: string;
};
export type Report = { month: string; current_month: string; dealer_sales: number; conversions: number; items: Sale[] };

export const reasons = ["Better price", "Existing relationship", "No suitable cover", "Faster transaction", "Location", "Other"];
export const needsAttention = (r: Sale) => ["review", "failed", "expired", "withdrawn"].includes(r.phase);

function top(values: string[]) {
  const counts = new Map<string, number>();
  for (const v of values) counts.set(v, (counts.get(v) ?? 0) + 1);
  return [...counts].sort((a, b) => b[1] - a[1]).slice(0, 3);
}

export function metrics({ items, dealer_sales }: Report) {
  const prices = items.flatMap(r => r.amount == null ? [] : [r.amount]);
  const diffs = items.flatMap(r => r.amount == null || r.best == null ? [] : [r.amount - r.best]);
  const confirmed = items.filter(r => r.state === "matched");
  const total = (values: number[]) => values.reduce((a, b) => a + b, 0);
  const average = (values: number[]) => values.length ? Math.round(total(values) / values.length) : null;
  const percent = (n: number, d: number) => d ? Math.round(n * 100 / d) + "%" : "—";
  return {
    share: percent(items.length, dealer_sales), turnover: total(prices), average: average(prices),
    comparable: diffs.length, difference: average(diffs), confirmed: confirmed.length,
    confirmedValue: total(confirmed.map(r => r.amount ?? 0)), rate: percent(confirmed.length, items.length),
    disputes: items.filter(r => r.state === "review").length, attention: items.filter(needsAttention).length,
    buyers: top(items.flatMap(r => r.contact_id ? [r.contact_id] : [])).map(([id, count]) =>
      ({ id, name: items.find(r => r.contact_id === id)?.buyer, count })),
    reasons: top(items.flatMap(r => r.sale_reason ? [r.sale_reason] : [])),
  };
}
