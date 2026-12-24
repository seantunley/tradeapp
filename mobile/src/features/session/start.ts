/**
 * What the session answer already says (#1444): the modules switched on, the trading desk this dealer may open and the
 * unread alerts. Every screen used to ask for these one after the other before it could show anything. They are kept
 * in memory for the session and dealership they were read for. Missing (an older server, or the server couldn't read
 * them): each is asked for on its own, as before, and always is again when the app comes back to the front.
 */
import { authGeneration } from "@/src/context/authGeneration";
import { seedUnread } from "@/src/features/alerts/alerts";
import { seedFeatures } from "@/src/utils/features";

export type DeskAccess = { receiving: boolean; giving: boolean };
export type Start = { features?: Record<string, boolean>; desk?: DeskAccess; unread?: number };

const FRESH_MS = 60_000;
let desk: { generation: number; at: number; access: DeskAccess } | null = null;

/** `generation`: the session and dealership the answer was asked for. An answer for another one is not used. */
export function applyStart(start: Start | undefined, generation: number) {
  if (!start || generation !== authGeneration()) return;
  if (start.features) seedFeatures(start.features);
  if (typeof start.unread === "number") seedUnread(start.unread);
  if (start.desk) desk = { generation, at: Date.now(), access: { receiving: start.desk.receiving === true, giving: start.desk.giving === true } };
}

/** The desk access that came with this session, while it is a minute young; null: ask the server. */
export function startDesk(generation: number): DeskAccess | null {
  return desk && desk.generation === generation && Date.now() - desk.at < FRESH_MS ? desk.access : null;
}
