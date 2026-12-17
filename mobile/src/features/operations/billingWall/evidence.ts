import { type Evidence, type Event, reading } from "../diagnosticEvidence";
import { followUp } from "./followUp";
import { exceptions, type Reading } from "./model";

export function billingEvidence(d: Reading | null, at: number | null): Evidence {
  const events: Event[] = [["Wall received", at]];
  if (!d) return { impact: "Inactive", events, tone: "unknown", signal: "Billing off", detail: "No ledger reading.",
    next: "Check service configuration before enabling billing.", verify: "Refresh after activation." };
  const { jobs, backlog } = d;
  events.push(["Last successful sync", reading(jobs.sync.last)], ["Last successful account check", reading(jobs.checks.last)]);
  if (d.hooks.latest) events.push(["Last webhook received", reading(d.hooks.latest)]);
  if (backlog.pending) events.push(["Oldest waiting capture", reading(backlog.oldest)]);
  if (backlog.rejected) events.push(["Oldest refused capture", reading(backlog.oldest_rejected)]);
  if (jobs.circuit_open || jobs.sync.health === "failed" || jobs.checks.health === "failed") {
    const accounts = !jobs.circuit_open && jobs.sync.health !== "failed";
    return { impact: "Processing risk", events, tone: "bad",
      signal: jobs.circuit_open ? "Lago circuit open" : accounts ? "Account checks failed" : "Sync worker failed",
      detail: accounts ? "Account restrictions may be out of date." : backlog.pending + " pending captures across all months.",
      next: "Inspect the worker schedule and last successful run. Check reconciliation before any retry.",
      verify: "Look for a newer successful run and confirm the queue is clearing." };
  }
  if (d.debt.held) {
    const hold = followUp("held", d)!;
    return { impact: "Access on hold", signal: d.debt.sites + (d.debt.sites === 1 ? " dealership affected" : " dealerships affected"), tone: "bad", events,
      detail: hold.scope, next: hold.action, verify: hold.verify };
  }
  if (backlog.rejected) return { impact: "Invoice risk", events, tone: "unknown", signal: backlog.rejected + " refused · " + backlog.exhausted + " out of retries",
    detail: "Refusals cover all months. A successful worker run does not prove that these charges reached Lago.",
    next: "Inspect refused captures and reconcile them with Lago before resubmitting.",
    verify: "Confirm each capture was accepted once and the refusal count fell." };
  const first = exceptions(d)[0];
  const impact = first?.[0] === "risk" ? "Upcoming holds" :
    first ? "Check due" : "Processing";
  const plan = followUp(first?.[0] ?? "pending", d);
  if (plan) return { impact, events, tone: first?.[1] === "rose" ? "bad" : first ? "unknown" : "info",
    signal: first?.[3] ?? "Sync queue · " + backlog.pending + " waiting", detail: plan.scope,
    next: plan.action, verify: plan.verify };
  if (first) return { impact, events, tone: first[1] === "rose" ? "bad" : "unknown", signal: first[3], detail: first[4],
    next: "Review the affected records in Exceptions before making changes.",
    verify: "Refresh and check the recorded outcome against the original exception." };
  const known = jobs.sync.health === "healthy" && jobs.checks.health === "healthy";
  return { impact: known ? "Monitored" : "Monitoring gap", events, tone: known ? "ok" : "unknown", signal: known ? "No flagged exceptions" : "Worker status unverified",
    detail: "These readings cover local workers and the ledger. Provider acceptance needs separate evidence.",
    next: "Review the sync queue and account checks.", verify: "Compare worker times and pending captures on refresh." };
}
