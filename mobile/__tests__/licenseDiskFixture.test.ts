/** #263 / #264: the app's offline disc decoder reads the backend's disc test set
 * (backend/tests_docstore/fixtures/licence_discs.json) exactly as the server parser does
 * (backend/tests_docstore/test_licence_disc_fixture.py): same field names, same values, so the two can't drift. */
import { expect, test } from "@jest/globals";
import fs from "fs";
import path from "path";
import { decodeLicenseDisk } from "@/src/utils/licenseDisk";

type Case = { name: string; raw: string; expected: Record<string, string | null> };
const FIXTURE = path.join(__dirname, "..", "..", "backend", "tests_docstore", "fixtures", "licence_discs.json");
const cases: Case[] = JSON.parse(fs.readFileSync(FIXTURE, "utf8")).cases;

test("hit rate per field over the shared disc test set, no misses", () => {
  const hits: Record<string, number> = {};
  const totals: Record<string, number> = {};
  const misses: string[] = [];
  for (const c of cases) {
    const got = decodeLicenseDisk(c.raw) as Record<string, unknown>;
    for (const [field, want] of Object.entries(c.expected)) {
      totals[field] = (totals[field] ?? 0) + 1;
      if ((got[field] ?? null) === want) hits[field] = (hits[field] ?? 0) + 1;
      else misses.push(`${c.name}: ${field} = ${JSON.stringify(got[field])}, expected ${JSON.stringify(want)}`);
    }
  }
  console.log(`app parser, hit rate per field over ${cases.length} discs:\n` + Object.keys(totals).sort()
    .map((f) => `  ${f.padEnd(15)} ${String(hits[f] ?? 0).padStart(3)}/${totals[f]}`).join("\n"));
  expect(misses).toEqual([]);
});

test("returns the server's field names only", () => {
  const d = decodeLicenseDisk(cases[0].raw);
  expect(Object.keys(d).sort()).toEqual(["colour", "description", "discNumber", "engineNo", "expiryDate", "licenseNumber",
    "make", "model", "raw", "registerNumber", "registration", "vin"]);
});
