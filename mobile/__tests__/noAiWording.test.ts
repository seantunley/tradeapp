/**
 * Owner's rule (5 December 2026, #378): nothing dealers or customers see mentions AI. Scans the app's source
 * (comments removed) for AI wording; only admin screens, for TradeAPP staff, may keep it. Code names in lower case
 * ("ai-market-analysis", toggleSection("ai")) don't match.
 */
import { expect, it } from "@jest/globals";
import fs from "fs";
import path from "path";

const ROOT = path.join(__dirname, "..");
const WORDS = /\bAI\b|ChatGPT|OpenAI|Gemini|\bGPT|\bLLM\b|[Aa]rtificial intelligence/;
// Admin-only screens (TradeAPP staff): their AI settings and wording may stay.
const ADMIN = [
  /^src\/features\/admin-/,
  /^src\/features\/operations\//,
  /^src\/components\/Admin/,
  /^src\/components\/admin\//,
  /^src\/components\/WebAdminDashboard\.tsx$/,
  /^app\/operations\.tsx$/,
  /^app\/\(app\)\/governance\.tsx$/,
];
// The privacy policy must name its processors: a company's name (OpenAI) is not AI wording (owner's rule).
const POLICY = "src/features/legal/privacyPolicy.ts";
const company = (f: string, line: string) => (f === POLICY ? line.replace(/\bOpenAI\b/g, "") : line);

function files(dir: string): string[] {
  return fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true }).flatMap((e) => {
    const rel = `${dir}/${e.name}`;
    if (e.isDirectory()) return files(rel);
    return /\.(ts|tsx)$/.test(e.name) ? [rel] : [];
  });
}

const withoutComments = (src: string) =>
  src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"'`\\])\/\/.*$/gm, "$1");

it("no dealer- or customer-facing source mentions AI", () => {
  const found = [...files("src"), ...files("app")]
    .filter((f) => !ADMIN.some((re) => re.test(f)))
    .flatMap((f) =>
      withoutComments(fs.readFileSync(path.join(ROOT, f), "utf8"))
        .split("\n")
        .filter((line) => WORDS.test(company(f, line)))
        .map((line) => `${f}: ${line.trim()}`),
    );
  expect(found).toEqual([]);
});
