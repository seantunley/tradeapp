// ci-changes.sh: which jobs a pull request needs. Tests the final outputs. Run: node --test <this file>
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";

const script = join(dirname(fileURLToPath(import.meta.url)), "ci-changes.sh");
const repo = mkdtempSync(join(tmpdir(), "ci-changes-"));
after(() => rmSync(repo, { recursive: true, force: true }));

const git = (...args) =>
  execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd: repo }).toString().trim();
const commit = (message) => (git("add", "-A"), git("commit", "-q", "-m", message), git("rev-parse", "HEAD"));
const jobs = (base, head) =>
  execFileSync("sh", [script, base, head], { cwd: repo, stdio: ["ignore", "pipe", "ignore"] }).toString().trim();
const all = "backend=true\napp=true\nweb=true";
const none = "backend=false\napp=false\nweb=false";
const code = "backend=true\napp=true\nweb=false"; // backend or other code; mobile/ untouched, so no web export
const branch = (from, message, change) => (git("checkout", "-q", from), change(), commit(message));
const long = "enough text in this file for Git to detect a rename when it moves\n";

for (const dir of ["mobile/src", "mobile/assets", "backend", "docs"]) mkdirSync(join(repo, dir), { recursive: true });
git("init", "-q");
writeFileSync(join(repo, "mobile/src/app.txt"), long);
writeFileSync(join(repo, "backend/api.txt"), long);
writeFileSync(join(repo, "docs/guide.md"), long);
const base = commit("base");

const docsOnly = branch(base, "docs only", () => writeFileSync(join(repo, "docs/guide.md"), long + "more\n"));
const docsDeleted = branch(base, "docs deleted", () => git("rm", "-q", "docs/guide.md"));
const mobileToDocs = branch(base, "mobile to docs", () => git("mv", "mobile/src/app.txt", "docs/app.txt"));
const backendToDocs = branch(base, "backend to docs", () => git("mv", "backend/api.txt", "docs/api.txt"));
const docsToBackend = branch(base, "docs to backend", () => git("mv", "docs/guide.md", "backend/guide.md"));
const backendDeleted = branch(base, "backend deleted", () => git("rm", "-q", "backend/api.txt"));
const mixed = branch(base, "mixed", () => {
  writeFileSync(join(repo, "docs/guide.md"), long + "more\n");
  writeFileSync(join(repo, "backend/api.txt"), long + "more\n");
});
const appOnly = branch(base, "app only", () => writeFileSync(join(repo, "mobile/src/app.txt"), long + "more\n"));

test("a docs-only change skips the backend, app and web jobs", () => assert.equal(jobs(base, docsOnly), none));
test("a deleted doc is still docs-only", () => assert.equal(jobs(base, docsDeleted), none));
test("a file moved from mobile/ into docs/ runs everything that mobile/ needs", () =>
  assert.equal(jobs(base, mobileToDocs), all));
test("a file moved from backend/ into docs/ runs the backend and app tests", () => assert.equal(jobs(base, backendToDocs), code));
test("a file moved from docs/ into backend/ runs the backend and app tests", () => assert.equal(jobs(base, docsToBackend), code));
test("a deleted backend file runs the backend and app tests", () => assert.equal(jobs(base, backendDeleted), code));
test("docs plus code runs the backend and app tests", () => assert.equal(jobs(base, mixed), code));
test("an app-only change skips only the backend", () =>
  assert.equal(jobs(base, appOnly), "backend=false\napp=true\nweb=true"));
test("a commit that can't be found runs everything", () =>
  assert.equal(jobs("0123456789abcdef0123456789abcdef01234567", docsOnly), all));
test("no commits (not a pull request) runs everything", () => assert.equal(jobs("", ""), all));
test("an empty diff runs everything", () => assert.equal(jobs(docsOnly, docsOnly), all));
