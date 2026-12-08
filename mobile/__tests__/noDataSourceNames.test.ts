/** #386: dealer and customer screens never name a data source (TransUnion may be named). Admin and operations
 * screens may, and so may code identifiers (`isOutvinSupported`, `kredo_cartrust`): only prose names are looked for. */
import { expect, test } from "@jest/globals";
import fs from "fs";
import path from "path";
import { withoutSource } from "@/src/utils/dataSources";

const ROOT = path.join(__dirname, "..");
const ALLOWED = /admin|Admin|operations|partner-api|PartnerApi|kredo-api|dataSources\.ts/;
const NAMED = /\b(Kredo|KREDO|CarTrust|OutVIN|Outvin|Bimmervin|BimmerVIN|MBTools|MB Tools|Lightstone|CarVertical|Car Vertical|JLR|Whozhoo)\b|mbtools\.com|osh\.landrover|Land Rover OSH/;

function files(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((d) => {
    const p = path.join(dir, d.name);
    if (d.isDirectory()) return files(p);
    return /\.tsx?$/.test(d.name) ? [p] : [];
  });
}

const withoutComments = (src: string) =>
  src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"'`])\/\/.*$/gm, "$1");

test("no dealer or customer screen names a data source", () => {
  const found: string[] = [];
  for (const f of [...files(path.join(ROOT, "src")), ...files(path.join(ROOT, "app"))]) {
    const rel = path.relative(ROOT, f).split(path.sep).join("/");
    if (ALLOWED.test(rel)) continue;
    withoutComments(fs.readFileSync(f, "utf8")).split("\n").forEach((line, i) => {
      if (NAMED.test(line)) found.push(`${rel}:${i + 1}: ${line.trim().slice(0, 120)}`);
    });
  }
  expect(found).toEqual([]);
});

test("a saved message naming a source is replaced; others are kept", () => {
  expect(withoutSource("Kredo error: 500", "Try again")).toBe("Try again");
  expect(withoutSource("Bimmervin HTTP 502", "Try again")).toBe("Try again");
  expect(withoutSource(null, "Try again")).toBe("Try again");
  expect(withoutSource("No data for this VIN.", "Try again")).toBe("No data for this VIN.");
  expect(withoutSource("TransUnion values are unavailable.", "x")).toBe("TransUnion values are unavailable.");
});
