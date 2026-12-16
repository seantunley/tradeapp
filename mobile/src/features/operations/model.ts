/**
 * Turns the raw operations snapshot into what the screen says: one headline, a list of problems, four vital
 * signs. Pure functions, so the wording and thresholds are tested without rendering anything.
 */
import { sastParts } from "@/src/utils/sast";
import type { Deployments, HistoryPoint, Snapshot, StoredIncident } from "./types";

/** ok = working, warn = working but outside its limit, down = failing, none = nothing is measuring it. */
export type Level = "ok" | "warn" | "down" | "none";

/** The limits the server uses to raise an incident (backend/routes/operations.py, collect()). */
export const LIMITS = { apiMs: 800, databaseMs: 500, poolPercent: 90 };

/** The critical levels the server is using (its shared thresholds), or the defaults until a snapshot says. */
export function limitsOf(data: Pick<Snapshot, "limits"> | null | undefined) {
  return { ...LIMITS, apiMs: data?.limits?.api_p95_ms ?? LIMITS.apiMs, databaseMs: data?.limits?.db_latency_ms ?? LIMITS.databaseMs };
}

const OK = new Set(["healthy", "available", "running", "ready", "reporting"]);
const WARN = new Set(["degraded", "stale"]);
const DOWN = new Set(["failed", "unavailable", "error"]);

export function levelOf(status: string | null | undefined): Level {
  const s = (status ?? "").toLowerCase();
  if (OK.has(s)) return "ok";
  if (WARN.has(s)) return "warn";
  if (DOWN.has(s)) return "down";
  return "none";
}

const SERVICE_NAMES: Record<string, string> = {
  api: "API",
  ai: "AI",
  heartbeat: "Server instance",
  external_readiness: "Site availability",
  probe_configuration: "Health check settings",
  database_pool: "Database connections",
  database_tls: "Database TLS",
  disk: "Server disk",
  certificates: "Certificates",
  vehicle_reports: "Vehicle data providers",
  email: "E-mail",
  push: "Push notifications",
  background_jobs: "Background jobs",
  capacity: "Server capacity",
};

export function serviceName(id: string): string {
  if (id.startsWith("job:")) return "Background jobs";
  if (SERVICE_NAMES[id]) return SERVICE_NAMES[id];
  if (id.startsWith("provider:")) return id.slice("provider:".length);  // one outside provider, e.g. Kredo
  const words = id.replace(/_/g, " ").trim();
  return words ? words[0].toUpperCase() + words.slice(1) : "Unknown";
}

// ---------- Formatting ----------

const DASH = "—";

export function formatNumber(n: number | null | undefined, decimals = 0): string {
  if (n == null || !Number.isFinite(n)) return DASH;
  return n.toLocaleString("en-ZA", { minimumFractionDigits: decimals, maximumFractionDigits: decimals });
}

/** Milliseconds, without false precision: 4,3 ms, 162 ms, 1 285 ms. */
export function formatMs(n: number | null | undefined): string {
  if (n == null || !Number.isFinite(n)) return DASH;
  if (n > 0 && n < 0.1) return "under 0,1 ms";
  return formatNumber(n, n < 10 ? 1 : 0) + " ms";
}

export function formatBytes(n: number | null | undefined): string {
  if (n == null || !Number.isFinite(n)) return DASH;
  if (n >= 1024 ** 3) return formatNumber(n / 1024 ** 3, 2) + " GB";
  if (n >= 1024 ** 2) return formatNumber(n / 1024 ** 2, 1) + " MB";
  return formatNumber(n / 1024, 0) + " KB";
}

export function formatPercent(n: number | null | undefined, decimals = 1): string {
  return n == null || !Number.isFinite(n) ? DASH : formatNumber(n, decimals) + "%";
}

export function formatClock(ms: number | null | undefined, seconds = false): string {
  if (ms == null || !Number.isFinite(ms)) return DASH;
  const d = sastParts(new Date(ms)); // SAST (#671)
  const two = (v: number) => String(v).padStart(2, "0");
  return two(d.hours) + ":" + two(d.minutes) + (seconds ? ":" + two(d.seconds) : "");
}

export function formatDateTime(ms: number | null | undefined): string {
  if (ms == null || !Number.isFinite(ms)) return DASH;
  const d = sastParts(new Date(ms)); // SAST (#671)
  const months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  return d.day + " " + months[d.month] + ", " + formatClock(ms);
}

/** "12 s", "4 min", "2 h", "3 d": how long between two moments. */
export function formatSpan(fromMs: number, toMs: number): string {
  const s = Math.max(0, Math.round((toMs - fromMs) / 1000));
  if (s < 60) return s + " s";
  if (s < 3600) return Math.floor(s / 60) + " min";
  if (s < 86400) return Math.floor(s / 3600) + " h";
  return Math.floor(s / 86400) + " d";
}

export function parseTime(iso: string | null | undefined): number | null {
  if (!iso) return null;
  const t = Date.parse(iso);
  return Number.isFinite(t) ? t : null;
}

// ---------- Problems ----------

export type Issue = {
  jobId?: string;
  jobState?: "active" | "pending" | "historical" | "resolved";
  key: string;
  service: string;
  title: string;
  /** The server's own message, with the figures ("6 of 40 calls failed..."). */
  message: string;
  severity: string;
  openedAt: number | null;
  /** Set when the incident is stored, which is what makes it possible to acknowledge or close it. */
  incidentId: string | null;
  /** The server instance that raised it (for a heartbeat: the one that stopped). */
  instance: string | null;
  acknowledged: boolean;
  /** Who acknowledged it and what they said they are doing. */
  acknowledgedBy: string | null;
  acknowledgedNote: string | null;
  /** Whether the on-call alert went out. null when alerts do not apply (the incident is not stored). */
  alert: "sent" | "retrying" | "not sent" | "failed" | null;
  /** Its server shut down or was replaced; the replacement adopts it or confirms recovery. */
  handedOver: boolean;
  /** Not seen since this time; recovery not yet confirmed. */
  unconfirmedSince: number | null;
};

/** Says what is wrong in plain words; the server's own message is the fallback. */
export function issueTitle(service: string, message: string): string {
  const name = serviceName(service);
  switch (message) {
    case "Database probe failed":
      return "The database is not responding";
    case "Database response exceeds 500 ms":
      return "The database is responding slowly";
    case "Server errors or elevated latency in local sample window":
      return "Requests are failing or slow";
    case "Configured service probe failed":
      return service === "background_jobs" ? "A background job has crashed" : name + " health check is failing";
    case "Instance heartbeat stale":
      return "A server instance has stopped reporting";
    case "External readiness failed":
      return "The site is not reachable from outside";
    case "Its configured health check failed":
      return name + " health check is failing";
  }
  // core/ops_alerts.py messages: the figures stay in the explanation's evidence; the title says what is wrong.
  if (service === "database") return message.startsWith("The database did not answer")
    ? "The database is not responding" : "The database is responding slowly";
  if (service === "api" && message.startsWith("In the last minute")) return "Requests are failing or slow";
  if (service === "database_tls") return "Database client TLS verification failed";
  if (service === "background_jobs" && message.startsWith("Stopped with an error")) return "A background job has crashed";
  if (service === "background_jobs" && message.startsWith("Worker failed")) return "A background job needs attention";
  if (/calls failed in 5 minutes/.test(message)) return name + ": calls are failing";
  if (service === "database_pool") return "Database connections are nearly all in use";
  if (service === "disk") return "The server's disk is nearly full";
  if (service === "certificates") return message.startsWith("Certificate failed validation")
    ? "A certificate is not valid" : "A certificate is about to expire";
  if (service === "capacity") return "Fewer servers are running than expected";
  if (message.startsWith("External readiness failed")) return "The site is not reachable from outside";
  return message;
}

export function incidentAge(opened: number | null, observed?: string | null): string {
  const end = parseTime(observed);
  return opened != null && Number.isFinite(opened) && end != null && end >= opened ? formatSpan(opened, end) : DASH;
}

function jobDetails(i: StoredIncident, data?: Snapshot) {
  const legacy = i.service === "background_jobs";
  const jobId = i.service.startsWith("job:") ? i.service.slice(4)
    : legacy ? /^Worker failed or last check incomplete: ([\w-]+) \([^()]+\)$/.exec(i.message)?.[1] : undefined;
  if (!jobId && !legacy) return {};
  const name = jobId === "billing" ? "Billing sync" : jobId ? serviceName(jobId) : "Background jobs";
  const local = i.instance === data?.instance?.id;
  const peer = data?.shared?.instances.find(row => row.id === i.instance && !row.stale);
  const reading = local ? data?.jobs : peer?.snapshot?.jobs;
  const job = reading?.find(j => j.id === jobId);
  const failed = job && (job.health === "failed" || job.status === "failed" || job.last_error);
  const pending = i.unconfirmed_since || (jobId && reading && !failed);
  const jobState: Issue["jobState"] = i.resolved_at ? "resolved" : i.handed_over_at ? "historical"
    : failed ? "active" : pending ? "pending" : "active";
  const last = parseTime(i.last_seen);
  const previous = "Last failure" + (last == null ? "" : " " + formatDateTime(last) + " SAST") + " · " + i.message;
  const titles = {
    active: name + " failed",
    pending: name + " · recovery unconfirmed",
    historical: name + " · previous server",
    resolved: name + " · resolved",
  };
  const message = jobState === "historical" ? "Server stopped. Awaiting replacement checks. " + previous
    : jobState === "pending" ? (job?.health === "healthy" ? "Healthy reading. Awaiting confirmation. " : "Waiting for a job result. ") + previous
    : jobState === "resolved" ? previous : job?.health_error || job?.last_error || job?.error || i.message;
  return { service: "background_jobs", jobId, jobState, title: titles[jobState], message };
}

export function fromStored(i: StoredIncident, data?: Snapshot): Issue {
  const previous = i.service === "api" && i.handed_over_at && !i.resolved_at;
  const last = parseTime(i.last_seen);
  return {
    key: i.id,
    service: i.service,
    title: previous ? "API · previous server" : issueTitle(i.service, i.message),
    message: previous ? "Last observed" + (last == null ? "" : " " + formatDateTime(last) + " SAST") +
      " · " + i.message.replace(/^In the last minute[, ]*/i, "") : i.message,
    severity: i.severity,
    openedAt: parseTime(i.opened_at),
    incidentId: i.id,
    instance: i.instance ?? null,
    acknowledged: !!i.acknowledged_at,
    acknowledgedBy: i.acknowledged_by ?? null,
    acknowledgedNote: i.acknowledged_note ?? null,
    alert: i.alert_failed ? "failed" : i.notified_at ? "sent" : i.last_attempt ? "retrying" : "not sent",
    handedOver: !!i.handed_over_at,
    unconfirmedSince: parseTime(i.unconfirmed_since),
    ...jobDetails(i, data),
  };
}

/**
 * Everything currently wrong, each problem once. The server reports a problem twice when the incident store is
 * on: as a live observation and as a stored incident. The stored one wins, because it can be acknowledged.
 */
export function currentIssues(data: Snapshot | null): Issue[] {
  if (!data) return [];
  const stored = (data.shared?.incidents ?? []).filter((i) => !i.resolved_at);
  const claimed = new Set<string>();
  const issues: Issue[] = stored.map(i => fromStored(i, data));
  data.incidents.forEach((o, index) => {
    const match = stored.find((i) => !claimed.has(i.id) && i.service === o.service &&
      !(i.service === "api" && i.handed_over_at) &&
      (o.service.startsWith("job:") ? i.instance === data.instance?.id && !i.handed_over_at : i.message === o.message));
    if (match) {
      claimed.add(match.id);
      return;
    }
    issues.push({
      key: "live-" + o.service + "-" + index,
      service: o.service,
      title: issueTitle(o.service, o.message),
      message: o.message,
      severity: o.severity,
      openedAt: null,
      incidentId: null,
      instance: data.instance?.id ?? null,
      acknowledged: false,
      acknowledgedBy: null,
      acknowledgedNote: null,
      alert: null,
      handedOver: false,
      unconfirmedSince: null,
      ...jobDetails({ ...o, id: "", instance: data.instance?.id, acknowledged_at: null, resolved_at: null }, data),
    });
  });
  return issues.sort((a, b) => a.severity.localeCompare(b.severity) ||
    Number(awaitingConfirmation(a)) - Number(awaitingConfirmation(b)) || (b.openedAt ?? Infinity) - (a.openedAt ?? Infinity));
}

export const awaitingConfirmation = (i: Issue) => (i.service === "api" && i.handedOver) || i.jobState === "historical" || i.jobState === "pending";

/** Stored totals may be larger than the capped snapshot. Live observations are
 * shown separately when there is no way to match them to a missing row. */
export function issueCount(data: Snapshot | null, issues: Issue[]): number {
  const total = data?.shared?.open_total ?? 0;
  const stored = issues.filter(i => i.incidentId).length;
  return total > stored ? total : issues.length;
}

export function resolvedIncidents(data: Snapshot | null): StoredIncident[] {
  return (data?.shared?.incidents ?? []).filter((i) => !!i.resolved_at);
}

// ---------- Services ----------

export type ServiceRow = { id: string; name: string; level: Level; detail: string };

/** Services something is actually checking, and the names of those nothing checks. */
export function serviceGroups(data: Snapshot | null): { monitored: ServiceRow[]; unmonitored: string[] } {
  const monitored: ServiceRow[] = [];
  const unmonitored: string[] = [];
  for (const s of data?.services ?? []) {
    // Background jobs have their own list (Performance); as a "service" they only ever read failed or unknown.
    if (s.id === "background_jobs" && levelOf(s.status) === "none") continue;
    const level = levelOf(s.status);
    if (level === "none") {
      unmonitored.push(serviceName(s.id));
      continue;
    }
    const checked = s.source === "configured HTTPS probe";
    const detail = checked
      ? s.latency_ms != null
        ? "Health check answered in " + formatMs(s.latency_ms)
        : "Health check did not answer"
      : s.id === "api"
        ? "Measured from live requests" + (s.note ? " (" + s.note + ")" : "")
        : s.id === "database"
          ? (s.source ?? "Last database probe")
          : (s.source ?? "");
    monitored.push({ id: s.id, name: serviceName(s.id), level, detail });
  }
  const rank: Record<Level, number> = { down: 0, warn: 1, ok: 2, none: 3 };
  monitored.sort((a, b) => rank[a.level] - rank[b.level]);
  return { monitored, unmonitored };
}

// ---------- Vital signs ----------

export type Vital = { key: string; label: string; value: string; note: string; level: Level; trend: number[] };

/** The history of whichever instance reported most recently, oldest first. */
export function latestInstancePoints(history: HistoryPoint[]): HistoryPoint[] {
  let latest: HistoryPoint | null = null;
  for (const p of history) {
    if (!latest || (parseTime(p.at) ?? 0) > (parseTime(latest.at) ?? 0)) latest = p;
  }
  if (!latest) return [];
  const id = latest.instance;
  return history
    .filter((p) => p.instance === id && parseTime(p.at) != null)
    .sort((a, b) => (parseTime(a.at) as number) - (parseTime(b.at) as number));
}

export function vitals(data: Snapshot | null, history: HistoryPoint[]): Vital[] {
  const points = latestInstancePoints(history).slice(-30);
  const trend = (key: "api_p95_ms" | "database_ms") =>
    points.map((p) => p[key]).filter((v): v is number => v != null && Number.isFinite(v));
  const limits = limitsOf(data);
  const api = data?.api;
  const db = data?.database;
  const apiSlow = api?.p95_ms != null && api.p95_ms > limits.apiMs;
  const dbDown = levelOf(db?.status) === "down";
  const dbSlow = db?.latency_ms != null && db.latency_ms > limits.databaseMs;
  const failedShare = api?.requests ? (100 * (api.errors ?? 0)) / api.requests : null;
  const used = db?.pool_size != null && db.pool_idle != null ? Math.max(0, db.pool_size - db.pool_idle) : null;
  const poolPercent = used != null && db?.pool_max ? (100 * used) / db.pool_max : null;
  const poolFull = poolPercent != null && poolPercent >= limits.poolPercent;
  return [
    {
      key: "api",
      label: "Response time",
      value: formatMs(api?.p95_ms),
      note:
        api?.p95_ms == null
          ? "No requests in the last minute"
          : apiSlow
            ? "Above the " + limits.apiMs + " ms limit"
            : "95% of requests are faster",
      level: api?.p95_ms == null ? "none" : apiSlow ? "warn" : "ok",
      trend: trend("api_p95_ms"),
    },
    {
      key: "errors",
      label: "Failed requests",
      value: api ? formatNumber(api.errors) : DASH,
      note: !api
        ? ""
        : api.requests === 0
          ? "No requests in the last minute"
          : api.errors
            ? formatPercent(failedShare) + " of " + formatNumber(api.requests) + " in the last minute"
            : "None of " + formatNumber(api.requests) + " in the last minute",
      level: !api || api.requests === 0 ? "none" : api.errors ? "warn" : "ok",
      trend: [],
    },
    {
      key: "database",
      label: "Database response",
      value: dbDown ? "No answer" : formatMs(db?.latency_ms),
      note: dbDown
        ? "The last check failed"
        : dbSlow
          ? "Above the " + limits.databaseMs + " ms limit"
          : db?.latency_ms == null
            ? ""
            : "Time to answer a test query",
      level: !db ? "none" : dbDown ? "down" : dbSlow ? "warn" : db.latency_ms == null ? "none" : "ok",
      trend: trend("database_ms"),
    },
    {
      key: "pool",
      label: "Database connections",
      value: used == null || !db?.pool_max ? DASH : used + " of " + db.pool_max,
      note: used == null ? "" : poolFull ? "Nearly all in use" : "In use right now",
      level: used == null ? "none" : poolFull ? "warn" : "ok",
      trend: [],
    },
  ];
}

// ---------- Headline ----------

export type Phase = "loading" | "live" | "stale" | "unreachable";

export type Headline = { level: Level; title: string; detail: string };

export function headline(phase: Phase, data: Snapshot | null, issues: Issue[]): Headline {
  if (phase === "unreachable" || (!data && phase !== "loading")) {
    return {
      level: "down",
      title: "Can't reach the server",
      detail: "The server did not answer. Use Refresh to check again.",
    };
  }
  if (!data) return { level: "none", title: "Checking systems", detail: "Waiting for the first reading." };
  const { monitored, unmonitored } = serviceGroups(data);
  const coverage =
    monitored.length +
    (monitored.length === 1 ? " service checked" : " services checked") +
    (unmonitored.length ? ", " + unmonitored.length + " not monitored" : "");
  const count = issueCount(data, issues);
  if (phase === "stale") return { level: "warn", title: "Current status unknown",
    detail: "Last reading " + formatClock(parseTime(data.observed_at), true) + " SAST · " + count + " problems last seen." };
  if (count) {
    if (count === issues.length && issues.every(awaitingConfirmation)) return {
      level: "warn", title: issues.some(i => i.service === "api") ? "Previous server · recovery unconfirmed" : "Waiting for job confirmation", detail: issues[0].title,
    };
    const open = issues.filter((i) => !i.acknowledged).length;
    return {
      level: issues.some((i) => i.severity <= "P1") ? "down" : "warn",
      title: count === 1 ? "1 problem needs attention" : count + " problems need attention",
      detail: open === 0 && count === issues.length ? "All acknowledged. " + coverage + "." : coverage + ".",
    };
  }
  if (data.database.tls?.status === "fail") return { level: "down", title: "Database TLS verification failed", detail: data.database.tls.detail };
  if (data.database.tls?.status === "not_measured") return { level: "warn", title: "Database TLS not verified", detail: coverage + ". Client transport is unknown." };
  if (["failed", "schema_outdated"].includes(data.shared_status)) {
    return { level: "warn", title: "Incident history unavailable", detail: "Only this server's current observations are available." };
  }
  const affected = data.workflows?.rows.filter(r => ["failed", "degraded"].includes(r.status)) ?? [];
  if (affected.length === 1) {
    const r = affected[0];
    const names:Record<string,string> = {sign_in:"Sign-in",home:"Home",get_cover:"Get Cover",photos:"Photo upload",trust_report:"Trust Report",give_cover:"Give Cover"};
    return {level:r.status==="failed"?"down":"warn", title:(names[r.key] ?? "Dealer workflow")+" needs attention",
      detail:r.server_errors+" of "+r.requests+" samples failed on this server. "+
        (r.p95_ms == null ? "Too few samples for p95." : "p95 "+formatMs(r.p95_ms)+(r.previous_ms!=null?" · previously "+formatMs(r.previous_ms):"")+".")};
  }
  if (affected.length) return {
    level: affected.some(r => r.status === "failed") ? "down" : "warn",
    title: affected.length + " dealer workflows need attention",
    detail: "Review the failures and response times below. These are measurements from this server.",
  };
  if (!monitored.length) return { level: "none", title: "No measurements yet", detail: coverage + "." };
  // Detail views deliberately omit the workflow payload. That is never evidence of recovery.
  if (!data.workflows?.rows.length) return {
    level: "none", title: "Service checks only · Workflows not assessed", detail: coverage + ".",
  };
  if (!data.workflows.rows.some(r => r.status === "healthy")) return {
    level: "none", title: "Waiting for more workflow samples", detail: coverage + ".",
  };
  return { level: "ok", title: "Everything checked is working", detail: coverage + "." };
}

// ---------- Deployments ----------

export function deploymentState(state: string): { level: Level; label: string } {
  const s = state.toUpperCase();
  if (s === "READY") return { level: "ok", label: "Live" };
  if (s === "ERROR") return { level: "down", label: "Failed" };
  if (s === "CANCELED") return { level: "none", label: "Cancelled" };
  if (s === "BUILDING" || s === "QUEUED" || s === "INITIALIZING") return { level: "none", label: "Building" };
  return { level: "none", label: "Unknown" };
}

export function deploymentsNote(d: Deployments | null): string {
  if (!d) return "The release list could not be loaded.";
  if (d.status === "not_configured") return "Release history is not connected for this environment.";
  if (d.status === "invalid_configuration") return "Release history is set up incorrectly on the server.";
  if (d.status === "unavailable") return "The hosting provider did not answer. Try again in a minute.";
  return "No releases yet.";
}
