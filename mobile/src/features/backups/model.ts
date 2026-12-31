import type { Glyph } from "../operations/wall/Icon";

export type Rule = "age" | "railway" | "restore" | "task";
export type Limits = Record<Rule, number[]>;
export type Point = { run: string; at: number; layout: number };
export type Series = [number, number][];
export type Payload = {
  location?: string;
  retention_days?: number;
  usd?: number;
  at?: number;
  status?: string;
  source?: string;
  latest?: number;
  count?: number;
  offsite?: boolean;
  native_count?: number;
  native_schedules?: number;
  stage?: string;
  point?: number;
  restored?: number;
  run?: string;
  tables?: number;
  rows?: number;
  loaded?: number;
  expired?: number;
  files?: number;
  archive_status?: string;
  archive_commit?: string;
  archive_digest?: string;
  verify_status?: string;
  verify_at?: number;
  verify_commit?: string;
  verify_digest?: string;
  deploy_status?: string;
  deploy_at?: number;
  deploy_commit?: string;
  deploy_digest?: string;
  history?: number;
  schedules?: number;
  through?: number;
  points?: Point[];
  BucketSizeBytes?: Series;
  NumberOfObjects?: Series;
  AllRequests?: Series;
  BytesUploaded?: Series;
  BytesDownloaded?: Series;
  "4xxErrors"?: Series;
  "5xxErrors"?: Series;
  recovery?: {
    job?: "copy" | "restore";
    stage?: string | null;
    attempted?: number;
    reason?: string | null;
    point?: number;
    restored?: number;
    copied?: number;
    tables?: number;
    objects?: number;
    rows?: number;
    action?: string;
    mirrored?: number;
    errors?: number;
    storage_check?: string;
    efficiency?: {
      points: number;
      logical_bytes: number;
      unique_bytes: number;
      physical_bytes: number;
      mirror_bytes: number;
      at: number;
    };
    transfer?: {
      logical_bytes: number;
      new_bytes: number;
      uploaded_bytes: number;
      db_blocks: number;
      reused_blocks: number;
    };
  };
};
export type Reading = { fresh: boolean; at: number; code: string; success?: number; data: Payload };
/** The pulse's check times: source, then [last attempt, last success]. Absent from an older server. */
export type Checks = Record<string, [number | null, number | null]>;
/** The stored reading with the newest check times: a check that finds nothing new sends no new overview (#1499). */
export function withChecks(s: Summary, checks?: Checks): Summary {
  if (!checks) return s;
  const sources = { ...s.sources };
  for (const [id, row] of Object.entries(sources)) {
    const [at, success] = checks[id] ?? [];
    if (row && at && at > row.at) sources[id] = { ...row, at, success: success ?? row.success };
  }
  return { ...s, sources };
}
export type Entry = {
  occurred: number;
  source: string;
  kind: string;
  result: string;
  run: string;
  detail: {
    duration?: number;
    stage?: string;
    attempt?: string;
    problem?: string;
    objects?: number;
    tables?: number;
    rows?: number;
  };
};
export type Log = Entry & { seq: number; actor: string };
export type Alert = {
  id: string | null;
  problem: string;
  action: string;
  source: string;
  severity: string;
  ack?: { at: number; actor: string };
};
export type Preflight = import("../operations/Diagnostics").Report & {
  status: "ok" | "missing" | "unsafe" | "review" | "unavailable";
  missing?: { table: string; kind: "table" | "sequence" }[];
  revision?: string;
};
export type Summary = {
  cape?: import("./CapeRecovery").CapeReport;
  enabled: true;
  spend_limit?: number;
  now: number;
  heartbeat?: number;
  operator: boolean;
  strong: boolean;
  diagnostic?: Preflight | null;
  actions: { verify: boolean; retry: boolean; repair?: boolean; copy?: boolean };
  sources: Record<string, Reading | undefined>;
  alerts: Alert[];
  settings: { revision: number; limits: Limits };
  history: Entry[];
  history_limited: boolean;
  feed: Log[];
  integrity?: { valid: boolean; at: number };
};
export type Filters = { source?: string; kind?: string; result?: string; run?: string; start?: number; cursor?: string };
export type Command = {
  action: "ack" | "limits" | "verify" | "retry" | "repair" | "copy";
  reason: "incident" | "policy" | "exercise";
  target?: string;
  limits?: Limits;
  confirmed?: boolean;
  revision?: number;
};
export type Page = "overview" | "status" | "points" | "logs" | "alerts";
export type Source = {
  id: string;
  title: string;
  info: string;
  icon: Glyph;
  color: string;
  group: string;
  advice: string;
};
export const systems: Source[] = [
  {
    id: "db",
    title: "TradeApp database",
    info: "Neon · Native snapshots",
    icon: "Database",
    color: "green",
    group: "neon",
    advice: "Confirm the selected branch, point-in-time window and native snapshot schedule.",
  },
  {
    id: "vault",
    title: "Offsite database copy",
    info: "AWS S3 · Cape Town",
    icon: "Database",
    color: "green",
    group: "aws",
    advice:
      "Compare the offsite capture with the most recent verified restore. Check direct connection, read access and archive integrity.",
  },
  {
    id: "media",
    title: "Photos & documents",
    info: "Cloudflare R2 → AWS S3",
    icon: "ImagePlus",
    color: "amber",
    group: "r2",
    advice:
      "The encrypted archive includes all R2 files. The standby mirror holds photos and documents only. Brand assets stay in the archive.",
  },
  {
    id: "ops",
    title: "Operations database",
    info: "Neon · PostgreSQL",
    icon: "Database",
    color: "violet",
    group: "neon",
    advice:
      "Check the separate monitoring database, including the backup journal. Its native snapshots are outside the TradeApp copy.",
  },
  {
    id: "billing",
    title: "Billing database",
    info: "Railway · PostgreSQL",
    icon: "HardDrive",
    color: "blue",
    group: "rail",
    advice: "Confirm the volume and schedule. Check free space and compare ledger totals in an isolated restore.",
  },
  {
    id: "redis",
    title: "Billing cache",
    info: "Railway · Redis",
    icon: "Layers3",
    color: "blue",
    group: "rail",
    advice: "Check pending jobs separately. Do not replay an old queue into a working billing service.",
  },
  {
    id: "web",
    title: "Frontend recovery",
    info: "AWS S3 · Cape Town",
    icon: "GitBranch",
    color: "aqua",
    group: "aws",
    advice:
      "Run verify on latest in GitHub Actions to test the archive. A deployment checks the separate AWS site. Test sign-in and media before sending users there.",
  },
  {
    id: "kit",
    title: "Configuration",
    info: "Encrypted recovery kit",
    icon: "LockKeyhole",
    color: "aqua",
    group: "kit",
    advice:
      "Check the sealed configuration package and its independent key custody. The receipt alone cannot verify a restore.",
  },
];
export const coverageSystems = systems;

export function metricsMessage(row: Reading | undefined, storage: boolean) {
  if (!row) return "Awaiting the first check";
  if (row.code === "disabled") return storage ? "Storage monitoring is off" : "Request metrics are off";
  if (row.code === "denied") return "CloudWatch access denied";
  if (row.code !== "ok") return "CloudWatch unavailable";
  if (!row.fresh) return "CloudWatch check overdue";
  return storage ? "Waiting for the daily S3 sample" : "Waiting for S3 activity";
}

export function metricsAdvice(row: Reading | undefined, storage: boolean) {
  if (!row) return "Check that the backup collector has started.";
  if (row.code === "disabled") return storage
    ? "Check the recovery bucket name and reader credentials in the backup collector."
    : "Requests and transfer require a paid S3 metrics filter.";
  if (row.code === "denied") return "Check the recovery reader’s CloudWatch permissions and AWS region.";
  if (row.code !== "ok" || !row.fresh) return "Check the last collector run and retry the CloudWatch check.";
  return storage
    ? "AWS reports storage once a day. Recovery checks run separately."
    : "The collector checks every five minutes. Missing samples stay blank.";
}

export function coverageProgress(s: Summary) {
  const total = coverageSystems.length;
  const count = coverageSystems.filter((w) => ["green", "blue"].includes(evidence(s, w.id).color)).length;
  return { count, total, percent: total ? (count / total) * 100 : 0 };
}

export function statusSystems(group: string) {
  return systems.filter((w) => group === "all" || w.group === group || (group === "aws" && w.id === "media"));
}

export const providers: Record<string, string> = {
  all: "All systems",
  aws: "AWS",
  neon: "Neon",
  r2: "Cloudflare R2",
  rail: "Railway",
  kit: "Recovery kit",
};
export const labels: Record<string, string> = {
  ...Object.fromEntries(systems.map((s) => [s.id, s.title])),
  aws: "AWS",
  spend: "AWS billing",
  events: "Task logs",
  storage: "S3 storage",
  points: "Recovery inventory",
  requests: "S3 requests",
  preflight: "Backup reader",
  operator: "Operator",
  collector: "Collector",
  journal: "Backup logs",
  copy: "Copy",
  restore: "Restore",
  verify: "Restore test",
  collect: "Retention scan",
};
export const kinds: Record<string, string> = {
  copy: "Encrypted copy",
  restore: "Scheduled restore",
  verify: "Restore test",
  collect: "Retention scan",
  preflight: "Reader check",
  dispatch: "Manual task launch",
  collection: "Collector",
  alert: "Alert",
  snapshot: "Snapshot",
  release: "Legacy deployment",
  web_archive: "Frontend archive",
  web_verify: "Frontend archive test",
  web_deploy: "Recovery site deployment",
  limits: "Threshold change",
  retry: "Snapshot request",
  ack: "Acknowledgement",
  export: "CSV export",
  kit: "Recovery kit",
};
export const colors: Record<string, string> = {
  passed: "green",
  ok: "green",
  captured: "blue",
  recorded: "blue",
  observed: "blue",
  started: "violet",
  submitted: "blue",
  requested: "violet",
  busy: "amber",
  failed: "red",
  critical: "red",
  denied: "red",
  warning: "amber",
  unavailable: "amber",
  unconfirmed: "amber",
  blocked: "amber",
  disabled: "grey",
  gap: "grey",
  changed: "grey",
  cleared: "green",
};
export const day = 86400;
export const sastDay = (t: number) => Math.floor((t + 7200) / day);
const dayOptions = { day: "2-digit", month: "short", timeZone: "UTC" } as const;
const dayFormat = new Intl.DateTimeFormat("en-GB", dayOptions);
const timeFormat = new Intl.DateTimeFormat("en-GB", { ...dayOptions, hour: "2-digit", minute: "2-digit" });
export const when = (t?: number, time = true) =>
  t ? (time ? timeFormat : dayFormat).format(new Date((t + 7200) * 1000)) : "—";
export function age(t: number | undefined, now: number) {
  if (!t) return "No reading";
  const minutes = Math.max(0, Math.floor((now - t) / 60));
  return minutes < 60 ? minutes + "m ago" : Math.floor(minutes / 60) + "h " + (minutes % 60) + "m ago";
}
export function bytes(n?: number) {
  if (n == null) return "—";
  const i = n < 1000 ? 0 : Math.min(4, Math.floor(Math.log10(n) / 3));
  return +(n / 1000 ** i).toFixed(2) + " " + ["B", "KB", "MB", "GB", "TB"][i];
}
export const sourceKey = (id: string) => (id === "media" ? "vault" : id);

export function evidence(s: Summary, id: string) {
  const key = sourceKey(id),
    row = s.sources[key],
    d = row?.data,
    r = d?.recovery;
  const verified = key === "vault" && d?.status === "healthy" && !!r?.restored && !!r.point;
  const at = key === "vault" ? (verified ? r?.point : r?.copied) : d?.latest;
  if (!row?.fresh)
    return { at, label: row?.code === "disabled" ? "Off" : row?.code === "ok" ? "Stale" : "Unknown", color: "grey" };
  if (row.code === "ok" && !at && d?.count === 0 && ["db", "ops", "billing", "redis"].includes(key))
    return { at, label: "No backups", color: "red" };
  const issue = s.alerts.find((a) => a.source === key);
  if (issue?.severity === "critical")
    return { at, label: issue.problem.includes("overdue") ? "Overdue" : "Check", color: "red" };
  if (d?.offsite && d.stage === "prepare") {
    if (d.point && s.now - d.point >= s.settings.limits.railway[1] * 3600)
      return { at, label: "Overdue", color: "red" };
    return { at, label: "Test unavailable", color: "amber" };
  }
  if (issue) return { at, label: issue.problem.includes("overdue") ? "Overdue" : "Review", color: "amber" };
  if (key === "web" && at && d?.archive_status === "passed" && d.verify_status === "passed" &&
      d.archive_digest && d.verify_digest === d.archive_digest && d.archive_commit && d.verify_commit === d.archive_commit &&
      d.verify_at && s.now - d.verify_at <= 8 * day)
    return { at, label: "Archive tested", color: "green" };
  if (d?.offsite) {
    if (d.status !== "passed" || !at || !d.point || !d.restored || d.restored < at || d.restored > s.now + 60)
      return { at, label: "Check restore", color: "red" };
    if (s.now - d.point >= s.settings.limits.railway[1] * 3600) return { at, label: "Overdue", color: "red" };
    return { at, label: "Verified", color: "green" };
  }
  if (verified) return { at, label: "Verified", color: "green" };
  if (at) return { at, label: "Captured", color: "blue" };
  return { at, label: "Unknown", color: "grey" };
}
export function trail(s: Summary, id: string, days: number) {
  const key = sourceKey(id);
  const events = s.history.filter((e) =>
    key === "vault" ? e.source === "aws" && ["copy", "restore"].includes(e.kind) : e.source === key,
  );
  const byDate = new Map<number, Entry[]>();
  for (const e of events) {
    const n = sastDay(e.occurred);
    byDate.set(n, [...(byDate.get(n) ?? []), e]);
  }
  return Array.from({ length: days }, (_, i) => {
    const date = sastDay(s.now) - days + i + 1,
      items = byDate.get(date) ?? [];
    const last = items.find((e) => e.result !== "started"),
      failed = items.some((e) => ["failed", "busy"].includes(e.result));
    const good = last && ["passed", "captured", "observed"].includes(last.result);
    const color = good
      ? failed
        ? "violet"
        : last.kind === "restore"
          ? "green"
          : "blue"
      : failed
        ? "red"
        : items.length
          ? "amber"
          : "grey";
    return { color, entry: last ?? items[0], at: date * day - 7200 };
  });
}
/** Why this admin can't make changes here. A passkey or code that is too old is no reason: the console asks for it in
 *  place when a change needs it (BackupHost), and the server checks each change itself. */
export function access(s: Summary) {
  return s.operator ? "" : "A security operator is required for changes.";
}
export function filterQuery(f: Filters) {
  return Object.entries(f)
    .filter(([, v]) => v !== "" && v != null)
    .map(([k, v]) => encodeURIComponent(k) + "=" + encodeURIComponent(String(v)))
    .join("&");
}
