/** Every car in our catalogue is searched under a model name the site really has (#1582). A Range Rover Sport was
 *  searched as "Range Rover", so its 26 adverts were never found. */
import { describe, expect, it } from "@jest/globals";
import fs from "fs";
import path from "path";
import zlib from "zlib";

import { AUTOTRADER_CATALOGUE } from "@/src/data/autotraderCatalogue";
import { CARSCOZA_CATALOGUE } from "@/src/data/carscozaCatalogue";
import { WEBUYCARS_CATALOGUE } from "@/src/data/webuycarsCatalogue";
import { siteNames } from "@/src/features/vehicle/liveListingsNames";

type Row = { make: string; model: string; derivative: string; year_of_production: number | string };
const file = path.join(__dirname, "../../backend/vehicle_specs_kredo.json.gz");
const rows: Row[] = JSON.parse(zlib.gunzipSync(fs.readFileSync(file)).toString("utf8"));
const cars = [...new Map(rows.filter((r) => +r.year_of_production >= 2006)
  .map((r) => [[r.make, r.model, r.derivative].join("|"), r])).values()];

describe("the whole catalogue", () => {
  // The rest are cars the site had none of on 28 Dec 2026 (Cars.co.za: 29 Dec). A higher count means names stopped matching.
  it.each([
    ["autotrader" as const, AUTOTRADER_CATALOGUE, 412],
    ["webuycars" as const, WEBUYCARS_CATALOGUE, 606],
    ["carscoza" as const, CARSCOZA_CATALOGUE, 1353],
  ])("finds the car's own model name on %s", (site, names, most) => {
    expect(cars.length).toBeGreaterThan(5000);
    const missing = cars.filter((c) => {
      const n = siteNames(site, c.make, c.model, c.derivative);
      return !!n && !!names[n.make] && !names[n.make].includes(n.model);
    });
    expect(missing.length).toBeLessThanOrEqual(most);
  });
});

it.each([
  // Cars.co.za finds nothing under another spelling (#1607)
  ["VOLKSWAGEN", "TIGUAN ALLSPACE", "TIGUAN ALLSPACE 1.4 TSI LIFE DSG (110KW)", "Volkswagen/Tiguan Allspace"],
  ["VOLKSWAGEN", "T-CROSS", "T-CROSS 1.0 TSI COMFORTLINE", "Volkswagen/T-Cross"],
  ["LAND ROVER", "RANGE ROVER", "RANGE ROVER SPORT 3.0D SE (190KW)", "Land Rover/Range Rover Sport"],
  ["LAND ROVER", "DEFENDER / PUMA 110", "DEFENDER PUMA 110 SW", "Land Rover/Defender 110"],
  ["MERCEDES-BENZ", "GLC", "AMG GLC 43 4MATIC", "Mercedes-AMG/GLC"],
  ["MERCEDES-BENZ", "C-CLASS", "C200 AMG LINE A/T", "Mercedes-Benz/C-Class"],
  ["KIA", "K 2700", "K 2700 WORKHORSE P/U S/C", "Kia/K-Series Pick-Up"],
  ["MINI", "HATCH", "COOPER S A/T (F66)", "MINI/Hatch"],
  ["GAC Motor", "GS3", "GS3 EMZOOM 1.5T NOVA", "GAC/GS3 Emzoom"],
  ["vw", "polo", "1.0 tsi", "Volkswagen/Polo"],
])("Cars.co.za: %s %s, %s", (make, model, derivative, name) => {
  expect(Object.values(siteNames("carscoza", make, model, derivative)!).join("/")).toBe(name);
});

it.each([
  // our make, model and derivative; AutoTrader's name; WeBuyCars' name
  ["LAND ROVER", "RANGE ROVER", "RANGE ROVER SPORT 3.0D SE (190KW)", "Land Rover/Range Rover Sport", "Land Rover/Range Rover Sport"],
  ["LAND ROVER", "RANGE ROVER", "RANGE ROVER 4.4D HSE (250KW)", "Land Rover/Range Rover", "Land Rover/Range Rover"],
  ["LAND ROVER", "EVOQUE", "EVOQUE 2.0D S (132KW)", "Land Rover/Range Rover Evoque", "Land Rover/Evoque"],
  ["MINI", "HATCH", "COOPER S A/T (F66)", "Mini/Cooper", "Mini/Cooper"],
  ["MINI", "HATCH", "COOPER S A/T (F56)", "Mini/Hatch", "Mini/Cooper"],
  ["OPEL", "CORSA", "CORSA LITE 1.2T (74KW)", "Opel/Corsa", "Opel/Corsa"],
  ["VOLKSWAGEN", "UP!", "MOVE UP! 1.0 3DR", "Volkswagen/Up!", "Volkswagen/UP"],
  ["ABARTH", "500/695", "ABARTH 595 1.4T", "Abarth/595", "Abarth/500/695"],
  ["MG", "ZS", "ZS 1.5 LUXURY A/T", "MG/ZS", "MG/MG ZS"],
  ["CHERY", "OMODA", "OMODA C5 1.5T STYLE", "Omoda/C5", "Omoda/C5"], // "Omoda" is a model name on WeBuyCars too
  ["OMODA", "C7", "C7 1.6T LUXURY", "Omoda/C7", "Omoda/C7"],
])("%s %s, %s", (make, model, derivative, autotrader, webuycars) => {
  const name = (site: "autotrader" | "webuycars") => Object.values(siteNames(site, make, model, derivative)!).join("/");
  expect([name("autotrader"), name("webuycars")]).toEqual([autotrader, webuycars]);
});
