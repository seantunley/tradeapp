import { type Evidence, type Event, reading } from "../diagnosticEvidence";
import { auditSummary } from "./audit";
import { advisory, type Dataset, eventTitle, type Reading, stillOpen } from "./model";
import { response } from "./response";

export function securityEvidence(d: Dataset, urgent?: Reading, edgeWarning?: string): Evidence {
  const c = d.current, scan = c?.scan, audit = auditSummary(d);
  const events: Event[] = [["Wall sample", d.end * 1000], ["Last scan pass", reading(c?.scan_at)],
    ["Last confirmed audit comparison", reading(c?.audit?.confirmed_at)]];
  if (urgent) {
    events.push([eventTitle(urgent), urgent.at * 1000]);
    if (urgent.first_at) events.push(["First activity", urgent.first_at * 1000]);
  }
  if (audit.tone === "red") return { target: "health", impact: "Evidence risk", events, signal: "Audit · " + audit.label, tone: "bad",
    detail: audit.message, next: "Compare the audit evidence with independent history before acting.",
    verify: "Confirm a fresh signed comparison and review the original finding." };
  if (urgent) {
    const plan = response(urgent);
    return { impact: "Investigate", events, signal: eventTitle(urgent), tone: urgent.severity === "high" || urgent.severity === "critical" ? "bad" : "unknown",
      detail: advisory(urgent), next: plan.check + " " + plan.action, verify: plan.verify };
  }
  const open = stillOpen(d);
  if (open) return { target: "findings", impact: "Open findings", events, tone: open.critical ? "bad" : "unknown", signal: open.title,
    detail: ("Nobody has acknowledged them yet. " + open.since).trim(),
    next: "Open Findings, check the oldest one first and record what you found.",
    verify: "The count drops on the next refresh once a finding is acknowledged." };
  if (scan?.notices_nobody_to_send_to || scan?.notices_failed || scan?.notices_owed)
    return { target: "notice", impact: "Notification risk", events, tone: "bad", signal: scan.notices_nobody_to_send_to ? "No eligible recipient" : "Scan notices need attention",
      detail: (scan.notices_failed ?? "Unknown") + " failed to queue · " + (scan.notices_owed ?? "Unknown") + " owed.",
      next: "Check recipients and the send status of serious findings before resending.",
      verify: "Check the next pass for outstanding notices and confirm receipt separately." };
  if (scan?.error || !scan?.complete || scan.failed?.length || scan.behind?.length || scan.capped?.length || scan.windows_pending)
    return { target: "scan", impact: "Monitoring gap", events, tone: scan?.error ? "bad" : "unknown", signal: scan?.error ? "Scan failed" : "Scan coverage unconfirmed",
      detail: "Some activity may be unchecked. Pending windows · " + (scan?.windows_pending ?? "Unknown"),
      next: "Review failed and delayed rules. Use Scan now in Findings only if a scan is not running.",
      verify: "Look for a newer complete pass with no pending windows." };
  const limited = Object.values(d.sources).some(value => value !== "available");
  return { impact: limited ? "Monitoring gap" : edgeWarning ? "Edge signal" : audit.tone === "green" ? "Monitored" : "Check due",
    events, tone: limited || edgeWarning || audit.tone !== "green" ? "unknown" : "info",
    signal: edgeWarning || (limited ? "Partial application data" : "Audit · " + audit.label),
    detail: edgeWarning ? "Check the affected hostname and compare the same minute with application traffic." : audit.message,
    next: "Review source coverage and the original records before attributing an event.",
    verify: "Check for a fresh scan and a confirmed independent comparison." };
}
