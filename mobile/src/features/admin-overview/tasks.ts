/**
 * What needs the admin's attention, worked out from the cockpit's data. Pure, so the wording is tested without
 * rendering anything.
 */
import type { CockpitView } from "@/src/features/admin-dashboard/types";

export type TaskKind = "price" | "vouchers";

export type Task = {
  kind: TaskKind;
  title: string;
  detail: string;
  action: string;
  to: CockpitView;
  urgent: boolean;
};

export function plural(n: number, one: string, many = one + "s"): string {
  return n + " " + (n === 1 ? one : many);
}

/** "12 min", "3 h", "2 days": how long something has been waiting. */
export function waited(fromIso: string | null | undefined, nowMs: number): string {
  const t = fromIso ? Date.parse(fromIso) : NaN;
  if (!Number.isFinite(t)) return "";
  const min = Math.max(0, Math.round((nowMs - t) / 60000));
  if (min < 60) return min + " min";
  const h = Math.floor(min / 60);
  if (h < 48) return h + " h";
  return Math.floor(h / 24) + " days";
}

export function buildTasks({
  incoming,
  oldestIncomingAt,
  pendingVouchers,
  nowMs,
}: {
  incoming: number;
  oldestIncomingAt?: string | null;
  pendingVouchers: number | null;
  nowMs: number;
}): Task[] {
  const tasks: Task[] = [];
  if (incoming > 0) {
    const wait = waited(oldestIncomingAt, nowMs);
    tasks.push({
      kind: "price",
      title: plural(incoming, "submission") + " waiting for a price",
      detail: wait ? "Oldest has waited " + wait + "." : "Dealers are waiting for an offer.",
      action: "Price now",
      to: "submissions",
      urgent: true,
    });
  }
  if (pendingVouchers) {
    tasks.push({
      kind: "vouchers",
      title: plural(pendingVouchers, "voucher request") + " to fulfil",
      detail: "Paste the Takealot code to complete each one.",
      action: "Open rewards",
      to: "rewards",
      urgent: false,
    });
  }
  return tasks;
}
