// Vercel's Ignored Build Step (#1171): exit 0 skips the build, exit 1 builds. Unknown always builds.
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const script = resolve(__dirname, "../scripts/vercel-ignore.sh");
let repo: string;
let first: string;
let backendOnly: string;
let webChange: string;

const git = (...args: string[]) =>
  execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd: repo }).toString().trim();
const commit = (file: string, text: string) => {
  writeFileSync(join(repo, file), text);
  git("add", ".");
  git("commit", "-q", "-m", file);
  return git("rev-parse", "HEAD");
};
const run = (ref: string | undefined, previous: string | undefined, at: string) => {
  git("checkout", "-q", at);
  const env: NodeJS.ProcessEnv = { ...process.env };
  delete env.VERCEL_GIT_COMMIT_REF;
  delete env.VERCEL_GIT_PREVIOUS_SHA;
  if (ref !== undefined) env.VERCEL_GIT_COMMIT_REF = ref;
  if (previous !== undefined) env.VERCEL_GIT_PREVIOUS_SHA = previous;
  return spawnSync("sh", [script], { cwd: join(repo, "mobile"), env }).status;
};

beforeAll(() => {
  repo = mkdtempSync(join(tmpdir(), "vercel-ignore-"));
  mkdirSync(join(repo, "mobile"));
  mkdirSync(join(repo, "backend"));
  git("init", "-q");
  first = commit("mobile/app.txt", "1");
  backendOnly = commit("backend/api.txt", "1");
  commit("backend/api.txt", "2");
  webChange = commit("mobile/app.txt", "2");
});
afterAll(() => rmSync(repo, { recursive: true, force: true }));

const SKIP = 0;
const BUILD = 1;

test("a named branch other than main is skipped", () => {
  expect(run("feat/x", first, webChange)).toBe(SKIP);
});
test("main is skipped when mobile/ is unchanged since the last deployed commit", () => {
  expect(run("main", first, backendOnly)).toBe(SKIP);
});
test("main builds when mobile/ changed, also across several commits", () => {
  expect(run("main", first, webChange)).toBe(BUILD);
  expect(run("main", backendOnly, webChange)).toBe(BUILD);
});
test("no branch name builds, with or without a previous commit", () => {
  expect(run("", first, webChange)).toBe(BUILD);
  expect(run(undefined, first, webChange)).toBe(BUILD);
  expect(run(undefined, undefined, webChange)).toBe(BUILD);
});
test("main with a missing or unreachable previous commit builds", () => {
  expect(run("main", "", backendOnly)).toBe(BUILD);
  expect(run("main", undefined, backendOnly)).toBe(BUILD);
  expect(run("main", "0123456789abcdef0123456789abcdef01234567", backendOnly)).toBe(BUILD);
});
test("vercel.json runs this script", () => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  expect(require("../vercel.json").ignoreCommand).toBe("sh scripts/vercel-ignore.sh");
});
