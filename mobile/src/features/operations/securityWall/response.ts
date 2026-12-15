import { clock, dateLabel, number, type Dataset, type Reading } from "./model";
import type { Fact } from "./investigation";
import type { Destination } from "./SecuritySurface";

export const destinations: Record<Destination, string> = {
  security: "Open Security controls", audit: "Open audit trail", findings: "Open findings", health: "Open trail health",
};

// Deliberately use the fixed snapshot the operator opened. Never infer one person from a shared address.
export function sequence(r: Reading, rows: Reading[], sources: Dataset["sources"]): Fact[] {
  const byAccount = !!r.account;
  if (!byAccount && !r.source) return [];
  if (sources.audit === "unavailable") return [["Sign-in history", "Unavailable"]];
  const matches = rows.filter(e => e.feed === "audit" &&
    (byAccount ? e.account === r.account : e.source === r.source));
  const successes = matches.filter(e => e.kind === "login" || e.kind === "after");
  const failures = matches.filter(e => e.kind === "failure" || e.kind === "factor");
  const mostRecent = (events: Reading[]) => {
    const last = events[events.length - 1];
    return last ? number(events.length) + " · latest " + clock(last.at) : "None shown";
  };
  const facts: Fact[] = [
    [byAccount ? "Account history" : "Source history", sources.audit === "limited" ? "Partial · 15 min" : "15 min · SAST"],
    ["Password or factor failures", mostRecent(failures)],
    ["Successful sign-ins", mostRecent(successes)],
  ];
  if (!byAccount) {
    facts.push(["Account aliases seen", number(new Set(matches.map(e => e.account).filter(Boolean)).size)]);
  } else {
    const activity = matches.filter(e => e.at > (r.last_at ?? r.event_at ?? r.window_end ?? r.at));
    const risky = activity.filter(e => ["document", "privilege", "denied"].includes(e.kind));
    const locked = activity.filter(e => ["restricted", "revoked", "unlocked", "release", "lock"].includes(e.kind));
    facts.push(["Source aliases seen", number(new Set(matches.map(e => e.source).filter(Boolean)).size)],
      ["Later documents / permissions / refusals", ["document", "privilege", "denied"].map(kind =>
        number(risky.filter(e => e.kind === kind).length)).join(" / ")]);
    if (locked.length) facts.push(["Later account controls", mostRecent(locked)]);
  }
  return facts;
}

const responses: Record<string, string> = {
  throttled: "Requests slowed", held: "Requests slowed and account put on hold",
  blocked: "Address blocked", locked: "Account locked", refused: "Request refused",
  recorded: "Recorded", observed: "Observed only",
};

export function eventFacts(r: Reading): Fact[] {
  const facts: Fact[] = [];
  if (r.kind !== "admin_outside_hours" && r.updated_at)
    facts.push(["Latest update", dateLabel(r.updated_at) + " · " + clock(r.updated_at) + " SAST"]);
  if (r.action) facts.push(["Recorded response", responses[r.action] ?? "Unknown"]);
  if (r.response) facts.push(["Request outcome", r.response === 401 ? "Sign-in required (401)" : "Forbidden (403)"]);
  if (r.event_at) facts.push(["Event time", dateLabel(r.event_at) + " · " + clock(r.event_at) + " SAST"]);
  if (r.window_end) {
    const start = r.window_end - (r.kind === "signin_spray" ? 900 : 3600);
    facts.push(["Scan window", dateLabel(start) + " " + clock(start) + " – " + dateLabel(r.window_end) + " " + clock(r.window_end) + " SAST"]);
  }
  if (r.areas?.length && r.kind !== "admin_outside_hours")
    facts.push(["Request area", [...(r.methods ?? []), ...r.areas].join(" · ")]);
  if (r.resource) facts.push(["Reads counted", r.resource], ["Hourly limit", number(r.budget)]);
  if (r.affected != null && r.kind !== "admin_outside_hours")
    facts.push([r.kind === "signin_spray" ? "Accounts with failures" : r.kind === "signin_many_addresses" ? "Source addresses"
      : r.kind === "dropped" ? "Detections omitted" : r.kind === "refusals" ? "Requests refused" : "Events affected", number(r.affected)]);
  return facts;
}

type Response = { check: string; action: string; verify: string; destination?: Destination };
export function response(r: Reading): Response {
  const plan = (check: string, action: string, verify: string, destination?: Destination): Response =>
    ({ check, action, verify, destination });
  if (r.feed === "edge") return plan(
    "Compare the same minute in Cloudflare and Operations. Check sign-in and Home failures.",
    "If dealers were blocked, ask the network owner to inspect the matching rule and hostname. Keep other protections in place.",
    "Confirm a legitimate request succeeds through that hostname and check the next traffic sample.");
  if (r.kind === "admin_outside_hours") return plan(
    r.affected && r.affected === r.renewals
      ? "These requests refreshed a session. Confirm the administrator had the app open. Look for separate changes in the audit trail."
      : "Match the request times, methods and areas to approved work. Use the original finding to identify the administrator.",
    "If the owner denies the session, escalate to the security operator to end it and check changes made during that time.",
    "Check for further unrecognised sign-ins and match any edits to the approved work before acknowledging.", "findings");
  if (r.kind.startsWith("trail_")) return plan(
    "Record the time and affected entries. Compare Trail health with the latest independent comparison.",
    "Preserve both histories and escalate gaps to the audit owner. Never replace an earlier copy to clear the warning.",
    "Require a fresh signed comparison and a separate explanation for missing entries.", "health");
  if (["privilege", "privilege_change", "password", "unlocked", "release"].includes(r.kind)) return plan(
    "Identify who made the change and whose access changed. Match the time to a recorded approval.",
    "If unapproved, ask a second operator to contain the account and reverse only the disputed access through administration.",
    "Confirm the approved permissions and check the audit trail for a later sign-in or further changes.", r.feed === "findings" ? "findings" : "audit");
  if (r.kind === "refusals") return plan(
    "Check a normal dealer request through the public site and compare the time with the last gateway deployment.",
    "If all visitors are affected, have the deployment owner verify the gateway and API settings together. Keep access checks enabled.",
    "Confirm the public route works and the next scan records no further burst of refusals.", "findings");
  if (r.kind === "dropped") return plan(
    "Check the audit trail for the same minute and compare with traffic in Operations.",
    "Preserve available logs and have the operator investigate the source of the spike.",
    "Check the next active minutes for new omissions. The missing events cannot be reconstructed here.", "audit");
  if (r.feed === "threats" || ["denied", "document", "unusual_downloads"].includes(r.kind)) return plan(
    "Match the time, request area and account to expected dealer work. Check which restrictions are still active.",
    r.kind === "budget" || r.kind === "rate"
      ? "Pause repeated retries. Check for a stuck screen or bulk task before asking the owner to try again."
      : "If access was unauthorised, preserve the evidence and ask a security operator to contain the verified account.",
    "Check a fresh reading for repeat activity and confirm the intended access with the dealership.", r.feed === "threats" ? "security" : "audit");
  if (["ack", "revoked", "restricted", "logout"].includes(r.kind)) return plan(
    "Match the time and account to the incident record.",
    "Confirm who is following up and whether any active sessions or outstanding changes still need review.",
    "Check the latest access records before closing the incident.", r.kind === "ack" ? "findings" : "audit");
  if (r.kind === "finding") return plan("Check the source finding at the displayed time.",
    "Assign an operator to review the original evidence before changing access.",
    "Record the cause and the outcome of the next check.", "findings");
  return plan(
    r.account ? "Compare sign-ins with the rejections and later activity below. Confirm the time with the account owner."
      : "Check the affected accounts separately. Several dealers may share a network. A matching source alone cannot identify a person.",
    "If the owner denies a successful sign-in, ask the security operator to end active sessions and secure the account.",
    "Confirm the owner can sign in safely and check for further unfamiliar access. A quiet period alone is inconclusive.",
    r.feed === "findings" ? "findings" : "audit");
}
