import {
  currentIssues,
  awaitingConfirmation,
  formatClock,
  headline,
  levelOf,
  parseTime,
  type Issue,
  type Level,
  type Phase,
} from "../model";
import type { Snapshot } from "../types";
import { finishedRate } from "../noc/rate";
import type { Database, MeterRow, TopologyNode } from "../noc/types";
import type { Edge } from "../views/TopologyView";
import { levelFor, type Thresholds } from "../noc/thresholds";

export type Tone = "red" | "amber" | "green" | "blue" | "grey" | "white";
export const tone = (level: Level): Tone =>
  (({ down: "red", warn: "amber", ok: "green", none: "grey" }) as const)[level];
export const colour = (status?: string) => tone(levelOf(status));
export const nameOf = (t: Tone) =>
  ({ red: "Critical", amber: "Warning", green: "Normal", grey: "Unknown", blue: "Sampled", white: "Measured" })[
    t
  ];
export const count = (n?: number | null) =>
  n == null ? "—" : String(n).replace(/\B(?=(\d{3})+(?!\d))/g, "\u202f");
export const ms = (n?: number | null) =>
  n == null ? "—" : n >= 1000 ? Number((n / 1000).toFixed(2)) + " s" : Number(n.toFixed(1)) + " ms";
export const time = (value?: string | null) => formatClock(parseTime(value));
export type Target =
  | "incidents"
  | "topology"
  | "database"
  | "runbooks"
  | "thresholds"
  | "performance"
  | "endpoints"
  | "protection"
  | "infrastructure";
export const targets: Target[] = [
  "incidents",
  "topology",
  "database",
  "runbooks",
  "thresholds",
  "performance",
  "endpoints",
  "protection",
  "infrastructure",
];
export type Detail<T> = { data: T | null; failing: boolean; receivedAt: number | null };
export type Summary = Pick<
  Database,
  "connections" | "waiting_locks" | "cache_hit_ratio" | "deadlocks" | "size" | "complete" | "age_seconds"
>;

export function canAcknowledge(s: Snapshot | null, phase: Phase, held: boolean, id: string) {
  return (
    !!id &&
    !held &&
    phase === "live" &&
    s?.controls?.can_acknowledge === true &&
    s.shared_status === "available" &&
    !!s.shared?.incidents.some((i) => i.id === id && !i.resolved_at && !i.acknowledged_at)
  );
}

export function snapshotView(s: Snapshot | null, phase: Phase) {
  // Bound the native DOM payload. Never pass sessions, other servers' snapshots or query details.
  const issues = currentIssues(s),
    shared = s?.shared;
  const open = issues.filter((i) => i.incidentId);
  const graph = s?.topology;
  const topology = graph?.minutes === 5 && graph.instance && graph.instance === s?.instance?.id ? graph : null;
  const flags = s?.readiness_checks;
  const db = s?.database;
  return {
    phase,
    head: headline(phase, s, issues),
    issues,
    open: Math.max(shared?.open_total ?? 0, open.length),
    incidents: shared?.incidents ?? [],
    store: s?.shared_status,
    outbox: shared?.outbox,
    alerting: s?.alerting,
    operator: s?.controls?.can_acknowledge === true && s.shared_status === "available",
    at: s?.observed_at,
    instance: s?.instance?.id,
    region: s?.instance?.region || s?.deployment?.region,
    stage: flags?.stage,
    billing: flags?.billing,
    services: s?.services ?? [],
    jobs: s?.jobs ?? [],
    db: db && {
      status: db.status,
      latency_ms: db.latency_ms,
      tls: db.tls,
      measurement: db.measurement,
      poolBusy: db.pool_size != null && db.pool_idle != null ? db.pool_size - db.pool_idle : null,
      poolMax: db.pool_max,
      size: db.size_bytes,
    },
    workflows: s?.workflows,
    api: s?.api,
    signInTimings: s?.sign_in_timings,
    limits: s?.limits,
    topology,
  };
}
export type Frame = ReturnType<typeof snapshotView>;
export type Inputs = {
  frame: Frame;
  at: number | null;
  manual: boolean;
  held: boolean;
  db: Detail<Summary>;
  edge: Detail<Edge>;
  dbTrend: (number | null)[];
  th: Thresholds;
  thresholdsFallback: boolean;
  busy: boolean;
  requestDB: boolean;
};
export function wallDeadlines({ at, manual, db, edge }: Inputs) {
  const expires = (stamp: number | null, limit: number) =>
    stamp == null ? null : stamp + (manual ? 300000 : limit);
  return { main: expires(at, 30000), db: expires(db.receivedAt, 95000), edge: expires(edge.receivedAt, 95000) };
}
export function buildWall(input: Inputs, now: number) {
  const { frame: f, held, manual, db, edge, th } = input;
  const deadlines = wallDeadlines(input);
  const expired = (deadline: number | null) => deadline != null && now > deadline;
  const stale = f.phase === "stale" || f.phase === "unreachable" || expired(deadlines.main);
  const live = !held && !stale && f.phase === "live";
  const dbOld = db.failing || expired(deadlines.db);
  const edgeOld = edge.failing || expired(deadlines.edge);
  const t = f.topology,
    nodes = t?.nodes ?? [],
    flows = t?.flows ?? [],
    traffic = t?.traffic;
  const rows = f.workflows?.rows ?? [];
  const tasks = rows.slice().sort((a, b) => priority(a.status) - priority(b.status));
  const affected = tasks.filter((r) => ["failed", "degraded"].includes(r.status));
  const preferred = ["File storage SDK", "Kredo", "TransUnion", "CarTrust", "Postmark", "OutVIN", "Google (FCM)"];
  const order = (key: string) => (preferred.includes(key) ? preferred.indexOf(key) : preferred.length);
  const providers = flows
    .slice()
    .sort(
      (a, b) => priority(a.status) - priority(b.status) || order(a.key) - order(b.key) || b.requests - a.requests,
    );
  const lastSuccess = traffic?.provider_last_success ?? {};
  const inactive = [...new Set([...preferred, ...Object.keys(lastSuccess)])]
    .filter((key) => !flows.some((row) => row.key === key) && nodes.some((n) => n.providers?.includes(key)));
  const quiet = inactive.slice(0, Math.max(0, 6 - providers.length));
  const node = (id: string) => nodes.find((n) => n.id === id);
  const linked = (n?: TopologyNode) => flows.filter((r) => n?.providers?.includes(r.key));
  const stats = db.data,
    conn = stats?.connections;
  const used = conn && conn.max > 0 ? (100 * conn.total) / conn.max : null;
  const hit = stats?.cache_hit_ratio;
  const server = f.instance || "API";
  // The newest point is the minute still running. Drawn as a whole one it looks like a drop in traffic.
  const recorded = traffic?.series.api ?? [],
    series = recorded.slice(0, -1),
    pace = finishedRate(recorded.map((p) => p.requests), 5),
    n = traffic?.inbound.requests,
    e = traffic?.inbound.server_errors;
  const rt = f.api?.p95_ms,
    dbMs = f.db?.latency_ms;
  const limit = f.limits?.api_p95_ms ?? th.api_p95_ms.crit;
  const rate = n && e != null ? e / n : null;
  const risk = (key: string, v?: number | null): Tone => tone(levelFor(th, key, v));
  const latency: Tone = f.api?.isolated_slow ? "amber" : rt != null && rt >= limit ? "red" : risk("api_p95_ms", rt);
  const dbTone =
    f.db?.status === "failed"
      ? "red"
      : dbMs == null
        ? "grey"
        : dbMs >= (f.limits?.db_latency_ms ?? th.db_latency_ms.crit)
          ? "red"
          : risk("db_latency_ms", dbMs);
  const sameServer = (i: Issue) => !i.instance || i.instance === f.instance;
  const status = coverage(f, nodes);
  const active = f.issues.filter(i => !awaitingConfirmation(i));
  const main = active.find(i => i.incidentId) ?? active[0] ?? f.issues[0];
  const serviceProblems = nodes.filter((n) => ["degraded", "failed"].includes(n.status));
  const banner = summary(f, held, stale, manual, main, affected, serviceProblems, status);
  return {
    ...input,
    stale,
    live,
    dbOld,
    edgeOld,
    t,
    nodes,
    flows,
    traffic,
    rows,
    affected,
    providers,
    quiet,
    inactive,
    lastSuccess,
    node,
    linked,
    stats,
    conn,
    used,
    hit,
    server,
    series,
    pace,
    n,
    e,
    rt,
    dbMs,
    limit,
    rate,
    risk,
    latency,
    dbTone,
    sameServer,
    status,
    main,
    banner,
  };
}
export type Wall = ReturnType<typeof buildWall>;
function priority(status?: string) {
  return status === "failed" ? 0 : status === "degraded" ? 1 : status === "healthy" ? 2 : 3;
}
export const providerTitle = (key: string) =>
  key === "File storage SDK" ? "Cloudflare R2" : key === "Google (FCM)" ? "Push notifications" : key;
export const providerName = (r: MeterRow) => providerTitle(r.key);
export const nodeLabel = (node?: TopologyNode) => node?.latency_only ? "Slow" : node?.status || "unknown";
export const providerTone = (r: MeterRow) => (r.requests ? colour(r.status) : "grey");
export const providerLabel = (r: MeterRow) =>
  !r.requests ? "No calls" : ["degraded", "failed"].includes(r.status ?? "") && !(r.failures ?? r.server_errors) ? "Slow" : nameOf(providerTone(r));

export type Flag = { id: string; name: string; value: string; tone: Tone; detail: string };
export const jobFailed = (j: Frame["jobs"][number]) =>
  j.health === "failed" || j.status === "failed" || j.status === "stopped";
function coverage(f: Frame, nodes: TopologyNode[]): Flag[] {
  const services = (key: string) => nodes.find((n) => n.id === key) ?? f.services.find((n) => n.id === key);
  const jobs = services("background_jobs"),
    tls = f.db?.tls,
    backup = services("backups"),
    mail = services("email");
  const off = f.store === "not_configured",
    connected = f.store === "available",
    out = f.outbox;
  const delivery = connected && f.alerting?.webhook && !f.alerting.preview;
  const jobTone = f.jobs.some(jobFailed) ? "red" : colour(jobs?.status);
  const known = !!f.at;
  return [
    {
      id: "jobs",
      name: "Background jobs",
      value: jobTone === "green" ? "Reporting" : nameOf(jobTone),
      tone: jobTone,
      detail: jobs?.source || "Scheduler outcomes on this server.",
    },
    {
      id: "tls",
      name: "Database TLS",
      value:
        tls?.status === "ok"
          ? "Verified"
          : tls?.status === "fail"
            ? "Failed"
            : tls?.status === "not_required"
              ? "Not required"
              : "Not probed",
      tone: tls?.status === "ok" ? "green" : tls?.status === "fail" ? "red" : "grey",
      detail: tls?.detail || "No current database transport reading.",
    },
    {
      id: "store",
      name: "Ops history",
      value: connected ? "Recording" : off ? "Paused" : known ? "Unavailable" : "Unknown",
      tone: connected ? "green" : off || !known ? "grey" : "amber",
      detail: connected
        ? "The Operations store is available. Its incident history is separate from vehicle and dealership data."
        : off
          ? "Shared incident history, alerts and acknowledgements are off. Current observations are still available."
          : "No current reading from the Operations store.",
    },
    {
      id: "alert",
      name: "Alert delivery",
      value: out?.dead
        ? count(out.dead) + " failed"
        : out?.pending
          ? count(out.pending) + " pending"
          : f.alerting?.preview
            ? "Preview"
            : delivery && out
              ? "No backlog"
              : off || f.alerting?.webhook === false
                ? "Off"
                : "Unknown",
      tone: out?.dead ? "red" : out?.pending ? "amber" : delivery && out ? "green" : "grey",
      detail: out
        ? count(out.pending) +
          " queued · " +
          count(out.dead) +
          " failed in seven days. Acceptance by a webhook does not confirm that someone read the alert."
        : "No delivery queue reading.",
    },
    {
      id: "backup",
      name: "Backup status",
      value: colour(backup?.status) === "grey" ? "No report" : nameOf(colour(backup?.status)),
      tone: colour(backup?.status),
      detail: backup?.source || "No backup evidence. Verify the last restore test separately.",
    },
    {
      id: "email",
      name: f.topology?.flows.some((r) => r.key === "Postmark" && r.requests) ? "Email · Postmark" : "Email",
      value: colour(mail?.status) === "grey" ? "Unmeasured" : nameOf(colour(mail?.status)),
      tone: colour(mail?.status),
      detail: mail?.source || "No measured calls or service check.",
    },
    {
      id: "billing",
      name: "Billing",
      value:
        f.billing === "disabled"
          ? "Off by design"
          : f.billing === "configured"
            ? "Configured"
            : f.billing === "incomplete"
              ? "Incomplete"
              : "Unknown",
      tone: f.billing === "incomplete" ? "amber" : f.billing === "configured" ? "blue" : "grey",
      detail: "Configuration status only. This wall never starts billing or makes a payment.",
    },
  ];
}
export const names: Record<string, string> = {
  sign_in: "Sign-in",
  home: "Home",
  get_cover: "Get Cover",
  photos: "Photo upload",
  trust_report: "Trust Report",
  give_cover: "Give Cover",
};
function summary(
  f: Frame,
  held: boolean,
  stale: boolean,
  manual: boolean,
  main: Issue | undefined,
  affected: NonNullable<Frame["workflows"]>["rows"],
  problems: TopologyNode[],
  flags: Flag[],
) {
  const say = (title: string, detail: string, tone: Tone, target = "incident") => ({
    title,
    detail,
    tone,
    target,
  });
  if (held) return say("Display paused", "Readings held at " + time(f.at) + " SAST", "blue", "help");
  if (stale)
    return say(
      "Current status unknown",
      f.at
        ? "Last reading at " + time(f.at) + " SAST · Last known values"
        : "Server not responding · Retry the connection",
      "amber",
      "help",
    );
  if (!f.at) return say("Checking systems", "Waiting for the first reading", "grey", "help");
  if (main && !awaitingConfirmation(main) && main.severity <= "P1") return say(main.severity + " · " + main.title, main.message, "red");
  const danger = flags.find((row) => row.tone === "red");
  if (danger) return say(danger.name + " · " + danger.value, danger.detail, "red", danger.id);
  const first = affected[0];
  if (first && (!main || awaitingConfirmation(main) || (main.service === "api" && (!main.instance || main.instance === f.instance)))) {
    const title =
      first.key === "trust_report" && first.server_errors
        ? "Trust Reports are failing"
        : (names[first.key] || "Workflow") + " needs attention";
    const second = affected[1];
    return say(
      title,
      first.server_errors +
        " of " +
        first.requests +
        " failed" +
        (second
          ? " · " +
            (second.key === "photos" && !second.server_errors
              ? "Photo uploads slow"
              : (names[second.key] || "Another workflow") + " affected")
          : " · p95 " + ms(first.p95_ms)),
      colour(first.status),
      main ? "incident" : "wf:" + first.key,
    );
  }
  if (main)
    return say(
      main.severity + " · " + main.title,
      main.message,
      main.unconfirmedSince || awaitingConfirmation(main) ? "amber" : tone(f.head.level),
    );
  if (f.open) return say(count(f.open) + " open incidents", "Check the shared incident list", "amber");
  const bad = problems.find((n) => n.status === "failed") ?? problems[0];
  if (bad) return say(bad.name + (bad.latency_only ? " is slow" : " needs attention"), bad.source, colour(bad.status), "node:" + bad.id);
  if (f.head.level === "down" || f.head.level === "warn")
    return say(f.head.title, f.head.detail, tone(f.head.level), "help");
  const warning = flags.find((row) => row.tone === "amber");
  if (warning) return say(warning.name + " · " + warning.value, warning.detail, "amber", warning.id);
  if (manual || f.store === "not_configured")
    return say(
      manual ? "On-demand monitoring" : "Live checks only",
      f.store === "not_configured"
        ? "Operations store paused · No incident history"
        : "Use Refresh for current readings",
      "blue",
      "store",
    );
  if (!f.topology) return say("Map unavailable", "No matching service map for this server", "grey", "services");
  const reporting = f.workflows?.rows.filter((r) => r.requests && r.complete).length;
  return f.head.level === "ok"
    ? say(
        "Monitored services healthy",
        "No open incidents · " + count(reporting) + " workflows reporting",
        "green",
      )
    : say(f.head.title, f.head.detail, tone(f.head.level), "workflows");
}
