/** Read-only checks for the two held transitive updates (#911, #578). */
import { describe, expect, test } from "@jest/globals";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { qrGeometry } from "@/src/features/auth/qrGeometry";

const root = join(__dirname, "..");

describe("authenticator QR geometry", () => {
  const d = "M2 2.5h7m3 0h1m-11 1h1m5 0h1";
  const xml = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 41 41">' +
    '<path fill="#fff" d="M0 0h41v41h-41z"/><path stroke="#000" d="' + d + '"/></svg>\n';

  test("only the square viewBox and numeric run data reach the drawing primitive", () => {
    expect(qrGeometry(xml)).toEqual({ viewBox: "0 0 41 41", d });
  });

  test("absent, styled, non-geometric or oversized input leaves the manual key available", () => {
    for (const invalid of [
      null, undefined, "", xml.replace("41 41", "41 45"), xml.replace("41 41", "999 999"),
      xml.replace("<svg", '<svg style="display:block"'), xml.replace("</svg>", "<style/></svg>"),
      xml.replace(d, "not a QR path"), xml.replace(d, "M2 2.5h7" + "m1 0h2".repeat(25_000)),
    ]) expect(qrGeometry(invalid)).toBeNull();
  });
});

describe("dependency reachability", () => {
  test("only the reviewed parent packages request the held ranges", () => {
    // Yarn v1 writes each parent at column 0, followed by indented dependency edges.
    const lock = readFileSync(join(root, "yarn.lock"), "utf8");
    let parent = "";
    const selectors = new Set<string>();
    const legacyGlob = new Set<string>();
    for (const line of lock.split(/\r?\n/)) {
      if (/^[^\s#]/.test(line)) parent = line.replace(/^"/, "").split(/@(?=[^/]+$)/)[0];
      if (/^    css-what "/.test(line)) selectors.add(parent);
      if (/^    css-select "/.test(line)) selectors.add(parent);
      if (/^    glob "(?!\^14\.)/.test(line)) legacyGlob.add(parent);
    }
    expect([...selectors].sort()).toEqual(["css-select", "react-native-svg"]);
    expect([...legacyGlob].sort()).toEqual(["@jest/reporters", "jest-config", "jest-runtime", "test-exclude"]);
  });

  test("the Jest configuration rejects a brace-containing working directory before discovery", () => {
    const directory = mkdtempSync(join(tmpdir(), "mobile-test-{a,b}-"));
    try {
      const config = join(root, "jest.config.cjs");
      expect(spawnSync(process.execPath, [config], { cwd: root }).status).toBe(0);
      const refused = spawnSync(process.execPath, [config], { cwd: directory, encoding: "utf8" });
      expect(refused.status).toBe(1);
      expect(refused.stderr).toContain("working directory without braces");
    } finally {
      rmdirSync(directory);
    }
  });
});
