import type { Ping } from "./SavedSearches";
import type { GiveCar } from "./filters";
import type { Give, Tab } from "./useGiveCover";

export type GiveScreenProps = {
  g: Give; open: (c: GiveCar) => void; flash?: string | null; onFlashX?: () => void; onPing?: (p: Ping) => void;
};

export const TABS: [Tab, string][] = [["waiting", "Waiting"], ["given", "Given"], ["declined", "Declined"]];

const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** "Mon 1 Dec, 16:40" */
export function lastOpened(iso: string) {
  const d = new Date(iso);
  return `${DAYS[d.getDay()]} ${d.getDate()} ${MONTHS[d.getMonth()]}, ${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}
