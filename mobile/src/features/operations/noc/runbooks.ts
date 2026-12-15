/**
 * The security and operations runbook (also in the Operations Centre technical document, section 7: keep both in
 * step). `view` is the console view that shows the problem.
 */
export type Runbook = { id: string; title: string; seen: string; steps: string[]; view: string };

export const RUNBOOKS: Runbook[] = [
  { id: "database", title: "Database unreachable", seen: "Readiness fails; the API answers 503", view: "database", steps: [
    "Database view: connections against the maximum, and waiting locks.",
    "If connections are exhausted, cancel the longest idle-in-transaction sessions.",
    "Check the database provider's status page.",
    "With HA: confirm the replica took over. Without HA: restart the API once the database answers.",
    "Record the cause on the incident." ] },
  { id: "api", title: "Server errors or a slow API", seen: "server errors, or the slowest 5% of requests past its threshold", view: "endpoints", steps: [
    "Endpoints view, sorted by 5xx: which route.",
    "Drill down: when it started; compare with the deployments timeline (Infrastructure).",
    "If an outside provider is failing, follow 'Provider outage'.",
    "If one route is slow, Database view for its queries and locks.",
    "Restart or scale only if the instance itself is saturated." ] },
  { id: "provider", title: "Provider outage (Kredo, TransUnion, CarTrust, e-mail, push)", seen: "Data flow errors or timeouts rise", view: "topology", steps: [
    "Topology view, data flows: confirm which provider.",
    "If it lasts, tell dealers through the status banner.",
    "Contact the provider and record their reference." ] },
  { id: "threat", title: "Threat: tripwire or probing", seen: "Security view: a critical or high finding", view: "security", steps: [
    "Read the finding: who, from where, which path.",
    "Enforce mode locks on a tripwire; in observe mode, lock the account from the Security view.",
    "Sign the account out everywhere.",
    "Review its recent records in the audit trail.",
    "A staff or admin account needs a second operator's approval; rotate their credentials.",
    "Close the finding with the outcome." ] },
  { id: "exposure", title: "Suspected data exposure between dealers", seen: "A finding or report suggests one dealer saw another's data", view: "security", steps: [
    "Lock the accounts involved.",
    "Export the audit trail for the period.",
    "Follow the incident contacts (Security Architecture SD-6).",
    "If personal information was accessed, notify the Information Regulator (POPIA section 22).",
    "Fix, test, record." ] },
  { id: "certificate", title: "Certificate expiring", seen: "Encryption: amber under 21 days, red under 7", view: "protection", steps: [
    "Check automatic renewal at Cloudflare or Vercel.",
    "Renew; confirm the new expiry in the Encryption view." ] },
  { id: "tls", title: "Database connection not encrypted", seen: "Encryption: database connection not TLS", view: "protection", steps: [
    "Production refuses to start without verified TLS: if this shows, stop.",
    "Correct DATABASE_URL (sslmode=verify-full) and redeploy." ] },
  { id: "backup", title: "Backup missed or old", seen: "Backups: last good backup older than its schedule", view: "protection", steps: [
    "Open Encryption & backups. Compare the copy time with the last verified recovery point.",
    "If the copy missed its schedule, check database read grants, R2 access and Cape Town task logs. Rerun the copy.",
    "If verification failed, retain the previous archive. Check key access and the failed stage, then rerun the isolated restore.",
    "Confirm the new recovery point, row and file counts before closing the incident." ] },
  { id: "failover", title: "HA failover", seen: "Replica promoted; secondary host serving", view: "database", steps: [
    "Confirm writes succeed on the new primary.",
    "Rebuild the old primary as the replica.",
    "Record how long it took." ] },
  { id: "capacity", title: "Disk or database near its limit", seen: "Database size or disk gauge past its threshold", view: "database", steps: [
    "Database view: largest tables.",
    "Purge trash past retention and old history.",
    "Raise the plan." ] },
];

/** The runbook for an incident's service (operations snapshot service ids). */
export function runbookFor(service: string): Runbook | undefined {
  const id = service === "database" ? "database" : service === "api" ? "api" : service === "heartbeat" ? "api"
    : service === "replication" || service === "secondary_host" ? "failover" : service === "backups" ? "backup" : "provider";
  return RUNBOOKS.find((r) => r.id === id);
}
