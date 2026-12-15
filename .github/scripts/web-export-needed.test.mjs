// web-export-needed.sh (#1171): "false" only on a proven empty diff under mobile/. Run: node --test <this file>
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";

const script = join(dirname(fileURLToPath(import.meta.url)), "web-export-needed.sh");
const repo = mkdtempSync(join(tmpdir(), "web-export-needed-"));
after(() => rmSync(repo, { recursive: true, force: true }));

const git = (...args) =>
  execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd: repo }).toString().trim();
const commit = (message) => (git("add", "-A"), git("commit", "-q", "-m", message), git("rev-parse", "HEAD"));
const needed = (base, head) => execFileSync("sh", [script, base, head], { cwd: repo }).toString().trim();

mkdirSync(join(repo, "mobile"));
mkdirSync(join(repo, "backend"));
git("init", "-q");
writeFileSync(join(repo, "mobile/app.txt"), "app\n");
writeFileSync(join(repo, "mobile/logo.txt"), "a logo with enough text for Git to detect a rename\n");
writeFileSync(join(repo, "backend/api.txt"), "1\n");
const base = commit("base");

writeFileSync(join(repo, "backend/api.txt"), "2\n");
const backendOnly = commit("backend only");

git("mv", "mobile/logo.txt", "backend/logo.txt");
const movedOut = commit("move a file out of mobile");

git("checkout", "-q", backendOnly);
writeFileSync(join(repo, "mobile/app.txt"), "app 2\n");
const webChange = commit("web change");

test("a backend-only change needs no web export", () => assert.equal(needed(base, backendOnly), "false"));
test("a change under mobile/ needs it", () => assert.equal(needed(base, webChange), "true"));
test("a file moved out of mobile/, contents unchanged, needs it", () =>
  assert.equal(needed(backendOnly, movedOut), "true"));
test("a commit that can't be found needs it", () =>
  assert.equal(needed("0123456789abcdef0123456789abcdef01234567", backendOnly), "true"));
test("missing commits need it", () => assert.equal(needed("", ""), "true"));
