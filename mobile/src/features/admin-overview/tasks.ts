/**
 * Voucher requests to fulfil: the Overview's one to-do the submissions counts don't cover. The cars that need the
 * admin come from the queue's states (`attentionTasks` in features/admin-dashboard/queue.ts, #1126); TradeAPP does not
 * price cars (#331), so there is no pricing task. Pure, so the wording is tested without rendering anything.
 */
import type { CockpitView } from "@/src/features/admin-dashboard/types";

export type Task = {
  kind: "vouchers";
  title: string;
  detail: string;
  action: string;
  to: CockpitView;
};

export function plural(n: number, one: string, many = one + "s"): string {
  return n + " " + (n === 1 ? one : many);
}

export function buildTasks({ pendingVouchers }: { pendingVouchers: number | null }): Task[] {
  return pendingVouchers ? [{
    kind: "vouchers",
    title: plural(pendingVouchers, "voucher request") + " to fulfil",
    detail: "Paste the Takealot code to complete each one.",
    action: "Open rewards",
    to: "rewards",
  }] : [];
}
