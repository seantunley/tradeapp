import type { Tone } from "../wall/readings";
import { clock, dateLabel, type Dataset } from "./model";

export type Comparison = {
  at: string;
  seal: number | null;
  count: number | null;
  outcome: "published" | "matched" | "mismatch" | "incomplete" | "failed" | "read_failed" | "write_uncertain";
};

export type AuditEvidence = {
  configured: boolean;
  running: boolean;
  job_failed: boolean;
  next_at: string | null;
  checked: number | null;
  signed: boolean | null;
  guarded: boolean;
  confirmed_at: string | null;
  uploads: { at: string | null; seal: number }[];
  comparisons: Comparison[];
};

export const resultLabel: Record<Comparison["outcome"], string> = {
  published: "Uploaded",
  matched: "Unchanged",
  mismatch: "Mismatch",
  failed: "Failed",
  incomplete: "Incomplete",
  read_failed: "Read unconfirmed",
  write_uncertain: "Write unconfirmed",
};

export function auditTime(value?: string | null) {
  const at = Date.parse(value ?? "") / 1000;
  return Number.isFinite(at) ? dateLabel(at) + " · " + clock(at, false) : "Unknown";
}

// R2 object credentials can prove a lock at read time, but cannot inspect its duration.
export function estimatedDays(end: number, modified?: string | null) {
  const age = end - Date.parse(modified ?? "") / 1000;
  if (!Number.isFinite(age) || age < 0) return null;
  return Math.max(0, Math.ceil(90 - age / 86400));
}

type Summary = { label: string; tone: Tone; message: string };
export function auditSummary(d: Dataset, held = false): Summary {
  const c = d.current, a = c?.audit, last = a?.comparisons[0]?.outcome;
  const warning = (label: string, message: string): Summary => ({ label, message, tone: "amber" });
  if (c?.integrity === "failed" || last === "mismatch" || last === "failed")
    return { label: last === "mismatch" ? "Mismatch" : "Failed", tone: "red",
      message: "Preserve both histories. Investigate the critical finding in Audit and logs before making changes." };
  if (held) return warning("On hold", "This reading is paused or stale. Resume or refresh the wall to check again.");
  if (!a) return warning("Unknown", "Independent storage details are unavailable from this server.");
  if (a.job_failed) return warning("Job failed", "The last verification job stopped. Check background jobs in Operations.");
  if (!a.configured && c?.integrity === "incomplete")
    return warning("Incomplete", "The local check could not verify the full trail. Independent storage is off. Open Trail health in Audit and logs.");
  if (!a.configured) return warning("Local only", "Independent storage is off. The local check cannot confirm the external copy.");
  if (last === "read_failed") return warning("Check R2", "R2 history or its lock could not be verified. Check storage access and retention.");
  if (last === "write_uncertain") return warning("Unconfirmed", "The upload or its read-back could not be confirmed. The next check will read R2 first.");
  if (c?.integrity === "incomplete" || last === "incomplete")
    return warning("Incomplete", "Review Trail health in Audit and logs. The signed trail could not be fully verified.");
  if (!last) return warning(a.running ? "Checking" : "Pending", "Waiting for this server’s first independent comparison.");
  const age = d.end - Date.parse(a.confirmed_at ?? "") / 1000;
  if (age > 36 * 3600) return warning("Overdue", "The last confirmed comparison is more than 36 hours old.");
  if (!Number.isFinite(age) || age < -60 || c?.integrity !== "ok" || !a.signed || !a.guarded ||
      (last !== "published" && last !== "matched"))
    return warning("Check trail", "Open Trail health in Audit and logs to check the signature, database guard and verification time.");
  if (a.running) return { label: "Checking", tone: "blue", message: "Verification is running. The last completed result is shown below." };
  return { label: "Matched", tone: "green", message: last === "published"
    ? "The signed trail matched R2. The new fingerprint was uploaded and verified."
    : "The signed trail matched R2. No new fingerprint was needed." };
}
