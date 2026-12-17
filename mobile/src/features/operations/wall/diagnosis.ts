import { formatClock, formatSpan, isWebRecovery, parseTime } from "../model";
import { runbookFor } from "../noc/runbooks";
import { count, jobFailed, ms, names, type Frame, type Wall } from "./readings";

export const pct = (rate?: number | null) => rate == null ? "—" : Number((rate * 100).toFixed(2)) + "%";
export type Guidance = { evidence: string; next: string; verify: string };

export function apiEvidence(f: Frame) {
  const api = f.api;
  if (!api?.requests) return api?.requests === 0 ? "No calls in the last complete minute. Recovery is unconfirmed."
    : "No complete minute is available for this server.";
  const n = api.requests, failures = api.errors, route = api.slowest_route;
  const time = api.minute ? "At " + formatClock(parseTime(api.minute)) + " SAST, " : "";
  const ratio = failures != null ? count(failures) + " of " + count(n) + " requests failed (" + pct(failures / n) + ")."
    : count(n) + " requests. Failure count unavailable.";
  const rate = f.limits?.api_error_rate, limit = f.limits?.api_p95_ms;
  const speed = api.isolated_slow && limit != null
    ? " About " + count(api.over_limit) + " of " + count(n) + " exceeded " + ms(limit) + ". With fewer than 20 calls, p95 is the slowest call."
    : api.p95_ms != null ? " About 95% finished within " + ms(api.p95_ms) + "." : "";
  const issues: string[] = [];
  if (rate != null && failures != null && (n >= 20 || failures >= 5) && failures / n > rate)
    issues.push("Failures exceeded " + pct(rate));
  if (!api.isolated_slow && limit != null && api.p95_ms != null && n >= 5 && api.p95_ms > limit)
    issues.push("Response time exceeded " + ms(limit));
  const limits = issues.length ? " " + issues.join(". ") + "." : n < 5 ? " Too little traffic to confirm recovery." : "";
  const slow = route ? " Slowest route · " + route.key + " (" + count(route.requests) +
    (route.requests === 1 ? " request in " : " requests, about 95% within ") + ms(route.p95_ms) + ")." : "";
  return time + ratio + speed + limits + slow;
}

export function diagnosis(service: string, w: Wall): Guidance {
  const f = w.frame, guide = runbookFor(service);
  const result = (evidence: string, next = guide.steps[0], verify = guide.steps[guide.steps.length - 1]) =>
    ({ evidence, next, verify });
  if (!w.live) return result("Only the last known evidence is available.",
    w.held ? "Resume monitoring and check the server and time." : "Refresh and confirm that a new server reading arrives.",
    "Use recent successful activity to confirm recovery.");
  if (isWebRecovery(service))
    return result("This check covers website recovery. It does not establish a live site outage or a database backup failure.");
  if (service === "api") {
    const route = f.api?.slowest_route?.key;
    if (f.api?.isolated_slow && !f.api.errors) {
      if (route === "POST /api/auth/login") return result(apiEvidence(f),
        "Compare the sign-in steps below, if available. Check Turnstile for verification delays and database latency for session delays.",
        "Compare the next few sign-ins with the response time limit.");
      if (route === "GET /api/admin/billing/balances") return result(apiEvidence(f),
        "Check Lago usage and plan calls. Open Balances again within five minutes without forcing a refresh.",
        "Confirm the estimate has loaded and the repeat request is faster.");
    }
    const affected = w.affected.slice(0, 3).map(r => names[r.key] || r.key);
    return result(apiEvidence(f), affected.length
      ? "Start with " + affected.join(", ") + ". Compare endpoint errors and the deployment time. Workflow figures cover 15 minutes."
      : "Compare the failing or slow route with Endpoints and the latest deployment. A single slow request can distort a small sample.");
  }
  if (service === "database_pool") {
    const busy = f.db?.poolBusy, max = f.db?.poolMax, limit = f.limits?.db_connections_pct;
    return result(max && busy != null
      ? count(busy) + " of " + count(max) + " connections on this API server are busy (" + pct(busy / max) + ")." +
        (limit != null ? " The alert limit is " + limit + "%." : "") + " The database-wide total is separate."
      : "The current server did not report its connection usage.");
  }
  if (service === "database") {
    return result(f.db?.status === "failed" ? "The database probe did not complete. Dealer screens that load records may be affected."
      : w.dbMs == null ? "No current database timing. Check whether development uses on-demand probes."
      : "The probe took " + ms(w.dbMs) + (f.limits?.db_latency_ms != null ? " against a limit of " + ms(f.limits.db_latency_ms) : "") + ".",
      w.stats && !w.dbOld && w.stats.waiting_locks
        ? count(w.stats.waiting_locks) + " waiting locks in the database reading. Open Database and check blocking transactions with the owner."
        : "Compare the database probe with waiting locks and recent queries. Confirm whether the database or only one API server is affected.");
  }
  if (service === "background_jobs") {
    const failed = f.jobs.filter(jobFailed);
    return result(failed.length ? "Tasks to check first · " + failed.slice(0, 3).map(j => jobLabel(j.id)).join(", ")
      : "No failing task is identified in the current job list. Check the last success for the task named in the alert.", guide.steps[1]);
  }
  if (service.startsWith("provider:")) {
    const name = service.slice(9), r = w.providers.find(p => p.key === name);
    const calls = r?.requests ?? 0, failed = r?.failures ?? r?.server_errors, limit = f.limits?.provider_error_rate;
    if (name === "Postmark check") return result(
      calls && failed != null ? count(failed) + " of " + count(calls) + " connection checks failed in five minutes." :
        "No connection checks were measured in five minutes.",
      "Check access to the configured mail server. A connection check sends no message.",
      "Confirm a fresh check succeeds and review actual sends separately.");
    if (name === "Postmark") return result(
      calls && failed != null ? count(failed) + " of " + count(calls) + " attempts were unconfirmed in five minutes." :
        "No recent send outcome is available.",
      "Check the notification log for recipient refusals and scheduled retries before resending.",
      "Confirm a new send is accepted, then verify receipt separately.");
    return result(calls && failed != null ? count(failed) + " of " + count(calls) + " calls failed in the rolling five minutes (" +
      pct(failed / calls) + ")." + (limit != null ? " Alert limit " + pct(limit) + "." : "") +
      " The incident uses completed five-minute blocks." : "No current calls for " + name + ". Silence cannot confirm recovery.",
      guide.steps[1], "Check two separate completed five-minute blocks with at least five successes each and failures below the limit.");
  }
  const row = w.node(service) ?? f.services.find(s => s.id === service);
  return result(row?.source || (service === "database_tls" ? f.db?.tls?.detail : null) || "Use the incident time and server to check the original reading.");
}

const jobNames: Record<string, string> = {
  log_scan: "Security and log scan", audit_verify: "Audit verification", audit_seal: "Audit sealing",
  billing_sync: "Billing sync", billing_dunning: "Invoice checks", trash_retention: "Trash retention",
};
export const jobLabel = (id: string) => jobNames[id] || id.replace(/_/g, " ");

export function delivery(f: Frame): Guidance {
  const out = f.outbox;
  const delay = (s?: number | null) => s == null ? "unknown" : formatSpan(0, 1000 * s);
  const state = f.store !== "available" ? "Incident storage is unavailable or off. Check monitoring coverage first."
    : !f.alerting?.webhook ? "The alert destination is off or unconfirmed."
    : f.alerting.preview ? "Alerting is in preview. Confirm an operator is watching." : "A destination is configured.";
  const queue = out ? " " + count(out.pending) + " pending" + (out.pending ? " (oldest wait " + delay(out.oldest_seconds) + ")" : "") +
    ". " + count(out.dead) + " stopped retrying in seven days." : " Queue status unknown.";
  return { evidence: state + queue,
    next: out?.dead || out?.pending ? "Contact the on-call operator directly for urgent incidents. Check the destination and existing retries before resending."
      : "Compare a recent incident with the receiver’s log. Confirm the intended team received it.",
    verify: "Confirm a new send reaches the receiver and the oldest wait falls. Old failures remain visible for seven days." };
}
