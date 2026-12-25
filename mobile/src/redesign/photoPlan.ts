/** Limit speculative downloads to two adjacent display copies in the current vehicle.
 * The second one is only mounted after an actual step and once the selected picture is ready.
 * An active phone gallery can keep two ahead on browsers without network hints. */
export type PhotoNetwork = { saveData?: boolean; effectiveType?: string; downlink?: number };

/** The connection asks for as little as possible: nothing beyond the photo chosen. */
export const frugal = (network?: PhotoNetwork) => !!network?.saveData || network?.effectiveType === "slow-2g" || network?.effectiveType === "2g";

export function photoPlan(
  uris: (string | null | undefined)[], at: number, direction: number, stepped: boolean,
  web: boolean, network?: PhotoNetwork, warmFirst = false, phone = false,
): { next?: string; later?: string } {
  if (uris.length < 2 || frugal(network)) return {};
  // A phone can warm one neighbour alongside its first visible load, even before the user points at an arrow.
  const step = direction || (web && warmFirst ? 1 : 0);
  if (!step) return {};
  const next = uris[(at + step + uris.length) % uris.length] ?? undefined;
  if (!next || next === uris[at]) return {};
  const fast = web && network?.effectiveType === "4g" && (network.downlink == null || network.downlink >= 3);
  const unknownPhone = web && phone && !network?.effectiveType && (network?.downlink == null || network.downlink >= 3);
  if (!stepped || (!fast && !unknownPhone) || uris.length < 3) return { next };
  const later = uris[(at + 2 * step + uris.length) % uris.length];
  return later && later !== next && later !== uris[at] ? { next, later } : { next };
}
