/**
 * What an incident means, the evidence behind it and what to do, from the report of the server that raised it.
 * Pure, so the wording is tested without rendering. Keep the steps in line with runbooks.ts and the Operations
 * Centre document's symptom checks in section 8.
 */
import { limitsOf, formatClock, formatDateTime, formatMs, formatNumber, formatSpan, parseTime, serviceName, type Issue } from "../model";
import type { Identity, Instance, Snapshot } from "../types";

export type Explanation = {
  /** One or two sentences: what is wrong and what it affects. */
  meaning: string;
  /** Facts from the servers' reports. */
  evidence: string[];
  /** What to do, in order. */
  steps: string[];
  /** The console view that shows the problem, and its label. */
  view?: { id: string; label: string };
  /** The server that raised it has stopped reporting, so it can be retired here (closing all it raised). */
  retirable: boolean;
};

const JOB_NAMES: Record<string, string> = { trash_retention: "Trash clean-up", cover_expiry: "Cover expiry", outcome_expiry: "Automatic closing of cars", weekly_summary: "Weekly summaries", scan_link_purge: "Scan link clean-up", notify_outbox: "Notices to dealers", access_request_retention: "Access request clean-up", system_log_writer: "System log writer", system_log_prune: "System log clean-up", audit_event_retry: "Audit event retry" };
const LOGS = "the hosting dashboard (Railway: API service, then Logs)";

function serverLabel(id: string | null | undefined, who?: Identity): string {
  if (!id) return "an unknown server";
  return "server " + id.slice(0, 6) + (who ? " on " + who.host + " (process " + who.pid + ")" : "");
}

/** The server this page is talking to, and the one that raised the incident (its last report). */
function context(issue: Issue, data: Snapshot | null) {
  const instances: Instance[] = data?.shared?.instances ?? [];
  const current = data?.instance;
  const live = !issue.instance || issue.instance === current?.id;
  const raiser = instances.find((i) => i.id === issue.instance);
  const report: Partial<Snapshot> | null | undefined = live ? data : raiser?.snapshot;
  const gone = !live && (!raiser || raiser.stale);
  return { current, raiser, report, live, gone, who: report?.instance as Identity | undefined };
}

function heartbeat(issue: Issue, data: Snapshot | null, nowMs: number | null): Explanation {
  const { current, raiser, who, gone } = context(issue, data);
  const last = parseTime(raiser?.observed_at);
  const started = parseTime(who?.started_at);
  const currentStarted = parseTime(current?.started_at);
  const stopped = "server " + (issue.instance ?? "").slice(0, 6);
  const serving = "server " + (current?.id ?? "").slice(0, 6);
  const evidence = [
    "Stopped (not running): " + serverLabel(issue.instance, who) + (started != null ? ", started " + formatDateTime(started) : "") + ".",
    last != null
      ? "Its last report: " + formatDateTime(last) + (nowMs != null ? ", " + formatSpan(last, nowMs) + " ago" : "") + "."
      : "Its last report has already been removed.",
    "Running and serving the app: " + serverLabel(current?.id, current) + (currentStarted != null ? ", started " + formatDateTime(currentStarted) : "") + ". Not affected.",
  ];
  if (!who) evidence.push("The stopped server ran an older version that did not report its machine, so it was not cleared automatically.");
  if (last != null && currentStarted != null && currentStarted > last)
    evidence.push(serving + " started after " + stopped + " went quiet: it most likely replaced it (a restart).");
  return {
    meaning:
      stopped + " is no longer running: it stopped reporting" + (last != null ? " at " + formatClock(last) : "") + ". " +
      "The app is being served by " + serving + ", which is working. This entry is only the leftover record of the " +
      "stopped server.",
    evidence,
    steps: [
      "Restarted, or replaced by a release (Infrastructure, releases)? Press \"Retire " + stopped + "\". It only removes the " +
        "leftover record and closes what it raised; it does not stop, restart or change " + serving + " or any running server.",
      "Not restarted by anyone? It crashed or hung. Open " + LOGS + " at the time of its last report and look for the error or an out-of-memory stop.",
      "Several servers stopping the same way: restart the API service, raise it as P1 and keep the logs.",
      "A restarted server on the same machine retires the one it replaced by itself; this only stays open when it could not tell.",
    ],
    view: { id: "infrastructure", label: "Open Infrastructure" },
    retirable: gone,
  };
}

function api(report: Partial<Snapshot> | null | undefined, label: string): Pick<Explanation, "meaning" | "evidence" | "steps" | "view"> {
  const a = report?.api;
  const evidence: string[] = [];
  if (a) {
    evidence.push(
      label + ", last minute: " + formatNumber(a.requests) + " requests, " + formatNumber(a.errors) +
        " failed with a server error, slowest 5% took " + formatMs(a.p95_ms) + " (limit " + limitsOf(report).apiMs + " ms).",
    );
  }
  const rows = report?.endpoints ?? [];
  const failing = rows.filter((r) => r.server_errors > 0).sort((x, y) => y.server_errors - x.server_errors).slice(0, 3);
  const slow = rows.filter((r) => (r.p95_ms ?? 0) > limitsOf(report).apiMs).sort((x, y) => (y.p95_ms ?? 0) - (x.p95_ms ?? 0)).slice(0, 3);
  for (const r of failing) {
    const at = parseTime(r.last_server_error);
    evidence.push(r.key + ": " + r.server_errors + " of " + r.requests + " failed" + (at != null ? ", last at " + formatDateTime(at) : "") + ".");
  }
  for (const r of slow) if (!failing.includes(r)) evidence.push(r.key + ": slowest 5% of " + r.requests + " requests took " + formatMs(r.p95_ms) + ".");
  if (a && !a.errors && (a.p95_ms == null || a.p95_ms <= limitsOf(report).apiMs))
    evidence.push("Nothing failed or was slow in the last minute. It closes on the next healthy minute with traffic.");
  return {
    meaning:
      "Requests to the API failed with a server error (5xx), or the slowest 5% took longer than " + limitsOf(report).apiMs +
      " ms. Users see errors or a slow app on the routes listed.",
    evidence,
    steps: [
      "Endpoints view: the route with the most server errors, and the minute it started.",
      "A release just before that minute (Infrastructure, releases) is the likely cause: roll it back from the hosting dashboard.",
      "A route that calls an outside provider failing together with it (Topology & flows): follow the provider outage runbook.",
      "One route slow: Database view, for long queries and waiting locks.",
      "The error behind each failed request is in " + LOGS + ".",
    ],
    view: { id: "endpoints", label: "Open Endpoints" },
  };
}

function database(issue: Issue, report: Partial<Snapshot> | null | undefined, label: string) {
  const d = report?.database;
  const failed = issue.title === "The database is not responding";
  const used = d?.pool_size != null && d.pool_idle != null ? d.pool_size - d.pool_idle : null;
  const evidence = [
    label + ": " + (d?.status === "failed" ? "the last test query got no answer (deadline " + (d.probe_timeout_seconds ?? 3) + " seconds)" : "test query answered in " + formatMs(d?.latency_ms) + " (limit " + limitsOf(report).databaseMs + " ms)") + ".",
  ];
  if (used != null && d?.pool_max) evidence.push("Connections from this server: " + used + " of " + d.pool_max + " in use.");
  return {
    meaning: failed
      ? "The server could not reach the main database. Anything that reads or saves data fails until it answers."
      : "The main database is answering slowly. Every page that reads or saves data is slower.",
    evidence,
    steps: [
      "Database view: connections against the maximum, waiting locks and the longest queries.",
      "Connections exhausted: cancel the longest idle-in-transaction sessions.",
      "Check the database provider's status page (Neon).",
      "Once the database answers again, restart the API service if errors continue.",
      "Record the cause on the incident.",
    ],
    view: { id: "database", label: "Open Database" },
  };
}

function jobs(report: Partial<Snapshot> | null | undefined, label: string) {
  const failed = (report?.jobs ?? []).filter((j) => j.status === "failed" || j.health === "failed" || j.last_error);
  return {
    meaning:
      "Background jobs (trash clean-up) run inside the API server. A task crashed, a check failed, or its schedule is overdue.",
    evidence: failed.length
      ? failed.map((j) => label + ": " + (JOB_NAMES[j.id] ?? j.id) +
          (j.status === "failed" ? " stopped with " : ": ") +
          (j.health_error ?? j.last_error ?? j.error ?? "an error") + ".")
      : [label + ": no job is failing in its latest report."],
    steps: [
      "Find the error in " + LOGS + ": search for the job's name.",
      "Fix its cause if it is data or configuration.",
      "Restart the API service (Railway: API service, then Restart). The job starts again with the server.",
      "A failed trash sweep retries on its next daily run. Recovery requires a healthy scheduler reading, not merely a running task.",
    ],
    view: { id: "performance", label: "Open Performance" },
  };
}

/** Raised from measured numbers (pool, disk, certificates, providers' calls): the incident's own message is the
 * evidence, since it names the figures and the limit. */
function measured(issue: Issue, label: string, meaning: string, steps: string[], view?: { id: string; label: string }) {
  return { meaning, evidence: [label + ": " + issue.message + "."], steps, view };
}

function provider(issue: Issue, report: Partial<Snapshot> | null | undefined, label: string) {
  const svc = report?.services?.find((s) => s.id === issue.service);
  const name = serviceName(issue.service);
  if (/calls failed/.test(issue.message))
    return measured(issue, label, name + ": too many of the app's calls to it failed (server errors, no answer, or " +
      "refusals). Features that depend on it fail or wait; a 'not found' answer is not counted.", [
      "Topology & flows: which provider, and whether it is errors or timeouts.",
      "Check that provider's status page; contact them and record their reference.",
      "Refusals (401/403) usually mean an expired or wrong API key: check the key in the hosting settings.",
      "Failed paid lookups are not charged. If it lasts, tell dealers through the status banner.",
    ], { id: "topology", label: "Open Topology & flows" });
  return {
    meaning: name + "'s health check did not answer, or answered with an error. Features that depend on it fail or wait.",
    evidence: [label + ": " + (svc?.latency_ms != null ? "answered in " + formatMs(svc.latency_ms) : "no answer") + (svc?.source ? " (" + svc.source + ")" : "") + "."],
    steps: [
      "Topology & flows: confirm which provider and how many calls fail.",
      "Check that provider's status page; contact them and record their reference.",
      "Failed paid lookups are not charged.",
      "If it lasts, tell dealers through the status banner.",
    ],
    view: { id: "topology", label: "Open Topology & flows" },
  };
}

export function explainIssue(issue: Issue, data: Snapshot | null, nowMs: number | null): Explanation {
  if (issue.service === "heartbeat") return heartbeat(issue, data, nowMs);
  const { report, who, gone, raiser, live } = context(issue, data);
  const label = live ? "Serving server" : serverLabel(issue.instance, who);
  if (issue.jobId || issue.jobState === "historical") {
    const previous = issue.jobState === "historical";
    const job = (previous ? data : report)?.jobs?.find(j => j.id === issue.jobId);
    const scope = previous ? "Current API server" : label;
    const billing = issue.jobId === "billing";
    const pending = previous || issue.jobState === "pending";
    return {
      meaning: previous ? "The server that reported this failure has stopped. Its last error is historical."
        : pending ? "Recovery needs two consecutive healthy readings for this job."
        : billing ? "The billing sync failed. Check whether charges are waiting to reach Lago."
        : "This job failed or missed its scheduled run.",
      evidence: [issue.message, scope + " · " + (job?.health ?? "No current result"),
        "Last success · " + formatDateTime(parseTime(job?.last_success)),
        "Next scheduled check · " + formatDateTime(parseTime(job?.next_run))],
      steps: pending ? [
        "Check the latest run for this job. An unknown result keeps the incident open.",
        previous ? "Confirm which server replaced it. Only retire an old server after checking all its open incidents."
          : "Refresh after the next reading. A successful run and two healthy readings confirm recovery.",
      ] : billing ? [
        "Check pending and rejected charges in the Billing NOC and compare the last sync with the API logs.",
        "For a 404, verify the Lago API address and requested record. Check the next sync before retrying any charges.",
      ] : ["Check the job name and last error in the API logs.", "Verify the next successful run before retrying work."],
      view: { id: "performance", label: "Open Performance" },
      retirable: gone,
    };
  }
  const body =
    issue.service === "api" ? api(report, label)
      : issue.service === "database" ? database(issue, report, label)
        : issue.service === "database_tls" ? measured(issue, label, "The actual client transport failed encryption or certificate/hostname verification. PostgreSQL-side TLS alone does not establish client security.", [
            "Inspect Encryption & backups for the client transport reading.",
            "Check APP_ENV and the verify-full database connection settings without disclosing the DSN.",
            "Do not weaken TLS verification to clear the alert.",
          ], { id: "protection", label: "Open Encryption & backups" })
        : issue.service === "background_jobs" ? jobs(report, label)
          : issue.service === "database_pool" ? measured(issue, label, "This server is using almost all its database " +
            "connections. New requests wait for one, so the app slows down and then fails.", [
            "Database view: the longest-running queries and connections idle in a transaction.",
            "Cancel a runaway query, or restart the API service if connections don't come back.",
            "If traffic simply grew, raise the pool size (DB_POOL_SIZE) within the database's connection limit.",
          ], { id: "database", label: "Open Database" })
            : issue.service === "disk" ? measured(issue, label, "The server's disk is nearly full. Writing files, " +
              "logs or uploads will start to fail.", [
              "Infrastructure view: which server.",
              "Clear old temporary files and logs, or give the service a larger volume in the hosting settings.",
            ], { id: "infrastructure", label: "Open Infrastructure" })
              : issue.service === "capacity" ? measured(issue, label, "Fewer API servers are reporting than " +
                "expected (OPS_EXPECTED_INSTANCES). The remaining ones carry all the traffic and there is less to fall back on.", [
                "Infrastructure view: which servers stopped and when.",
                "Check the hosting dashboard (Railway) for crashed or stopped replicas and start them again.",
                "A server that was removed on purpose: lower OPS_EXPECTED_INSTANCES, then retire it here.",
              ], { id: "infrastructure", label: "Open Infrastructure" })
              : issue.service === "certificates" ? measured(issue, label, "A security certificate is close to expiry. " +
                "When it expires, browsers and the apps refuse to connect.", [
                "Encryption & backups view: which host and how many days are left.",
                "Check automatic renewal at Cloudflare; renew it, then confirm the new date here.",
              ], { id: "protection", label: "Open Encryption & backups" })
                : provider(issue, report, label);
  if (!gone) return { ...body, retirable: false };
  // Raised by a server that has stopped: what the server running now sees decides whether it is still real.
  const last = parseTime(raiser?.observed_at);
  const stillSeen = (data?.incidents ?? []).some((o) => o.service === issue.service);
  const stopped = "server " + (issue.instance ?? "").slice(0, 6);
  const serving = "server " + (data?.instance?.id ?? "").slice(0, 6);
  return {
    ...body,
    meaning: "Raised by " + stopped + ", which is no longer running. " +
      (stillSeen ? serving + ", which serves the app now, sees the same problem: it is real." :
        serving + ", which serves the app now, does not see this problem: it is a leftover record.") + " " + body.meaning,
    evidence: [
      "Raised by " + serverLabel(issue.instance, who) + ", which stopped reporting" + (last != null ? " at " + formatDateTime(last) : "") + ". The figures below are its last ones.",
      ...body.evidence,
    ],
    steps: stillSeen
      ? ["Work on the copy raised by " + serving + " (listed separately). Press \"Retire " + stopped + "\" to clear this leftover.", ...body.steps]
      : ["Nothing to fix. Press \"Retire " + stopped + "\" to clear this leftover. It does not touch " + serving + " or any running server."],
    retirable: true,
  };
}
