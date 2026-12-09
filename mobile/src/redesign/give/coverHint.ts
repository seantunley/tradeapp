/** Where a cover sits against the TransUnion values (the prototype's hint, with one trade value). */
/** Where a cover sits against the trade value; against the estimated one when that stands in (#704). */
export function coverHint(val: number | null, trade: number | null, retail: number | null, estimate = false) {
  const tv = estimate ? "the estimated trade value" : "the trade value";
  if (!val) return "Inside the band is where most covers land";
  if (retail && val > retail) return estimate ? "Above the estimated retail. Double-check." : "Above retail. Double-check.";
  if (trade && val > trade * 1.05) return `Above ${tv}`;
  if (trade && val < trade * 0.95) return `Below ${tv}`;
  return trade ? `Close to ${tv}` : "";
}

