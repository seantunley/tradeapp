import { parseTime, sastLocaleString } from "./sast";

export const OWNERSHIP_NOTICE = "Ownership history is checked manually during service hours. After-hours orders are queued until the service reopens.";

/** The server owns the service calendar. Keep report availability separate from ownership delivery. */
export type OwnershipSchedule = {
  ownership_stage?: "scheduled" | "processing" | "received" | null;
  ownership_resumes_at?: string | null;
  ownership_next_check_at?: string | null;
  /** The order was sent and never answered: it may or may not have gone through (#1499). */
  ownership_unconfirmed?: boolean;
  /** It was never delivered, and the server takes a new order for it (#1499). */
  can_reorder?: boolean;
};

export const NOT_CONFIRMED = "Your order isn't confirmed yet. We are checking it, so you don't need to order it again.";

export function ownershipMessage(info?: OwnershipSchedule | null, cover = false): string | null {
  if (info?.ownership_unconfirmed) return NOT_CONFIRMED;
  if (info?.ownership_stage === "received") return "Ownership history received";
  const notice = cover ? "Dealers with active covers will be notified." : "We'll notify you when it's ready.";
  if (info?.ownership_stage === "processing") return `Ownership history is processing. ${notice}`;
  if (info?.ownership_stage !== "scheduled") return null;
  const at = sastLocaleString(info.ownership_resumes_at, "en-GB", {
    weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", hour12: false,
  });
  const opening = at ? `${at} SAST` : "during service hours";
  return `Ownership history scheduled. Processing resumes ${opening}. ${notice}`;
}

/** Only a scheduled report needs a reopening timer. */
export function ownershipWake(info?: OwnershipSchedule | null): number | null {
  if (info?.ownership_stage !== "scheduled") return null;
  return parseTime(info.ownership_resumes_at ?? info.ownership_next_check_at)?.getTime() ?? null;
}

/** Allow for device clock skew. A new stage, time or screen cancels both timers.
 * If the server still returns the same opening, make just one further read. */
export function scheduleOwnershipWake(at: number, refresh: () => void) {
  let retry: ReturnType<typeof setTimeout> | undefined;
  const first = setTimeout(() => {
    retry = setTimeout(refresh, 30_000);
    refresh();
  }, Math.max(0, at + 5_000 - Date.now()));
  return () => { clearTimeout(first); clearTimeout(retry); };
}
