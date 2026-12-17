import { type Evidence, type Event, reading } from "../diagnosticEvidence";
import { isWebRecovery } from "../model";
import { diagnosis, jobLabel } from "./diagnosis";
import { jobFailed, ms, names, type Wall } from "./readings";

export function operationEvidence(w: Wall): Evidence {
  const f = w.frame, issue = w.main;
  const events: Event[] = [["Server observation", reading(f.at)]];
  if (issue) {
    if (issue.openedAt) events.push(["Incident opened · " + issue.title, issue.openedAt]);
    if (issue.unconfirmedSince) events.push(["Awaiting recovery evidence", issue.unconfirmedSince]);
  }
  const related = !issue?.instance || issue.instance === f.instance;
  const job = f.jobs.find(j => j.enabled !== false && jobFailed(j) &&
    (!issue || (related && issue.service === "background_jobs" && (!issue.jobId || j.id === issue.jobId))));
  if (job && w.live) {
    const name = jobLabel(job.id);
    const reason = job.health_error === "RunOverdue" ? "Run overdue" :
      job.health_error === "NextCheckOverdue" ? "Next check overdue" :
      job.status === "stopped" ? "Stopped" : "Failed";
    events.push([name + " · last success", reading(job.last_success)],
      [name + " · last attempt", reading(job.last_attempt)]);
    return {
      target: "jobs", impact: "Job delay", signal: name.charAt(0).toUpperCase() + name.slice(1) + " · " + reason, tone: "bad", events,
      detail: "Work may be delayed on this server. " + (job.backlog == null ? "Backlog unknown." : job.backlog + " waiting."),
      next: "Inspect the job and its owner. Check whether a run is still in progress before retrying.",
      verify: "Confirm a newer successful run and check that the backlog clears.",
    };
  }
  const slow = w.affected.find(row => row.requests > 0 && row.complete);
  const pressure = (["red", "amber"].includes(w.dbTone) && w.latency !== "red") ? "database"
    : ["red", "amber"].includes(w.latency) ? "api" : undefined;
  if (!issue && w.live && (pressure || slow) && w.banner.tone !== "red") {
    const db = pressure === "database";
    const guide = diagnosis(db ? "database" : "api", w);
    const metric = db ? "Database" : "API p95";
    const warn = db ? w.th.db_latency_ms.warn : w.th.api_p95_ms.warn;
    const limit = db ? w.frame.limits?.db_latency_ms ?? w.th.db_latency_ms.crit : w.limit;
    const signal = slow ? (names[slow.key] || "Dealer workflow") + " · " + ms(slow.p95_ms)
      : metric + " · " + (w.frame.api?.isolated_slow && !db ? "Isolated delay" : "Check latency");
    const context = slow ? slow.server_errors + " errors in " + slow.requests + " requests over 15 minutes. " : "";
    return { target: slow ? undefined : db ? "database" : "latency", impact: slow?.server_errors ? "Request failures" : "Performance", signal, tone: w.dbTone === "red" || w.latency === "red" || !!slow?.server_errors ? "bad" : "unknown",
      events, detail: context + guide.evidence,
      next: guide.next, verify: metric + " · warning " + ms(warn) + " · critical " + ms(limit) +
        (w.thresholdsFallback ? " (fallback limits). " : ". ") + guide.verify };
  }
  const service = issue?.service ?? (w.banner.target.startsWith("node:") ? w.banner.target.slice(5) : "api");
  const guidance = diagnosis(service, w);
  const signal = w.banner.title;
  const tone = !w.live ? "unknown" : w.banner.tone === "red" ? "bad" : w.banner.tone === "green" ? "ok" : "unknown";
  if (issue && isWebRecovery(service) && w.banner.target === "incident")
    return { impact: service === "backup_web" ? "Recovery copy" : "Restore test", signal, tone, events,
      detail: guidance.evidence, next: guidance.next, verify: guidance.verify };
  if (issue && !related) return {
    impact: "Remote incident", signal, tone, events, detail: "A different instance reported this incident. The check runs on the serving instance.",
    next: "Open the incident and compare its server with current readings.",
    verify: "Confirm recovery on the affected server or its replacement.",
  };
  if (w.live && !issue && !w.banner.target.startsWith("node:")) return {
    impact: tone === "ok" ? "Monitored" : "Check due", signal, tone, events, detail: w.banner.detail,
    next: "Inspect the highlighted reading or run a separate readiness check.",
    verify: "Compare the next complete observation with the service limits.",
  };
  const impact = !w.live ? "Monitoring gap" : service.startsWith("backup") ? "Recovery risk" :
    service === "api" && f.api?.errors ? "Request failures" : "Service risk";
  return { impact, signal, tone, events, detail: guidance.evidence, next: guidance.next, verify: guidance.verify };
}
