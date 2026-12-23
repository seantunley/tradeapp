// Evidence belongs to one dashboard scope. Never persist it or mix it across users.
export type Check = { label: string; value: string; state: "ok" | "bad" | "unknown"; advice: string };
export type Report = { at: number; checks: Check[] };
export type Event = [label: string, milliseconds: number | null];
export type Action = [label: string, run: () => void];
export type Indicator = { name: string; value: string; warn?: boolean; open: () => void };
export type Evidence = {
  target?: "jobs" | "database" | "latency" | "health" | "notice" | "scan" | "findings";
  impact: string;
  signal: string;
  tone: "ok" | "bad" | "unknown" | "info";
  detail: string;
  next: string;
  verify: string;
  events: Event[];
};

export function reading(value?: string | null) {
  const ms = Date.parse(value ?? "");
  return Number.isFinite(ms) ? ms : null;
}

export function timeLabel(ms: number | null) {
  if (ms == null || !Number.isFinite(ms)) return "No reading";
  return new Date(ms).toLocaleString("en-GB", {
    timeZone: "Africa/Johannesburg", day: "2-digit", month: "short",
    hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false,
  });
}

// Describe the failed measurement, without implying an outage outside its scope.
const effects: Record<string, string> = {
  "API readiness": "This instance may not be ready to serve requests.",
  Database: "Database readiness is unconfirmed. Check actual read and write errors separately.",
  Schema: "This build may be missing required database structures.",
  "Background jobs": "Scheduled work may be delayed. This does not establish a site outage.",
  "Errors last minute": "Requests failed in the sampled minute. Identify affected workflows before escalating.",
  "Audit triggers": "Audit evidence may lack protection. This alone does not establish a data leak.",
  "Evidence protection": "Stored evidence needs independent verification.",
  "Latest scan coverage": "Some activity may not have been reviewed.",
  "Notice routing": "Serious findings may not reach an operator.",
  "Failed notices": "Some notifications could not be queued. This is a delivery risk.",
  "Billing sync": "Usage may reach invoicing late.",
  "Account checks": "Account holds may be out of date.",
  "Sync circuit": "Sending is paused. Keep pending items in place.",
  "Seller configuration": "Invoice generation may be blocked.",
  "Webhook configuration": "Payment updates may arrive late.",
  "Rejected charges": "Refused usage across all months may be missing from invoices.",
  "Retries exhausted": "Automatic retries have stopped for these items.",
  "Account conflicts": "Payer totals may be incomplete.",
  "Failed mail": "Billing messages may not have reached recipients.",
};
export function effect(check: Check) {
  if (check.state === "unknown") return "Coverage gap · no conclusion from this check.";
  return effects[check.label] ?? "Inspect the source before assuming wider impact.";
}

export function outcome(report: Report) {
  const issue = report.checks.find(r => r.state === "bad") ?? report.checks.find(r => r.state !== "ok");
  if (!issue) return report.checks.length ? { text: "Listed checks passed", tone: "ok" as const }
    : { text: "No check results", tone: "unknown" as const };
  return { text: issue.label + " · " + issue.value, tone: issue.state };
}

export type History = { recent: Event[]; passed: number | null };
export function remember(history: History, report: Report): History {
  const at = report.at * 1000;
  const result = outcome(report);
  // The server may reuse a result for ten seconds. It is one observation.
  if (history.recent[0]?.[1] === at && history.recent[0][0] === result.text) return history;
  const recent: Event[] = [[result.text, at], ...history.recent.slice(0, 3)];
  return { recent, passed: result.tone === "ok" ? at : history.passed };
}

export function timeline(events: Event[], history: History) {
  const entries: Event[] = [...events, ...history.recent];
  if (history.passed && !history.recent.some(([, at]) => at === history.passed))
    entries.push(["Listed checks passed", history.passed]);
  return entries.sort((a, b) => (b[1] ?? 0) - (a[1] ?? 0));
}
