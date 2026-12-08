// The app's own site names for each car, from the app's own code (siteNames, as the vehicle screen calls it), for
// backend/scripts/listings_check.py --names (#663 review: the measure uses what the app searches today, never older
// saved names or a backend approximation).
//
//   node scripts/site-names.cjs cars.json > names.json
//
// cars.json: listings_check.py --export-cars (a list of {id, make_name, model_name, derivative_name}).
// names.json: {car id: {site: {make, model}}}. The app's TypeScript is transpiled on load; nothing is changed.
/* global __dirname */
const fs = require("fs");
const path = require("path");
const Module = require("module");
const ts = require("typescript");

const root = path.resolve(__dirname, "..");
const resolve = Module._resolveFilename;
Module._resolveFilename = function (req, ...rest) {
  return resolve.call(this, req.startsWith("@/") ? path.join(root, req.slice(2)) : req, ...rest);
};
require.extensions[".ts"] = (m, file) => {
  const opts = { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, esModuleInterop: true };
  m._compile(ts.transpileModule(fs.readFileSync(file, "utf8"), { compilerOptions: opts }).outputText, file);
};
require.extensions[".png"] = (m) => { m.exports = 0; }; // the site logos: not needed for names

const { siteNames } = require(path.join(root, "src/features/vehicle/liveListingsNames.ts"));
const out = {};
for (const car of JSON.parse(fs.readFileSync(process.argv[2], "utf8"))) {
  out[car.id] = {};
  for (const site of ["autotrader", "webuycars"]) {
    const n = siteNames(site, car.make_name, car.model_name, car.derivative_name);
    if (n) out[car.id][site] = n;
  }
}
process.stdout.write(JSON.stringify(out, null, 1) + "\n");
