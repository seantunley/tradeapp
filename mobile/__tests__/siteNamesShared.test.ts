/** The market estimate names cars on the server, by the same rules as the app (#1582). Its tables are a copy of the app's,
 *  and both sides are checked on every car in the catalogue: this file against the app, test_site_names.py against the
 *  server. After changing a table or a rule, write both files again with
 *  `UPDATE_SITE_NAMES=1 node node_modules/jest/bin/jest.js __tests__/siteNamesShared.test.ts` and run both tests. */
import { expect, it } from "@jest/globals";
import crypto from "crypto";
import fs from "fs";
import path from "path";
import zlib from "zlib";

import { AUTOTRADER_ALIASES, AUTOTRADER_CATALOGUE } from "@/src/data/autotraderCatalogue";
import { WEBUYCARS_ALIASES, WEBUYCARS_CATALOGUE } from "@/src/data/webuycarsCatalogue";
import { siteNames } from "@/src/features/vehicle/liveListingsNames";
import { FILED } from "@/src/features/vehicle/siteModel";

const backend = path.join(__dirname, "../../backend");
const read = (file: string) => JSON.parse(fs.readFileSync(path.join(backend, file), "utf8"));
const shared = (file: string, now: unknown) => {
  if (process.env.UPDATE_SITE_NAMES) fs.writeFileSync(path.join(backend, file), JSON.stringify(now, null, 1) + "\n");
  expect(read(file)).toEqual(now);
};

type Car = [make: string, model: string, derivative: string];
const TYPED: Car[] = [ // as a dealer types them, beside the catalogue's own
  ["vw", "polo", "1.0 tsi"], ["Mercedes", "C-Class", "C200"], ["great wall", "Steed", "2.0"], ["A New Make", "a new-model", ""],
  ["TOYOTA", "LAND CRUISER / LEXUS", "LAND CRUISER 200 V8 4.5D VX-R A/T"], ["BMW", "i3/i8/iX", "AMG X"], ["", "Polo", ""], ["BMW", "(F30)", ""],
];

it("the server has the app's tables", () => {
  shared("services/site_models.json", {
    models: { autotrader: AUTOTRADER_CATALOGUE, webuycars: WEBUYCARS_CATALOGUE },
    aliases: { autotrader: AUTOTRADER_ALIASES, webuycars: WEBUYCARS_ALIASES },
    filed: FILED.map(([make, car, names]) => [make, car.source, names]),
  });
});

it("every car's names are the ones the server is checked against", () => {
  const rows: { make: string; model: string; derivative: string }[] =
    JSON.parse(zlib.gunzipSync(fs.readFileSync(path.join(backend, "vehicle_specs_kredo.json.gz"))).toString("utf8"));
  const cars = [...new Map(rows.map((r): [string, Car] => [[r.make, r.model, r.derivative].join("|"), [r.make, r.model, r.derivative]])).values()];
  const named = ([make, model, derivative]: Car) => (["autotrader", "webuycars"] as const).map((site) => {
    const n = siteNames(site, make, model, derivative);
    return n && `${n.make}|${n.model}`;
  });
  const lines = cars.map((car) => [...car, ...named(car)].join("\t"));
  shared("tests_docstore/fixtures/site_names.json", {
    cars: cars.length,
    sha256: crypto.createHash("sha256").update(lines.join("\n")).digest("hex"),
    // Enough of them in full to see what differs when the whole doesn't match.
    cases: [...TYPED, ...cars.filter((_, i) => i % 97 === 0)].map((car) => [...car, ...named(car)]),
  });
});
