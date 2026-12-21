import { expect, test } from "@jest/globals";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

test("the public shell shows inert navigation placeholders before the app loads", () => {
  const html = readFileSync(join(__dirname, "../public/index.html"), "utf8");
  const root = html.slice(html.indexOf('<div id="root">'), html.indexOf("</body>"));
  expect(root).toContain('role="status" aria-live="polite"');
  expect(root).not.toMatch(/<(?:a|button|input|form|script|nav)\b|tabindex|\/api\/|\bon\w+=/i);
  expect(html).toMatch(/\.boot::before, \.boot::after \{ content: "";/);
  expect(html).toMatch(/\.boot::after \{ bottom: calc\(\d+px \+ env\(safe-area-inset-bottom\)\)/);
  expect(html).toMatch(/@media \(min-width: \d+px\) \{\s*\.boot::after \{ top:/);
});

test("web startup preloads hashed layouts once and leaves route scripts alone", () => {
  const root = mkdtempSync(join(tmpdir(), "tradeapp-web-"));
  try {
    const dir = join(root, "_expo/static/js/web");
    mkdirSync(dir, { recursive: true });
    const index = join(root, "index.html");
    writeFileSync(index, "<head></head>");
    const hash = "a".repeat(32);
    for (const name of [`_layout-${hash}.js`, "_layout-dev.js", `cover-${hash}.js`]) {
      writeFileSync(join(dir, name), "");
    }
    const run = () => execFileSync(process.execPath, [join(__dirname, "../scripts/preload-layouts.mjs"), root]);
    run();
    run();
    expect(readFileSync(index, "utf8").replace(/\n */g, "")).toBe(
      `<head><link rel="preload" as="script" href="/_expo/static/js/web/_layout-${hash}.js" /></head>`,
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
