import { auditTime } from "./audit";
import { clock, dateLabel, edgeNote, events, number, sourceName, type Dataset, type Reading } from "./model";
import type { Detail } from "./panels";

export type Control = "App protection" | "MFA exception" | "Last scan" | "Notice failures" | "App sources" | "Cloudflare";
export type Fact = [string, string];
const ruleNames: Record<string, string> = {
  failed_signins: "Failed sign-ins", staff_signin_from_a_new_address: "New staff addresses",
  privilege_changes: "Permission changes", admin_actions_outside_hours: "After-hours changes",
  trail_integrity: "Audit integrity", errors: "System errors", background_jobs: "Background jobs",
  undelivered_notices: "Undelivered notices", refusals_before_the_audit_layer: "Gateway refusals",
  bulk_and_destructive_changes: "Bulk changes and deletions", unusual_downloads: "Unusual downloads",
  changes_outside_the_owners_dealership: "Cross-dealership edits",
};

export function incidentFacts(r: Reading): Fact[] {
  if (r.kind !== "admin_outside_hours") return [];
  const when = (at?: number) => at ? dateLabel(at) + " · " + clock(at) + " SAST" : "Not recorded";
  return [
    ["Finding opened", when(r.at)],
    ...(r.updated_at ? [["Latest scan update", when(r.updated_at)] as Fact] : []),
    ["First request in batch", when(r.first_at)],
    ["Last request in batch", when(r.last_at)],
    ["Working hours", r.hours ?? "See the original finding"],
    ["Requests in batch", number(r.affected)],
    ...(r.renewals == null ? [] : [["Session renewals", number(r.renewals)] as Fact]),
    ["Areas sampled", r.areas?.join(", ") || "Not available"],
    ["Methods", r.methods?.join(", ") || "Not recorded"],
  ];
}

export function investigation(title: Control, d: Dataset): Detail {
  const c = d.current, scan = c?.scan;
  const all = events(d);
  const facts: Fact[] = [];
  const detail = (text: string, next: string, rows: Reading[] = []): Detail =>
    ({ title, text, next, facts, rows, at: d.end });
  const total = (rows: Reading[], available: string) =>
    available === "unavailable" ? "Unavailable" : number(rows.length) + (available === "limited" ? " shown" : "");
  if (title === "App protection") {
    const rows = all.filter(r => r.feed === "threats" && r.kind !== "closed");
    const actions = (names: string[]) => total(rows.filter(r => names.includes(r.action ?? "")), d.sources.threats);
    facts.push(["Detection mode", !c ? "Unknown" : c.mode === "enforce" ? "Enforcing" : "Observing"],
      ["Detector coverage", d.sources.threats], ["Signals", total(rows, d.sources.threats)],
      ["Addresses blocked", actions(["blocked"])], ["Throttles", actions(["throttled"])],
      ["Account holds", actions(["held"])], ["Account locks", actions(["locked"])],
      ["Requests refused", actions(["refused"])], ["Observed or recorded", actions(["observed", "recorded"])]);
    return detail(c?.mode === "enforce" ? "Automatic restrictions are enabled for qualifying activity. Admin signals are recorded without automatic restrictions."
      : c ? "Detection is in observe mode. Check the recorded actions for each signal." : "Current protection mode unavailable.",
      "These are action counts over 15 minutes. Check the Security console for restrictions still in force. Read limits have their own mode.", rows);
  }
  if (title === "MFA exception") {
    const rows = all.filter(r => r.feed === "audit" && ["factor", "login", "after", "lock"].includes(r.kind));
    const counts = (...kinds: string[]) => total(rows.filter(r => kinds.includes(r.kind)), d.sources.audit);
    const scope = c?.mfa_scope;
    facts.push(["Test exception", !c ? "Unknown" : c.mfa_exception ? "Enabled" : "Off"],
      ["Scope", !c ? "Unknown" : !c.mfa_exception ? "None" : scope == null ? "Unknown" :
        scope === 0 ? "All accounts" : number(scope) + " listed " + (scope === 1 ? "address" : "addresses")],
      ["Audit coverage", d.sources.audit], ["Second factor rejected", counts("factor")],
      ["Successful sign-ins", counts("login", "after")], ["Temporary locks", counts("lock")]);
    return detail(!c ? "The exception setting is unavailable." : c.mfa_exception
      ? "Accounts in scope can sign in with a password alone during testing. Confirm every exception is still needed."
      : "The password-only test exception is off.",
      "Check the test allowlist in the API settings. These sign-in counts cannot establish individual MFA enrolment or who used the exception.", rows);
  }
  if (title === "Last scan") {
    facts.push(["Last pass · SAST", auditTime(c?.scan_at)], ["Next scheduled · SAST", scan?.running ? "Running" : auditTime(scan?.next_at)],
      ["Rules in pass", number(scan?.rules)], ["New findings · all categories", number(scan?.new)],
      ["Windows pending", number(scan?.windows_pending)]);
    if (scan?.complete != null) {
      for (const key of scan.checks) {
        const flags = [scan.failed.includes(key) && "Failed", scan.behind.includes(key) && "Behind",
          scan.capped.includes(key) && "Limit reached"].filter(Boolean);
        facts.push([ruleNames[key] ?? key.replace(/_/g, " "), flags.join(" · ") || "Ran"]);
      }
    }
    return detail(scan?.error ? "The latest scan job failed. Any results below come from the last recorded pass."
      : scan?.complete == null ? "No completed scan is available from this server."
      : scan.complete ? "All scan rules finished. Review any findings below." : "Coverage is incomplete. Some events may still be unchecked.",
      "The scan covers all categories. The list below shows security findings from the last 15 minutes. Open Audit and logs → Findings to review older items or run a scan.",
      all.filter(r => r.feed === "findings" && r.kind !== "ack"));
  }
  if (title === "Notice failures") {
    facts.push(["Queue failures since restart", number(c?.notice_failures)],
      ["Last scan · SAST", auditTime(c?.scan_at)], ["Failed to queue in pass", number(scan?.notices_failed)],
      ["Still owed", number(scan?.notices_owed) + (scan?.notices_more_owed ? "+" : "")],
      ["Pending delivery", number(scan?.notices_pending_delivery)]);
    return detail(scan?.notices_nobody_to_send_to ? "Serious findings are waiting without a recipient."
      : "These readings track scan notification queues. A queued email can still fail delivery.",
      "Check notification recipients in Audit and logs and email delivery in Operations. Recent serious security findings are listed for investigation.",
      all.filter(r => r.feed === "findings" && ["high", "critical"].includes(r.severity ?? "")));
  }
  if (title === "Cloudflare") {
    const missing = c?.missing_edge ?? [];
    const absent = d.edge.status === "not_configured";
    const names: Record<string, string> = { zone: "Zone ID", host: "Proxied hostname", token: "Read-only analytics token" };
    facts.push(["Zone feed", edgeNote(d)]);
    for (const k of missing) facts.push([names[k] ?? "Required setting", "Missing"]);
    for (const k of ["firewall", "traffic", "crawlers"] as const) {
      const feed = d.edge[k];
      facts.push([k === "firewall" ? "Firewall" : k === "traffic" ? "Traffic" : "Crawler activity",
        !feed ? "No reading" : feed.status + " · " + number(feed.points.length) + " groups"]);
    }
    if (d.edge.start && d.edge.end) facts.push(["Sample window · SAST", clock(d.edge.start) + " – " + clock(d.edge.end)]);
    return detail(absent ? "Website analytics are not connected. Firewall and traffic volumes are unknown. Worker monitoring and R2 audit storage use separate connections."
      : "Zone analytics cover the selected hostname. Sampled events can overlap.",
      absent ? "Confirm which website is proxied by Cloudflare, then configure its zone ID, hostname and analytics token. Application events remain separate."
        : "For incomplete readings, check the hostname, analytics permissions and sample window. Use the zone dashboard to inspect individual requests.",
      all.filter(r => r.feed === "edge"));
  }
  for (const k of ["audit", "threats", "findings"] as const)
    facts.push([sourceName[k], d.sources[k] + " · " + total(d.records.filter(r => r.feed === k), d.sources[k])]);
  return detail("Application evidence from the last 15 minutes. Counts include recorded acknowledgements and closures.",
    "Limited means some rows could not be included. Check 24-hour replay or the source register before concluding there was no activity.");
}
