import type { Tone } from "../wall/readings";
import type { AuditEvidence } from "./audit";

export type Feed = "audit" | "threats" | "findings";
export type EdgeFeed = "firewall" | "traffic" | "crawlers";
export type Reading = {
  at: number;
  kind: string;
  feed: Feed | "edge";
  account?: string;
  source?: string;
  case?: string;
  action?: string;
  severity?: string;
  finding_id?: string;
  amount?: number;
  can_ack?: boolean;
  affected?: number;
  daily?: boolean;
  renewals?: number;
  first_at?: number;
  last_at?: number;
  updated_at?: number;
  window_end?: number;
  event_at?: number;
  response?: number;
  resource?: string;
  budget?: number;
  areas?: string[];
  methods?: string[];
  hours?: string;
  change?: string;
};
export type EdgeGroup = {
  status: "sampled" | "empty" | "limited" | "unavailable";
  points: [number, string, number][];
};
export type Decision = "passed" | "auth" | "api" | "sensitive" | "screened" | "unavailable" | "proxy_missing" | "ip_missing";
type SourceState = "available" | "no_data" | "unavailable" | "not_configured";
export type WorkerSample = {
  start: number; end: number;
  traffic: { status: SourceState; requests?: number; errors?: number; subrequests?: number;
    cpu_p99_ms?: number | null; minutes?: [number, number, number][] };
  decisions: { status: SourceState; sampled?: boolean; points?: [number, Decision, number][] };
};
export type Dataset = {
  worker?: WorkerSample;
  start: number;
  end: number;
  replay: boolean;
  records: Reading[];
  sources: Record<Feed, "available" | "unavailable" | "limited">;
  edge: { status: string; start?: number; end?: number } & Partial<Record<EdgeFeed, EdgeGroup>>;
  current?: {
    verification?: { since: number; forms: Record<string, Record<string, number>> };
    mode: string;
    read_mode?: "enforce" | "observe" | "off";
    mfa_exception: boolean;
    mfa_scope?: number | null;
    missing_edge?: string[];
    /** Serious findings nobody has acknowledged, whatever their age. Null when they could not be read. */
    still_open?: { critical: number; high: number; oldest: string | null } | null;
    scan?: {
      next_at: string | null; running: boolean; error: boolean; new: number | null;
      rules: number | null; complete: boolean | null; checks: string[];
      failed: string[]; behind: string[]; capped: string[]; windows_pending: number | null;
      notices_owed: number | null; notices_failed: number | null; notices_pending_delivery: number | null;
      notices_nobody_to_send_to: boolean | null; notices_more_owed: boolean | null;
    };
    scan_at: string | null;
    notice_failures: number;
    integrity: string;
    verified_at: string | null;
    audit?: AuditEvidence;
  };
};
export const labels: Record<string, string> = {
  failure: "Password rejected",
  login: "Signed in",
  lock: "Sign-in locked",
  factor: "Factor check failed",
  password: "Password changed",
  logout: "Signed out",
  restricted: "Account locked",
  revoked: "Sessions revoked",
  release: "Hold released",
  unlocked: "Account unlocked",
  privilege: "Privilege changed",
  denied: "Access refused",
  document: "Document served",
  automation: "Automation indicator",
  breadth: "Rapid record access",
  rate: "Request burst",
  honeypot: "Tripwire triggered",
  probing: "Repeated refusals",
  budget: "Read limit reached",
  dropped: "Detection records dropped",
  detected: "Threat detected",
  signin_spray: "Possible password spray",
  signin_many_addresses: "Multiple sign-in sources",
  trail_events_lost: "Audit events lost",
  trail_degraded_entries: "Incomplete audit records",
  trail_event_write_failures: "Audit writes retried",
  trail_tampered: "Audit verification failed",
  trail_unguarded: "Audit protection gap",
  trail_not_production_ready: "Audit readiness gap",
  trail_unverified: "Audit verification incomplete",
  trail_verify_stale: "Audit check overdue",
  trail_unsealed: "Audit seals overdue",
  refusals: "Repeated access refusals",
  admin_outside_hours: "After-hours admin activity",
  unusual_downloads: "Unusual downloads",
  trail_sealing_stopped: "Audit sealing stopped",
  staff_new_address: "New staff sign-in source",
  privilege_change: "Privilege finding",
  finding: "Security finding",
  ack: "Finding acknowledged",
  closed: "Detection closed",
  ddos: "HTTP DDoS events",
  edge_block: "Firewall blocks",
  challenge: "Challenges",
  other: "Other firewall events",
  crawler_denied: "Crawler HTTP 403 / 429",
  crawler_ok: "Crawler HTTP 2xx / 3xx",
  crawler_other: "Other crawler responses",
  requests: "Edge requests",
  after: "Sign-in after failures",
  downloads: "Unusual downloads",
  access: "Access outside assigned dealership",
};
export const sourceName = {
  audit: "TradeApp audit",
  threats: "App detector",
  findings: "Security scan",
  edge: "Cloudflare",
};
export function tone(r: Reading): Tone {
  if (
    r.kind === "after" ||
    r.severity === "critical" ||
    r.severity === "high" ||
    ["lock", "honeypot", "trail_tampered", "failure"].includes(r.kind)
  )
    return "red";
  if (["restricted", "revoked", "login", "ack", "closed", "release", "unlocked", "logout"].includes(r.kind))
    return "green";
  if (["document", "automation", "edge_block", "requests", "challenge", "other"].includes(r.kind))
    return "blue";
  return "amber";
}
export function number(n?: number | null) {
  return n == null ? "—" : String(n).replace(/\B(?=(\d{3})+(?!\d))/g, "\u202f");
}
export function clock(at: number, seconds = true) {
  return new Date((at + 7200) * 1000).toISOString().slice(11, seconds ? 19 : 16);
}
const dayFormat = new Intl.DateTimeFormat("en-ZA", { timeZone: "UTC", day: "2-digit", month: "short" });
export const dateLabel = (s: number) => dayFormat.format(new Date((s + 7200) * 1000));
export const sourceStatus = (ds: Dataset, k: EdgeFeed) => ds.edge[k]?.status ?? ds.edge.status;
export const usable = (ds: Dataset, k: EdgeFeed) => ["limited", "sampled"].includes(sourceStatus(ds, k));
export function edgeTotal(ds: Dataset, feed: EdgeFeed, keys?: string[]) {
  if (!usable(ds, feed)) return null;
  return ds.edge[feed]!.points.reduce((a, [, k, n]) => a + (!keys || keys.includes(k) ? n : 0), 0);
}
export const failCount = (r: Reading[]) => r.filter((e) => e.kind === "failure").length;
export function events(ds: Dataset): Reading[] {
  const recent = new Map<string, number[]>();
  const app = ds.records.map((r) => {
    if (!r.account || r.feed !== "audit") return r;
    const q = (recent.get(r.account) || []).filter((t) => t >= r.at - 900);
    if (r.kind === "failure") {
      q.push(r.at);
      recent.set(r.account, q.slice(-10));
    }
    if (["login", "password", "unlocked"].includes(r.kind)) {
      recent.delete(r.account);
      if (r.kind === "login" && q.length >= 3 && ds.sources.audit === "available")
        return { ...r, kind: "after" };
    }
    return r;
  });
  const cf: Reading[] = [];
  for (const k of ["firewall", "crawlers"] as const) {
    if (!usable(ds, k)) continue;
    for (const [at, kind, n] of ds.edge[k]!.points) {
      // A minute is known only after it is complete. Never expose a partial future bucket.
      if (n > 0 && at + 60 >= ds.start && at + 60 <= ds.end)
        cf.push({ at: at + 60, kind, amount: n, feed: "edge" });
    }
  }
  return [...app, ...cf].sort((a, b) => a.at - b.at);
}
// A longer replay window can reclassify a login as a success after failures.
export function replayKey(r?: Reading) {
  if (!r) return undefined;
  const kind = r.kind === "after" ? "login" : r.kind;
  return [r.feed, r.at, kind, r.case || r.account || "", r.case ? "" : r.source || ""].join("|");
}

export function replayTarget(all: Reading[], focus?: string) {
  if (!focus) return undefined;
  const candidates = all.filter(r => replayKey(r) === focus);
  return candidates.length === 1 ? candidates[0] : undefined;
}

export function linked(a: Reading, b: Reading) {
  return !!((a.account && a.account === b.account) || (a.case && a.case === b.case));
}
export function priority(rows: Reading[]) {
  // Resolve the entire snapshot first, including actions at the same timestamp.
  const settled = new Set<string>();
  for (const r of rows)
    if (r.case && (r.kind === "ack" || r.kind === "closed")) settled.add(r.case);
  // Newest first. Keep only the first match in each tier.
  let high: Reading | undefined, after: Reading | undefined, finding: Reading | undefined, alert: Reading | undefined;
  for (let i = rows.length - 1; i >= 0; i--) {
    const r = rows[i];
    if (r.case && settled.has(r.case)) continue;
    if (r.severity === "critical") return r;
    if (r.severity === "high") high ??= r;
    else if (r.kind === "after") after ??= r;
    else if (r.feed === "findings") finding ??= r;
    else if (r.kind === "ddos" || r.kind === "lock" || r.kind === "breadth" || r.kind === "dropped") alert ??= r;
  }
  return high ?? after ?? finding ?? alert;
}
export function accounts(rows: Reading[]) {
  const groups = new Map<string, Reading[]>();
  for (const r of rows)
    if (r.account && ["failure", "login", "after", "lock"].includes(r.kind)) {
      const a = groups.get(r.account) || [];
      a.push(r);
      groups.set(r.account, a);
    }
  return Array.from(groups, ([key, seq]) => ({
    key,
    seq,
    failed: failCount(seq),
    last: seq[seq.length - 1],
    sources: new Set(seq.map((r) => r.source).filter(Boolean)).size,
  }))
    .filter((r) => r.failed || r.last.kind === "lock")
    .sort(
      (a, b) =>
        Number(b.last.kind === "after") - Number(a.last.kind === "after") ||
        b.failed - a.failed ||
        b.last.at - a.last.at,
    );
}
// Acknowledgement requires fresh data. Navigation follows the reading the operator opened.
export function findingFilter(snapshot: Dataset, selected?: Reading) {
  if (snapshot.replay || selected?.feed !== "findings" || !selected.case) return;
  const row = snapshot.records.find(r => r.feed === "findings" && r.case === selected.case &&
    r.kind !== "ack" && r.kind !== "finding");
  return row ? { rule: row.kind, at: Math.floor(row.at) } : undefined;
}

export function eventTitle(r: Reading) {
  if (r.kind === "admin_outside_hours" && r.renewals && r.renewals === r.affected) return "After-hours session renewal";
  return labels[r.kind] ?? "Security event";
}
export const advisory = (r: Reading) => {
  if (r.kind === "admin_outside_hours") {
    if (r.renewals && r.renewals === r.affected)
      return "Only session renewals in this batch. The app can renew automatically. Confirm the account was in use at this time.";
    const what = r.affected ? number(r.affected) + (r.affected === 1 ? " request" : " requests") : "Admin activity";
    const area = r.areas?.length ? " · " + r.areas.join(", ") : "";
    return what + area + " · " + (r.first_at ? clock(r.first_at) + " SAST" : "outside working hours") + ". Confirm the work was authorised.";
  }
  if (r.kind === "trail_events_lost") return "Some activity was never saved to the audit trail. A successful signature check cannot fill this gap.";
  if (r.kind === "trail_degraded_entries") return "Some audit entries were saved with missing details. Confirm changes against independent records.";
  if (r.kind === "trail_event_write_failures") return "Audit writes needed retries. Check the outstanding queue and lost event count separately.";
  if (r.kind === "factor") return "A second factor was rejected. Check for repeated attempts or a later successful sign-in on this account.";
  if (r.kind === "staff_new_address") return "Staff signed in from an address absent from their previous 90 days of sign-ins. Confirm the network change with the account owner.";
  if (r.kind === "refusals") return (r.affected == null ? "Requests" : number(r.affected) + " requests") + " were refused before the normal audit log. Check whether dealers can reach the app through the gateway.";
  if (r.kind === "trail_tampered") return "Preserve the database and independent history. Check Audit integrity before restoring or changing either copy.";
  if (r.kind.startsWith("trail_")) return "Check Audit integrity and the latest verification in Audit and logs. Resolve missing evidence before treating the trail as verified.";
  if (r.kind === "after")
    return "A successful sign-in followed at least three rejected passwords for this account in 15 minutes. Confirm it with the account owner and review subsequent access.";
  if (r.kind === "signin_many_addresses")
    return "Failed sign-ins came from " + (r.affected ?? "several") + " addresses in one hour. Check for a successful sign-in and confirm recent activity with the account owner.";
  if (r.kind === "signin_spray")
    return (r.affected ?? "Several") + " accounts had failures from one source in 15 minutes. Check for a shared dealership network before attributing intent.";
  if (r.kind === "ddos")
    return "DDoS-related firewall observations can overlap with blocks. Check API availability and dealer workflows separately.";
  if (r.kind.startsWith("crawler"))
    return "A selected crawler name matched a request. User agents can be imitated. The HTTP response alone cannot establish access to dealer data.";
  if (r.feed === "edge")
    return "Sampled firewall events may overlap. One request can match several rules. Refer to the zone dashboard for the full context.";
  if (r.kind === "ack")
    return "A reviewer recorded a handover. Acknowledgement does not establish that access ended.";
  if (r.kind === "revoked")
    return "The operator ended existing sessions. Check for successful sign-ins after this event.";
  if (r.kind === "lock")
    return "A temporary sign-in lock was recorded. The current status of the account must be checked separately.";
  if (r.kind === "document")
    return "The audit recorded a successful document response. This alone cannot establish who viewed it.";
  if (r.kind === "automation")
    return "A client hint was recorded. Look for broad record access or refusals before assuming automation.";
  if (r.kind === "denied")
    return "An audited request returned 401 or 403. Check the account’s approved permissions.";
  if (r.kind === "failure")
    return "The password check failed. A single failure may be a typing error. Review the sequence for this account.";
  if (r.kind === "closed")
    return "An operator closed the detection. This is distinct from revoking sessions or locking an account.";
  if (r.kind === "breadth")
    return "Unusually many distinct records were opened. Check whether this was authorised work.";
  if (r.kind === "privilege" || r.kind === "privilege_change")
    return (r.change ? r.change + ". " : "") + "Verify the permission or credential change against an approved request.";
  if (r.kind === "budget") return "This account reached its hourly read limit. Check whether the app refused the next request or only recorded the activity.";
  if (r.kind === "rate") return "A burst of requests reached the detector threshold. Look for repeated retries from one screen.";
  if (r.kind === "probing") return "Multiple requests were refused or could not find a record. Check whether an old link or a permission change explains the pattern.";
  if (r.kind === "honeypot") return "A request reached a path the app does not use. Verify the source and the response recorded by the detector.";
  if (r.kind === "dropped") return "The detector exceeded its recording limit. The visible events understate activity in that minute.";
  if (r.kind === "restricted") return "An operator locked the account. Confirm the reason before restoring access.";
  if (r.kind === "unlocked" || r.kind === "release") return "A restriction was lifted. Verify approval and check the next sign-in.";
  if (r.kind === "password") return "The account password changed. Confirm who requested it and check later sign-ins.";
  if (r.kind === "logout") return "A sign-out was recorded. Other sessions may still exist.";
  if (r.kind === "login") return "A sign-in succeeded. Compare its source with recent attempts and subsequent access.";
  return "This event has no more specific classification. Use its time and source to locate the original entry.";
};
export function mfaLabel(c: Dataset["current"]) {
  if (!c) return "Unknown";
  if (!c.mfa_exception) return "Off";
  return c.mfa_scope == null ? "Scope unknown" : c.mfa_scope === 0 ? "All accounts" : number(c.mfa_scope) + " listed";
}

export function edgeNote(d: Dataset) {
  if (d.edge.status === "loading") return "Checking…";
  if (d.edge.status === "not_configured") return "Setup needed";
  if (d.edge.status === "invalid_configuration") return "Check settings";
  if (d.edge.status !== "connected") return "Unavailable";
  if (d.edge.end && d.end - d.edge.end > 125) return "Delayed";
  const feeds = [d.edge.traffic, d.edge.firewall, d.edge.crawlers];
  if (feeds.some((f) => !f || f.status === "limited" || f.status === "unavailable")) return "Partial data";
  if (feeds.every((f) => f?.status === "empty")) return "No samples";
  return "Sampled";
}
export function recordsAt(rows: Reading[], at: number) {
  let l = 0,
    h = rows.length;
  while (l < h) {
    const mid = (l + h) >> 1;
    if (rows[mid].at <= at) l = mid + 1;
    else h = mid;
  }
  return l - 1;
}

// Replay is sorted by time. Index references once per snapshot, then seek to
// the end of a timestamp (including all simultaneous events) by binary search.
function addEvent(index: Map<string, Reading[]>, key: string, row: Reading) {
  const group = index.get(key);
  if (group) group.push(row);
  else index.set(key, [row]);
}

export function relatedEvents(all: Reading[]) {
  const byAccount = new Map<string, Reading[]>(), byCase = new Map<string, Reading[]>();
  const both = new Map<string, Map<string, Reading[]>>();
  for (const r of all) {
    if (r.account) addEvent(byAccount, r.account, r);
    if (r.case) addEvent(byCase, r.case, r);
    if (r.account && r.case) {
      let cases = both.get(r.account);
      if (!cases) { cases = new Map(); both.set(r.account, cases); }
      addEvent(cases, r.case, r);
    }
  }
  return (active: Reading, at: number) => {
    const count = (rows?: Reading[]) => rows ? recordsAt(rows, at) + 1 : 0;
    const account = active.account, id = active.case;
    return (account ? count(byAccount.get(account)) : 0) + (id ? count(byCase.get(id)) : 0)
      - (account && id ? count(both.get(account)?.get(id)) : 0);
  };
}

export function replaySummary(list: Reading[]) {
  const kinds = new Map<string, Reading[]>(), firstResolution = new Map<string, Reading>();
  for (const r of list) {
    addEvent(kinds, r.kind, r);
    if (r.case && (r.kind === "ack" || r.kind === "closed") && !firstResolution.has(r.case)) {
      firstResolution.set(r.case, r);
    }
  }
  return {
    count: (kind: string, at: number) => recordsAt(kinds.get(kind) ?? [], at) + 1,
    resolution(id: string, at: number) {
      const row = firstResolution.get(id);
      return row && row.at <= at ? row : null;
    },
  };
}

/** Serious findings that are still open. Null when there are none, or when they could not be read. */
export function stillOpen(d: Dataset) {
  const found = d.replay ? null : d.current?.still_open;
  if (!found || !(found.critical || found.high)) return null;
  const n = found.critical + found.high;
  const kinds = [found.critical && found.critical + " critical", found.high && found.high + " high"].filter(Boolean);
  const oldest = Date.parse(found.oldest ?? "") / 1000;
  return {
    critical: found.critical > 0,
    title: kinds.join(" and ") + (n === 1 ? " finding open" : " findings open"),
    since: Number.isFinite(oldest) ? "The oldest is from " + dateLabel(oldest) + " " + clock(oldest, false) + " SAST." : "",
  };
}
export function publicView(data: Dataset): Dataset {
  return {
    ...data,
    records: data.records.map(({ finding_id, ...row }) =>
      finding_id && !data.replay ? { ...row, can_ack: true } : row,
    ),
  };
}
export function ackId(
  d: Dataset | null,
  key: string,
  note: string,
  age: number,
  held: boolean,
  manual: boolean,
) {
  if (
    !d ||
    d.replay ||
    held ||
    age < 0 ||
    age > (manual ? 300000 : 120000) ||
    typeof note !== "string" ||
    note.trim().length < 3 ||
    note.trim().length > 500 ||
    !key ||
    typeof key !== "string" ||
    d.sources.findings !== "available"
  )
    return null;
  const matches = d.records.filter((r) => r.case === key);
  const r = matches[0];
  return matches.length === 1 &&
    r.feed === "findings" &&
    r.kind !== "ack" &&
    r.finding_id &&
    /^[a-f0-9]{24}$/.test(r.finding_id)
    ? r.finding_id
    : null;
}
