import { parseTime, sastLocaleString } from "./sast";

export const OWNERSHIP_NOTICE = "Ownership history is checked manually during service hours. After-hours orders are queued until the service reopens.";

/** The server owns the service calendar. Keep report availability separate from ownership delivery. */
export type OwnershipSchedule = {
  ownership_stage?: "scheduled" | "processing" | "received" | null;
  ownership_resumes_at?: string | null;
  ownership_next_check_at?: string | null;
};

export function ownershipMessage(info?: OwnershipSchedule | null, cover = false): string | null {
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

/** A single status read at reopening, never a repeated after-hours check. */
export function ownershipWake(info?: OwnershipSchedule | null): number | null {
  if (info?.ownership_stage !== "scheduled") return null;
  return parseTime(info.ownership_resumes_at ?? info.ownership_next_check_at)?.getTime() ?? null;
}
