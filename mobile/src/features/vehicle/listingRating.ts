/** The AutoTrader rating is kept on the server (#1604). A car open behind the Profile dialog reads its figures again when it changes. */
import { useSyncExternalStore } from "react";

let version = 0;
const listeners = new Set<() => void>();
const subscribe = (notify: () => void) => {
  listeners.add(notify);
  return () => { listeners.delete(notify); };
};
const current = () => version;

export function listingRatingChanged() {
  version += 1;
  listeners.forEach((notify) => notify());
}

export const useListingRatingVersion = () => useSyncExternalStore(subscribe, current, current);
