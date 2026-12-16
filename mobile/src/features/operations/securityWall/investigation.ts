import { auditTime } from "./audit";
import { clock, dateLabel, edgeNote, edgeTotal, events, number, sourceName, type Dataset, type Reading } from "./model";
import type { Detail } from "./panels";
import { development, workerDetail } from "./worker";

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
    ["First request", when(r.first_at)],
    ["Last request", when(r.last_at)],
    ["Working hours", r.hours ?? "See the original finding"],
    [r.daily ? "After-hours requests that day" : "Recorded requests", number(r.affected)],
    ...(r.daily ? [["Excluded", "Sign-ins, sign-outs and session renewals"] as Fact] : []),
    ...(r.renewals == null ? [] : [["Session renewals", number(r.renewals)] as Fact]),
    ["Areas sampled", r.areas?.join(", ") || "Not available"],
    ["Methods", r.methods?.join(", ") || "Not recorded"],
  ];
}

export function investigation(title: Control, d: Dataset): Detail {
  const worker = development(d);
  if (title === "Cloudflare" && worker) return workerDetail(worker, d);
  const c = d.current, scan = c?.scan;
  const all = events(d);
  const facts: Fact[] = [];
  const detail = (text: string, next: string, rows: Reading[] = []): Detail =>
    ({ title, text, next, facts, rows, at: d.end, control: title });
  const total = (rows: Reading[], available: string) =>
    available === "unavailable" ? "Unavailable" : number(rows.length) + (available === "limited" ? " shown" : "");
  if (title === "App protection") {
    const rows = all.filter(r => r.feed === "threats" && r.kind !== "closed");
    const actions = (names: string[]) => total(rows.filter(r => names.includes(r.action ?? "")), d.sources.threats);
    const modes: Record<string, string> = { enforce: "Enforcing", observe: "Observing", off: "Off" };
    facts.push(["Detection mode", modes[c?.mode ?? ""] ?? "Unknown"],
      ["Hourly read limits", modes[c?.read_mode ?? ""] ?? "Unknown"],
      ["Detector coverage", d.sources.threats], ["Signals", total(rows, d.sources.threats)],
      ["Address blocks", actions(["blocked"])], ["Throttles", actions(["throttled"])],
      ["Account holds", actions(["held"])], ["Account locks", actions(["locked"])],
      ["Requests refused", actions(["refused"])], ["Observed or recorded", actions(["observed", "recorded"])]);
    return detail(c?.mode === "enforce" ? "Automatic restrictions are enabled for qualifying activity. Admin signals are recorded without automatic restrictions."
      : c ? "Detection is in observe mode. Check the recorded actions for each signal." : "Current protection mode unavailable.",
      "These are recorded responses over 15 minutes. Compare the signal time with active restrictions in Security. Confirm legitimate work can resume before closing the case.", rows);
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
      c?.mfa_exception
        ? "Ask the API owner to remove unneeded test exceptions. Confirm the scope here after deployment and check that the affected tester gets a second-factor prompt. These counts cannot identify who used an exception."
        : "Check rejected factors alongside successful sign-ins. Verify enrolment with the user before requesting a reset.", rows);
  }
  if (title === "Last scan") {
    facts.push(["Last pass · SAST", auditTime(c?.scan_at)], ["Next scheduled · SAST", scan?.running ? "Running" : auditTime(scan?.next_at)],
      ["Rules in pass", number(scan?.rules)], ["New findings · all categories", number(scan?.new)],
      ["Windows pending", number(scan?.windows_pending)]);
    if (scan?.complete != null) {
      const failed = (key: string) => scan.failed.includes(key) || scan.behind.includes(key) || scan.capped.includes(key);
      for (const key of [...scan.checks].sort((a, b) => Number(failed(b)) - Number(failed(a)))) {
        const flags = [scan.failed.includes(key) && "Failed", scan.behind.includes(key) && "Behind",
          scan.capped.includes(key) && "Limit reached"].filter(Boolean);
        facts.push([ruleNames[key] ?? key.replace(/_/g, " "), flags.join(" · ") || "Ran"]);
      }
    }
    return detail(scan?.error ? "The latest scan job failed. Any results below come from the last recorded pass."
      : scan?.complete == null ? "No completed scan is available from this server."
      : scan.complete ? "All scan rules finished. Review any findings below." : "Coverage is incomplete. Some events may still be unchecked.",
      scan?.running ? "Let the current pass finish. Check that the pass time advances and all pending windows clear."
        : scan?.error || scan?.complete !== true ? "Check Findings for the failed rules. If no scan is running, use Scan now once. Confirm a newer complete pass with no pending windows. Escalate repeated failures."
        : "New findings covers all categories. This list shows security findings opened in the last 15 minutes. Open Findings for older or unresolved items.",
      all.filter(r => r.feed === "findings" && r.kind !== "ack"));
  }
  if (title === "Notice failures") {
    facts.push(["Queue failures since restart", number(c?.notice_failures)],
      ["Last scan · SAST", auditTime(c?.scan_at)], ["Failed to queue in pass", number(scan?.notices_failed)],
      ["Still owed", number(scan?.notices_owed) + (scan?.notices_more_owed ? "+" : "")],
      ["Pending delivery", number(scan?.notices_pending_delivery)]);
    return detail(scan?.notices_nobody_to_send_to ? "Serious findings are waiting without a recipient."
      : "These readings track scan notification queues. A queued email can still fail delivery.",
      scan?.notices_nobody_to_send_to
        ? "Contact the on-call operator directly. Ask the administrator to check eligible recipients, then confirm that outstanding notices clear after the next scan."
        : "Check the send status on each serious finding. Confirm receipt separately before resending. The failure count since restart can stay high after recovery.",
      all.filter(r => r.feed === "findings" && ["high", "critical"].includes(r.severity ?? "")));
  }
  if (title === "Cloudflare") {
    if (d.edge.status === "loading") return detail(
      "Cloudflare traffic and firewall figures are still loading. You can already inspect application events.",
      "Wait for the reading before assessing traffic. If it remains unavailable, refresh the wall.");
    const missing = c?.missing_edge ?? [];
    const absent = d.edge.status === "not_configured";
    const names: Record<string, string> = { zone: "Zone ID", host: "Proxied hostname", token: "Read-only analytics token" };
    facts.push(["Zone feed", edgeNote(d)]);
    for (const k of missing) facts.push([names[k] ?? "Required setting", "Missing"]);
    for (const k of ["firewall", "traffic", "crawlers"] as const) {
      const feed = d.edge[k];
      facts.push([k === "firewall" ? "Firewall" : k === "traffic" ? "Traffic" : "Crawler activity",
        !feed || feed.status === "unavailable" ? "No reading" : feed.status === "empty" ? "No samples"
          : number(edgeTotal(d, k)) + (k === "firewall" ? " events" : " requests") + (feed.status === "limited" ? " · partial" : " · sampled")]);
    }
    if (d.edge.start && d.edge.end) facts.push(["Sample window · SAST", clock(d.edge.start) + " – " + clock(d.edge.end)]);
    return detail(absent ? "Website analytics are not connected. Firewall and traffic volumes are unknown. Worker monitoring and R2 audit storage use separate connections."
      : d.edge.status === "invalid_configuration" ? "The zone identifier or hostname format is invalid."
      : d.edge.status !== "connected" ? "Website analytics could not be read. Traffic and blocks are unknown."
      : "Zone analytics cover the selected hostname. Firewall events can overlap.",
      absent ? "Ask the site owner to confirm the proxied hostname and supply the missing analytics settings. After normal traffic, refresh and confirm the traffic window advances for that host."
        : "Check the zone, hostname and analytics access. Compare the next complete minute with the same host in Cloudflare. A missing feed cannot establish that there were no attacks.",
      all.filter(r => r.feed === "edge"));
  }
  for (const k of ["audit", "threats", "findings"] as const)
    facts.push([sourceName[k], d.sources[k] + " · " + total(d.records.filter(r => r.feed === k), d.sources[k])]);
  return detail("Application evidence from the last 15 minutes. Counts include recorded acknowledgements and closures.",
    "For a limited source, check the original register for the missing time. For an unavailable source, refresh and confirm a new reading arrives. Review the affected period even after service returns.", all.filter(r => r.feed !== "edge"));
}
