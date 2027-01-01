import { type Alert, type Summary, type Series, when, age, labels } from "./model";
import { lastCapeReceipts } from "./capeReceipts";

const probes = ["vault", "web", "storage", "requests", "db", "ops", "billing", "redis", "kit"] as const;
export type Probe = (typeof probes)[number];
export function probeFor(key: string) {
  return probes.find(p => p === (key === "preflight" ? "vault" : key));
}

const workloads: Record<string, string> = {
  db: "TradeApp records", ops: "Operations history", billing: "Billing records",
  redis: "Billing queue state", kit: "Configuration and service recovery", points: "Recovery point selection",
  copy: "Offsite database and media capture", restore: "Isolated restore", verify: "Restore test",
  collect: "Retention inventory", journal: "Backup log integrity", events: "Job history",
  collector: "Backup monitoring", vault: "Offsite recovery", preflight: "Database and media capture",
  web: "Frontend recovery", spend: "Cost reporting",
};

export function responsePlan(s: Summary, alert: Alert) {
  const { source, problem, action, severity } = alert;
  const row = s.sources[source], d = row?.data;
  const workload = workloads[source] ?? labels[source] ?? "Backup coverage";
  const sample = (points?: Series) => points?.length ? when(points[points.length - 1][0]) : "No sample";
  const plan = (category: string, impact: string, evidence: string, next: string, verify: string) =>
    ({ category, impact, evidence, next, verify,
      color: severity === "critical" ? "red" : category === "Monitoring gap" || category === "Check due" ? "blue" : "amber" });
  if (s.cape) {
    const c = s.cape;
    const last = lastCapeReceipts(s);
    const checks: Record<string, string> = {
      vault: "Confirm both archive readbacks and the age of the protected copy.",
      restore: "Check all four databases, media hashes and billing Redis in an isolated restore.",
      web: "Match the restored web files against the active Cape Town release.",
      kit: "Verify independent key custody and record a configuration recovery drill.",
      points: "Record a successful manual Railway rehearsal using the Frankfurt copy.",
    };
    return plan(severity === "gap" ? "Monitoring gap" : "Recovery risk",
      source === "points" ? "Manual Railway recovery remains unconfirmed." : workload + " needs attention.",
      "Observation · " + when(c.at) + " / Last copy pass · " + when(last.copy) + " / Last drill pass · " + when(last.restore),
      action, checks[source] ?? "Refresh the overview and check the independent operations journal.");
  }
  const last = "Last successful read · " + when(row?.success) + " SAST";
  if (source === "storage" || source === "requests") {
    const daily = source === "storage";
    const healthyRead = row?.fresh && row.code === "ok";
    return plan("Monitoring gap", daily
      ? "Size and object charts may be incomplete. This does not indicate lost backups."
      : "Request visibility is incomplete. This does not establish a failed upload.",
      (healthyRead ? "" : last + ". Previous readings only. ") + (daily
        ? "Size · " + sample(d?.BucketSizeBytes) + " / Objects · " + sample(d?.NumberOfObjects)
        : "Requests · " + sample(d?.AllRequests) + " / Upload bytes · " + sample(d?.BytesUploaded)),
      !healthyRead ? action : daily
        ? "Check the bucket region and daily size and object metrics in CloudWatch. Allow for daily reporting. No request filter is needed."
        : "Compare recent S3 activity with the existing CloudWatch filter. Idle periods can be blank. Check the filter only if traffic was expected.",
      daily ? "Both daily series should have a sample within 72 hours. Check restore receipts separately."
        : "After normal activity, look for a request count within 30 minutes. Transfer charts can still be blank.");
  }
  if (["Access denied", "Reading unavailable or stale", "No collector configured"].includes(problem) ||
      ["events", "collector", "spend"].includes(source))
    return plan("Monitoring gap", workload + " cannot be confirmed from this reading. Check the independent evidence.",
      last, action, "Confirm a new successful read and then check the underlying workload separately.");
  if (source === "web") {
    const waiting = ["Latest build awaits a restore test", "Frontend restore test overdue"].includes(problem);
    const drill = problem.includes("drill");
    return plan(waiting || problem.includes("in progress") ? "Check due" : "Recovery risk",
      drill ? "The isolated recovery site needs checking. This report covers the drill only."
        : waiting && row?.fresh && row.code === "ok" && d?.archive_status === "passed"
        ? "The frontend archive passed. A restore test for this build is still due. This does not indicate a live site outage."
        : "The ability to restore the archived website needs confirmation. This alert does not test the running site.",
      "Archive · " + when(d?.latest) + " / Verification · " + when(d?.verify_at) + " SAST",
      waiting ? "In GitHub Actions, run Development frontend recovery on main. Choose verify and latest. Leave deploy unselected." : action,
      drill ? "Confirm a successful isolated drill for the intended release and test the isolated site."
        : "Confirm the archive and verification both passed for the same commit and digest, with verification in the last eight days.");
  }
  if (source === "preflight")
    return plan("Recovery risk", "Database capture may stop before media starts. Existing copies remain separate.",
      last, action, "Recheck reader access, then confirm a new copy and isolated restore for the same point.");
  if (source === "journal") return plan("Evidence risk", "Backup history may be unreliable. Pause recovery changes.",
    problem, action, "Confirm a clean integrity check against independent evidence before resuming.");
  if (["copy", "restore", "verify", "collect", "vault"].includes(source)) {
    const r = s.sources.vault?.data.recovery;
    const slow = problem === "Duration outside target";
    const event = s.history.find(e => e.source === "aws" && e.kind === source);
    return plan(slow ? "Performance" : "Recovery risk", workload + (slow
      ? " took longer than its target. Duration alone does not mean failure." : " needs review. Check the last usable point before retrying."),
      (event ? "Latest run · " + when(event.occurred) + " · " + event.result + ". " : "") +
      "Last recorded point · " + when(r?.point) + " / Restore · " + when(r?.restored), action,
      slow ? "Confirm the next completed run finishes inside its target." :
        "Check the final job receipt and confirm an isolated restore of the intended point before relying on it.");
  }
  const schedule = problem.includes("schedule") || problem.includes("Schedule");
  return plan(schedule ? "Check due" : "Recovery risk", workload + " · " + (schedule
    ? "Future automatic coverage is unconfirmed." : "Recoverability is at risk. This does not measure live availability."),
    d?.latest || d?.point ? "Latest recorded copy · " + age(d.latest ?? d.point, s.now) : last, action,
    schedule ? "Confirm an active schedule and the next retained copy." :
      "Refresh and confirm a retained point within its age target. Verify it in isolation before recovery.");
}

export function backupPerformance(s: Summary, paused: boolean) {
  const vault = s.sources.vault, r = vault?.data.recovery;
  const { age: ageHours, restore, task } = s.settings.limits;
  const valid = !paused && vault?.fresh && vault.code === "ok" && r?.point && r.restored && r.point <= s.now && r.restored <= s.now;
  const remaining = valid ? Math.ceil((r!.point! + ageHours[1] * 3600 - s.now) / 60) : null;
  const clock = remaining == null ? "Point age unconfirmed" : remaining <= 0 ? "Critical age reached"
    : Math.floor(remaining / 60) + "h " + remaining % 60 + "m to critical age";
  const duration = (kind: string, limit: number) => {
    const entry = s.history.find(e => e.source === "aws" && e.kind === kind && e.result === "passed");
    const seconds = entry?.detail.duration;
    return { run: entry?.run, text: seconds == null ? "No timing" : seconds + "s / " + limit + "s",
      warning: seconds != null && seconds >= limit };
  };
  return { clock, ageing: !!valid && s.now - r!.point! >= ageHours[0] * 3600,
    copy: duration("copy", task[0] * 60), restore: duration("restore", restore[0]) };
}
