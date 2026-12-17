/**
 * Service-specific steps. Section 8 of the Operations Centre document summarises checks by symptom.
 * `view` is the console view that shows the problem.
 */
export type Runbook = { id: string; title: string; seen: string; steps: string[]; view: "database" | "endpoints" | "topology" | "security" | "protection" | "infrastructure" };

export const runbookViews: Record<Runbook["view"], string> = {
  database: "Database",
  endpoints: "Endpoints",
  topology: "Topology & flows",
  security: "Security",
  protection: "Encryption & backups",
  infrastructure: "Infrastructure",
};

export const RUNBOOKS: Runbook[] = [
  { id: "database", title: "Database slow or unreachable", seen: "A probe timed out or exceeded its limit", view: "database", steps: [
    "Open Database and check connections against the maximum. Look for queries waiting on locks.",
    "If the probe timed out, check database availability and the API connection. For slow responses, compare waiting locks and long queries.",
    "Ask the database owner to investigate the blocking work. Confirm its owner and impact before interrupting any transaction.",
    "Verify two distinct successful probes within the latency limit, then confirm the affected dealer screens load." ] },
  { id: "api", title: "Server errors or a slow API", seen: "server errors, or the slowest 5% of requests past its threshold", view: "endpoints", steps: [
    "Open Endpoints and sort by server errors (5xx) to find the affected route.",
    "Check when it started and compare with the deployment timeline in Infrastructure.",
    "If an outside provider is failing, follow 'Provider outage'.",
    "For one slow route, check its queries and locks in Database.",
    "Check whether a recent release or a repeated request explains the change. Confirm any saved work before retrying.",
    "Verify two complete minutes with at least five requests each and both the error rate and response time within limits." ] },
  { id: "provider", title: "Provider outage (Kredo, TransUnion, CarTrust, e-mail, push)", seen: "Data flow errors or timeouts rise", view: "topology", steps: [
    "Use data flows in Topology to identify the affected provider.",
    "Compare unsuccessful calls with the last success. Confirm existing orders or reports before retrying a billable request.",
    "Escalate persistent failures with the provider, time and affected workflow.",
    "For a call-rate incident, check two separate completed five-minute periods with at least five successes each and a failure rate below the limit." ] },
  { id: "threat", title: "Threat: tripwire or probing", seen: "Security view: a critical or high finding", view: "security", steps: [
    "Read the finding: who, from where, which path.",
    "Compare the recorded response with current restrictions and review recent access in the audit trail.",
    "Verify the user independently. If access was unauthorised, ask a security operator to contain the account using the existing approval process.",
    "Check for further unexpected activity before recording the outcome." ] },
  { id: "exposure", title: "Suspected data exposure between dealers", seen: "A finding or report suggests one dealer saw another's data", view: "security", steps: [
    "Preserve the relevant audit records. Verify the dealer, record owner and authorised access.",
    "Ask the security owner to contain confirmed exposure and involve the incident contacts in Security Architecture SD-6.",
    "Verify the access boundary with test records and document the scope, response and outcome." ] },
  { id: "certificate", title: "Certificate check failed or expiry approaching", seen: "A certificate failed validation or reached its expiry warning", view: "protection", steps: [
    "Check which hostname failed, its validation result and remaining days in Encryption and backups.",
    "Have the hostname owner check renewal and the certificate chain. Keep validation enabled.",
    "Verify a fresh trusted certificate for each affected hostname with expiry above the alert limit." ] },
  { id: "tls", title: "Database encryption check failed", seen: "The API could not verify the database connection", view: "protection", steps: [
    "Check the transport result for the affected API server. Distinguish an unmeasured connection from failed verification.",
    "Escalate failed verification to the database owner. Check the endpoint, trust chain and hostname without relaxing verification.",
    "Confirm a new verified encrypted connection from the affected server." ] },
  { id: "web-archive", title: "Frontend recovery copy", seen: "Archive failed or its receipt is missing", view: "protection", steps: [
    "Open backup diagnostics and recheck Frontend recovery. Compare the archive time and build with the last successful publication.",
    "If the archive failed, check the archive job in GitHub Actions. Keep the last tested copy. A pending restore test is a separate check.",
    "Two separate successful archive readings clear this incident. A dashboard refresh alone cannot confirm recovery." ] },
  { id: "web-verify", title: "Frontend restore test", seen: "Restore test failed or did not finish", view: "protection", steps: [
    "Open backup diagnostics and compare the latest archive with the restore test. Check the last run before retrying.",
    "After fixing the failed step, run Development frontend recovery on main with verify and latest. Leave deploy unselected.",
    "Two separate readings must confirm a recent passing test for the same build and digest." ] },
  { id: "backup", title: "Backup missed or old", seen: "Backups: last good backup older than its schedule", view: "protection", steps: [
    "Open Encryption & backups and distinguish a missing status report from a failed copy. Compare the copy time with the last verified recovery point.",
    "Keep the last good copy. Ask the backup owner to check the reported stage, source read access and task schedule before rerunning the affected job.",
    "Confirm a new complete copy and an isolated restore with matching database and file counts before closing the incident." ] },
  { id: "failover", title: "Replica or standby host problem", seen: "A replication or secondary host check failed", view: "database", steps: [
    "Confirm the current primary and the replication delay with the infrastructure owner. A failed check alone does not confirm a promotion.",
    "Follow the approved failover procedure only if the incident owner confirms the outage and target.",
    "Verify one writable primary, healthy replication and a successful application check." ] },
  { id: "pool", title: "API database connections are busy", seen: "This API server has little pool capacity left", view: "database", steps: [
    "Compare connections in use on this server with waiting locks and long transactions in Database.",
    "Check for a stuck task or a traffic surge with the database owner before changing connection limits.",
    "Check that busy connections fall below the limit on two fresh probes and dealer requests finish normally." ] },
  { id: "heartbeat", title: "Server stopped reporting", seen: "A running instance has no recent heartbeat", view: "infrastructure", steps: [
    "Compare the instance and last reading with recent releases. A replacement process can have a different ID.",
    "If the server is still expected, check its health and its connection to the Operations store with the hosting owner.",
    "Confirm reporting resumes or a replacement takes over, then check the incident history for resolution." ] },
  { id: "jobs", title: "Background task failed or fell behind", seen: "A scheduled job missed or failed a run", view: "infrastructure", steps: [
    "Identify the failed task and compare its last success, next run and queue size.",
    "Check whether it is still running and whether a dependency is unavailable. Avoid duplicate jobs that send notices or apply billing.",
    "Confirm a later successful run and two healthy readings for this job. For an old server, check the handover and replacement before retiring anything." ] },
  { id: "email", title: "Notification service problem", seen: "Sending failed or timed out", view: "topology", steps: [
    "Check which channel failed and compare send times with the notification queue.",
    "Match each attempt with the sender’s record. Check pending retries before resending anything.",
    "Confirm new sends succeed and check receipt separately. A successful call only confirms acceptance." ] },
  { id: "storage", title: "File access problem", seen: "Photo or document transfers are failing", view: "topology", steps: [
    "Compare upload and report failures with file storage calls for the same period.",
    "Check storage availability and access with the storage owner. Confirm what was saved before retrying an upload.",
    "Verify a recent authorised upload and read work. Check that failure counts stop rising." ] },
  { id: "webhooks", title: "Incoming updates need attention", seen: "Provider callbacks are failing", view: "topology", steps: [
    "Separate rejected requests and duplicates from failures processing verified updates.",
    "Match delivery times with the sender and check the destination and signing settings. Keep signature checks enabled.",
    "Confirm a fresh verified update reached the intended record once." ] },
  { id: "client", title: "Dealer screen is slow or unavailable", seen: "Web, mobile or sign-in signal", view: "endpoints", steps: [
    "Compare the same route and time on web and mobile. Separate rejected input from server errors and slow successes.",
    "Check the last deployment and the affected workflow. For a single platform, check the app version and network.",
    "Verify a fresh successful request on the affected platform and confirm the dealer can complete the task." ] },
  { id: "probe", title: "Service check failed", seen: "Service or monitoring probe", view: "topology", steps: [
    "Check the last reading, expected configuration and dependencies for this service.",
    "Compare a normal request with the failing check. Ask the service owner to investigate if both fail, or the monitoring owner if only the check fails.",
    "Confirm fresh successful checks and normal activity before treating the issue as resolved." ] },
  { id: "capacity", title: "Disk or database near its limit", seen: "Database size or disk gauge past its threshold", view: "database", steps: [
    "Identify which host or database is near capacity. Compare free space with recent growth.",
    "Ask the owner to identify the growing workload and plan extra capacity. Preserve records and backups.",
    "Confirm usage stays below the threshold across fresh readings." ] },
];

/** The runbook for an incident's service (operations snapshot service ids). */
const services: Record<string, string> = {
  backup_web: "web-archive", backup_web_verify: "web-verify",
  database: "database", database_tls: "tls", database_pool: "pool", certificates: "certificate", disk: "capacity",
  heartbeat: "heartbeat", api: "api", background_jobs: "jobs", replication: "failover", secondary_host: "failover",
  backups: "backup", email: "email", push: "email", storage: "storage", webhooks: "webhooks",
  authentication: "client", web: "client", mobile: "client", vehicle_reports: "provider", ai: "provider",
  "provider:Postmark": "email", "provider:Postmark check": "email",
  "provider:E-mail": "email", "provider:Google (FCM)": "email", "provider:Apple Push": "email",
  "provider:File storage SDK": "storage", "provider:Storage": "storage",
};
export function runbookFor(service: string): Runbook {
  const id = services[service] ?? (service.startsWith("provider:") ? "provider" : "probe");
  return RUNBOOKS.find(r => r.id === id) ?? RUNBOOKS.find(r => r.id === "probe")!;
}
