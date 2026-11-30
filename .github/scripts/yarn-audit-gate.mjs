// Fails when `yarn audit` reports a high or critical advisory that is not an accepted, unexpired exception in
// .github/audit-exceptions.json (PR #32 review, R32-14). Run from mobile/.
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";

const exceptions = JSON.parse(readFileSync(new URL("../audit-exceptions.json", import.meta.url), "utf8")).mobile;
const today = new Date().toISOString().slice(0, 10);
let out = "";
try {
  out = execFileSync("npx", ["--yes", "yarn@1.22.22", "audit", "--groups", "dependencies", "--level", "high", "--json"],
    { encoding: "utf8", shell: process.platform === "win32", maxBuffer: 64 * 1024 * 1024 });
} catch (e) {
  out = e.stdout || ""; // yarn audit exits non-zero when it finds anything
}
const found = new Map();
for (const line of out.split("\n")) {
  if (!line.includes('"auditAdvisory"')) continue;
  const a = JSON.parse(line).data.advisory;
  if (a.severity === "high" || a.severity === "critical") found.set(a.github_advisory_id, a);
}
const problems = [];
for (const [id, a] of found) {
  const ex = exceptions.find((x) => x.id === id);
  if (!ex) problems.push(`${a.severity} ${a.module_name} ${id}: ${a.title} (fixed in ${a.patched_versions})`);
  else if (ex.expires < today) problems.push(`exception for ${a.module_name} ${id} expired on ${ex.expires}`);
}
for (const ex of exceptions) {
  if (!found.has(ex.id)) console.log(`note: exception ${ex.id} (${ex.package}) is no longer needed; remove it`);
}
console.log(`high/critical advisories: ${found.size}, accepted exceptions in use: ${found.size - problems.length}`);
if (problems.length) {
  console.error("Unaccepted high/critical advisories:\n  " + problems.join("\n  "));
  process.exit(1);
}
