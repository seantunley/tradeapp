/**
 * Dealers and customers are never told where TradeAPP's vehicle data comes from (owner, 5 December 2026, #386);
 * TransUnion may be named. Admin and operations screens may name sources.
 */
export const SOURCE_NAMES =
  /\b(Kredo|CarTrust|OutVIN|Outvin|Bimmervin|BimmerVIN|mbtools|MB ?Tools|Lightstone|Car ?Vertical|JLR|Whozhoo)\b|osh\.landrover|Land Rover OSH/i;

/** Saved text from the server (an older report error, say) shown to a dealer: `fallback` instead if it names a source. */
export const withoutSource = (text: string | null | undefined, fallback: string): string =>
  text && !SOURCE_NAMES.test(text) ? text : fallback;
