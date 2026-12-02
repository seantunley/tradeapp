// Fails when `yarn audit` reports a high or critical advisory that is not an accepted, unexpired exception in
// .github/audit-exceptions.json (PR #32 review, R32-14). Run from mobile/. Covers dependencies and devDependencies
// (build and lint tools run in CI and on developers' machines).
//
// Fail closed (#94, #95 review): the run counts only when every part of it agrees.
//  - yarn exited normally: no spawn failure, signal or timeout.
//  - stdout is JSON lines, and the last one is the only `auditSummary`, with five non-negative integer counts.
//  - the summary's high and critical counts equal the advisory rows listed (one row per advisory and path).
//  - the exit code is exactly the severity bitmask the summary implies (1 info, 2 low, 4 moderate, 8 high,
//    16 critical), so a yarn error (which also exits non-zero) can't pass as findings.
//  - an exception matches the advisory's id, package and severity, and expires on a real YYYY-MM-DD date.
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

const SEVERE = ["high", "critical"];
const BITS = { info: 1, low: 2, moderate: 4, high: 8, critical: 16 };
const IGNORED = new Set(["warning", "info"]); // yarn's notices; anything else unexpected fails

const isCount = (n) => Number.isSafeInteger(n) && n >= 0;
const text = (v) => typeof v === "string" && v.trim() !== "";
export const EXCEPTION_FIELDS = ["id", "package", "severity", "reason", "scope", "owner", "expires"];

/** A real calendar date written YYYY-MM-DD (2027-02-30 is not one). */
export function isIsoDate(s) {
  if (typeof s !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const d = new Date(s + "T00:00:00Z");
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s; // 2027-13-01 is NaN, never a throw
}

/** The verdict for one audit run: its stdout, how the process ended ({status, signal, error}), the exceptions and
 * today's date. Pure, so every failure mode is tested. */
export function evaluate(output, exit, exceptions, today) {
  const problems = [];
  const notes = [];
  const rows = []; // high/critical advisory rows
  const listedPaths = new Set(); // advisory + path: yarn lists each once
  const summaries = [];
  const lines = String(output || "").split("\n").filter((l) => l.trim());
  if (exit?.error) problems.push(`yarn audit could not run: ${exit.error.code || exit.error.message}`);
  if (exit?.signal) problems.push(`yarn audit was stopped (${exit.signal})`);
  lines.forEach((line, i) => {
    let row;
    try {
      row = JSON.parse(line);
    } catch {
      problems.push(`unreadable audit output: ${line.slice(0, 120)}`);
      return;
    }
    if (row?.type === "auditAdvisory") {
      const a = row.data?.advisory;
      const path = row.data?.resolution?.path;
      if (!text(a?.github_advisory_id) || !text(a?.module_name) || !Object.hasOwn(BITS, a?.severity) || !text(path))
        problems.push("an advisory row without an id, package, known severity or path");
      else if (listedPaths.has(a.github_advisory_id + " " + path)) problems.push(`advisory ${a.github_advisory_id} listed twice for ${path}`);
      else {
        listedPaths.add(a.github_advisory_id + " " + path);
        if (SEVERE.includes(a.severity)) rows.push(a);
      }
    } else if (row?.type === "auditSummary") {
      summaries.push({ data: row.data, last: i === lines.length - 1 });
    } else if (row?.type === "error") {
      problems.push(`yarn audit error: ${String(row.data).slice(0, 200)}`);
    } else if (!IGNORED.has(row?.type)) {
      problems.push(`unexpected audit output: ${line.slice(0, 120)}`);
    }
  });

  const summary = summaries.length === 1 && summaries[0].last ? summaries[0].data?.vulnerabilities : null;
  const valid = summary && typeof summary === "object" && Object.keys(summary).sort().join() === Object.keys(BITS).sort().join()
    && Object.values(summary).every(isCount);
  if (summaries.length !== 1) problems.push(`expected exactly one audit summary, got ${summaries.length}: treat as failed, not as clean`);
  else if (!summaries[0].last) problems.push("the audit summary is not the last line: the output is incomplete");
  else if (!valid) problems.push(`the audit summary's counts are missing or not whole numbers: ${String(JSON.stringify(summary)).slice(0, 160)}`);
  if (valid) {
    for (const sev of SEVERE) {
      const listed = rows.filter((a) => a.severity === sev).length;
      if (summary[sev] !== listed) problems.push(`the summary counts ${summary[sev]} ${sev} but ${listed} were listed`);
    }
    const expected = Object.entries(BITS).reduce((m, [sev, bit]) => (summary[sev] > 0 ? m | bit : m), 0);
    if (!exit?.error && !exit?.signal && exit?.status !== expected)
      problems.push(`yarn exited ${exit?.status}, but its summary means ${expected}: the audit itself failed`);
  }

  const usable = exceptions.filter((ex) => {
    const missing = EXCEPTION_FIELDS.filter((f) => !text(ex?.[f]));
    if (missing.length) problems.push(`exception ${text(ex?.id) ? ex.id : "?"} is missing ${missing.join(", ")}`);
    else if (!SEVERE.includes(ex.severity)) problems.push(`exception ${ex.id}: severity must be high or critical`);
    else if (!isIsoDate(ex.expires)) problems.push(`exception ${ex.id}: expiry ${JSON.stringify(ex.expires)} is not a YYYY-MM-DD date`);
    else if (ex.expires < today) problems.push(`exception for ${ex.package} ${ex.id} expired on ${ex.expires}`);
    else return true;
    return false;
  });
  const covers = (ex, a) => ex.id === a.github_advisory_id && ex.package === a.module_name && ex.severity === a.severity;
  const seen = new Set();
  let accepted = 0;
  for (const a of rows) {
    if (usable.some((ex) => covers(ex, a))) accepted += 1;
    else if (!seen.has(a.github_advisory_id + a.module_name)) {
      seen.add(a.github_advisory_id + a.module_name);
      problems.push(`${a.severity} ${a.module_name} ${a.github_advisory_id}: ${a.title} (fixed in ${a.patched_versions})`);
    }
  }
  if (valid) for (const ex of usable) if (!rows.some((a) => covers(ex, a))) notes.push(`note: exception ${ex.id} (${ex.package}) is no longer needed; remove it`);
  return { ok: problems.length === 0, problems, notes, counts: { severe: rows.length, accepted } };
}

function runAudit() {
  const groups = process.platform === "win32" ? '"dependencies devDependencies"' : "dependencies devDependencies"; // one argument
  const r = spawnSync("npx", ["--yes", "yarn@1.22.22", "audit", "--groups", groups, "--level", "high", "--json"],
    { encoding: "utf8", shell: process.platform === "win32", maxBuffer: 64 * 1024 * 1024, timeout: 300_000 });
  return { output: r.stdout, exit: { status: r.status, signal: r.signal, error: r.error } };
}

if (import.meta.url === pathToFileURL(process.argv[1] || "").href) {
  const exceptions = JSON.parse(readFileSync(new URL("../audit-exceptions.json", import.meta.url), "utf8")).mobile;
  const { output, exit } = runAudit();
  const verdict = evaluate(output, exit, exceptions, new Date().toISOString().slice(0, 10));
  verdict.notes.forEach((n) => console.log(n));
  console.log(`high/critical advisory rows: ${verdict.counts.severe}, covered by accepted exceptions: ${verdict.counts.accepted}`);
  if (!verdict.ok) {
    console.error("Audit gate failed:\n  " + verdict.problems.join("\n  "));
    process.exit(1);
  }
}
