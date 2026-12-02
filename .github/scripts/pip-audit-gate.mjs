// The Python side of the audit gate (#102), held to the same rules as yarn-audit-gate.mjs. Fails when pip-audit
// reports an advisory that is not an accepted, unexpired exception in .github/audit-exceptions.json (`python`).
// pip-audit gives no severity, so every advisory blocks; an exception matches the advisory's id (or an alias) and
// the package, and its `severity` field records the advisory's own rating for the reader.
//
// Fail closed: the run counts only when pip-audit exited normally with the code its findings imply (0 none, 1 some),
// its stdout is the JSON report with every dependency audited (none skipped), and every exception is complete and
// unexpired. Unused exceptions are reported, as on the mobile side.
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

import { EXCEPTION_FIELDS, isIsoDate } from "./yarn-audit-gate.mjs";

const text = (v) => typeof v === "string" && v.trim() !== "";
const norm = (name) => String(name).toLowerCase().replace(/[-_.]+/g, "-"); // PEP 503 names

/** The verdict for one pip-audit run (pure, so every failure mode is tested). */
export function evaluate(output, exit, exceptions, today) {
  const problems = [];
  const notes = [];
  if (exit?.error) problems.push(`pip-audit could not run: ${exit.error.code || exit.error.message}`);
  if (exit?.signal) problems.push(`pip-audit was stopped (${exit.signal})`);
  let report = null;
  try {
    report = JSON.parse(String(output || ""));
  } catch {
    problems.push(`unreadable pip-audit output: ${String(output || "").slice(0, 160)}`);
  }
  const deps = Array.isArray(report?.dependencies) ? report.dependencies : null;
  if (report && !deps) problems.push("the pip-audit report has no dependency list: treat as failed, not as clean");
  const found = []; // {pkg, id, aliases}
  for (const d of deps || []) {
    if (!text(d?.name)) problems.push("a dependency without a name");
    else if (d.skip_reason) problems.push(`${d.name} was not audited: ${d.skip_reason}`);
    else if (!Array.isArray(d.vulns)) problems.push(`${d.name} has no advisory list`);
    else for (const v of d.vulns) {
      if (!text(v?.id)) problems.push(`an advisory for ${d.name} without an id`);
      else found.push({ pkg: d.name, id: v.id, aliases: Array.isArray(v.aliases) ? v.aliases : [], fix: v.fix_versions });
    }
  }
  if (deps && deps.length === 0) problems.push("pip-audit listed no dependencies: treat as failed, not as clean");
  if (deps && !exit?.error && !exit?.signal && exit?.status !== (found.length ? 1 : 0))
    problems.push(`pip-audit exited ${exit?.status}, but its report means ${found.length ? 1 : 0}: the audit itself failed`);

  const usable = exceptions.filter((ex) => {
    const missing = EXCEPTION_FIELDS.filter((f) => !text(ex?.[f]));
    if (missing.length) problems.push(`exception ${text(ex?.id) ? ex.id : "?"} is missing ${missing.join(", ")}`);
    else if (!isIsoDate(ex.expires)) problems.push(`exception ${ex.id}: expiry ${JSON.stringify(ex.expires)} is not a YYYY-MM-DD date`);
    else if (ex.expires < today) problems.push(`exception for ${ex.package} ${ex.id} expired on ${ex.expires}`);
    else return true;
    return false;
  });
  const covers = (ex, f) => norm(ex.package) === norm(f.pkg) && (ex.id === f.id || f.aliases.includes(ex.id));
  let accepted = 0;
  for (const f of found) {
    if (usable.some((ex) => covers(ex, f))) accepted += 1;
    else problems.push(`${f.pkg} ${f.id}${f.aliases.length ? ` (${f.aliases.join(", ")})` : ""}: fixed in ${(f.fix || []).join(", ") || "no release yet"}`);
  }
  if (deps) for (const ex of usable) if (!found.some((f) => covers(ex, f))) notes.push(`note: exception ${ex.id} (${ex.package}) is no longer needed; remove it`);
  return { ok: problems.length === 0, problems, notes, counts: { advisories: found.length, accepted, audited: (deps || []).length } };
}

function runAudit() {
  const r = spawnSync("uvx", ["pip-audit", "-r", "backend/requirements.txt", "--no-deps", "--disable-pip",
    "--progress-spinner", "off", "--format", "json"], { encoding: "utf8", maxBuffer: 64 * 1024 * 1024, timeout: 600_000 });
  if (r.stderr) process.stderr.write(r.stderr);
  return { output: r.stdout, exit: { status: r.status, signal: r.signal, error: r.error } };
}

if (import.meta.url === pathToFileURL(process.argv[1] || "").href) {
  const exceptions = JSON.parse(readFileSync(new URL("../audit-exceptions.json", import.meta.url), "utf8")).python;
  const { output, exit } = runAudit();
  const verdict = evaluate(output, exit, exceptions, new Date().toISOString().slice(0, 10));
  verdict.notes.forEach((n) => console.log(n));
  console.log(`audited: ${verdict.counts.audited} packages; advisories: ${verdict.counts.advisories}, covered by accepted exceptions: ${verdict.counts.accepted}`);
  if (!verdict.ok) {
    console.error("Audit gate failed:\n  " + verdict.problems.join("\n  "));
    process.exit(1);
  }
}
