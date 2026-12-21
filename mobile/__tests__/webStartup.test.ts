import { expect, test } from "@jest/globals";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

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
