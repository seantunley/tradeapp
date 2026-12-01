// Fails when `yarn audit` reports a high or critical advisory that is not an accepted, unexpired exception in
// .github/audit-exceptions.json (PR #32 review, R32-14). Run from mobile/.
//
// It must also fail when the audit itself didn't run properly (#94): yarn exits non-zero both for findings (a bitmask of
// severities) and for its own errors (network, registry, crash), so the exit code alone can't tell them apart. A
// complete run always ends with an `auditSummary` line; without it, or with any unreadable line, the gate fails.
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

const SEVERE = new Set(["high", "critical"]);

/** The verdict for one audit run. Pure, so every failure mode can be tested. */
export function evaluate(output, exceptions, today) {
  const problems = [];
  const notes = [];
  const found = new Map();
  let summary = null;
  for (const line of String(output || "").split("\n")) {
    if (!line.trim()) continue;
    let row;
    try {
      row = JSON.parse(line);
    } catch {
      problems.push(`unreadable audit output: ${line.slice(0, 120)}`);
      continue;
    }
    if (row.type === "auditAdvisory") {
      const a = row.data?.advisory;
      if (!a?.github_advisory_id || !a?.severity) problems.push("an advisory line without an id or severity");
      else if (SEVERE.has(a.severity)) found.set(a.github_advisory_id, a);
    } else if (row.type === "auditSummary") {
      summary = row.data;
    } else if (row.type === "error") {
      problems.push(`yarn audit error: ${String(row.data).slice(0, 200)}`);
    }
  }
  if (!summary || typeof summary.vulnerabilities !== "object") {
    problems.push("the audit did not complete (no summary): treat as failed, not as clean");
  } else {
    const severe = (summary.vulnerabilities.high || 0) + (summary.vulnerabilities.critical || 0);
    if (severe > 0 && found.size === 0) problems.push(`the summary counts ${severe} high/critical but none were listed`);
  }
  for (const [id, a] of found) {
    const ex = exceptions.find((x) => x.id === id);
    if (!ex) problems.push(`${a.severity} ${a.module_name} ${id}: ${a.title} (fixed in ${a.patched_versions})`);
  }
  for (const ex of exceptions) {  // expiry is checked whether or not the advisory still shows up
    if (!ex.expires || ex.expires < today) problems.push(`exception for ${ex.package} ${ex.id} expired on ${ex.expires}`);
    else if (summary && !found.has(ex.id)) notes.push(`note: exception ${ex.id} (${ex.package}) is no longer needed; remove it`);
  }
  const accepted = [...found.keys()].filter((id) => exceptions.some((x) => x.id === id)).length;
  return { ok: problems.length === 0, problems, notes, counts: { severe: found.size, accepted } };
}

function runAudit() {
  try {
    return execFileSync("npx", ["--yes", "yarn@1.22.22", "audit", "--groups", "dependencies", "--level", "high", "--json"],
      { encoding: "utf8", shell: process.platform === "win32", maxBuffer: 64 * 1024 * 1024, timeout: 300_000 });
  } catch (e) {
    // Findings make yarn exit non-zero; its output is still complete then and evaluate() reads it. A timeout, a
    // crash or a network failure leaves no summary, which evaluate() rejects.
    if (e.signal) console.error(`yarn audit was stopped (${e.signal})`);
    return e.stdout || "";
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] || "").href) {
  const exceptions = JSON.parse(readFileSync(new URL("../audit-exceptions.json", import.meta.url), "utf8")).mobile;
  const verdict = evaluate(runAudit(), exceptions, new Date().toISOString().slice(0, 10));
  verdict.notes.forEach((n) => console.log(n));
  console.log(`high/critical advisories: ${verdict.counts.severe}, accepted exceptions in use: ${verdict.counts.accepted}`);
  if (!verdict.ok) {
    console.error("Audit gate failed:\n  " + verdict.problems.join("\n  "));
    process.exit(1);
  }
}
