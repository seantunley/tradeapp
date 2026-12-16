// Offline only. Run with sharp 0.34.5 available to Node. No network or runtime dependency.
/* global __dirname */
const fs = require("node:fs");
const { createHash } = require("node:crypto");
const path = require("node:path");
const root = path.resolve(__dirname, "..");
const assets = path.join(root, "assets");
const output = path.join(assets, "picker");
const registry = fs.readFileSync(path.join(root, "src/redesign/give/pickLogos.ts"), "utf8");
const logos = [...registry.matchAll(/\["([^"]+)", require\("@\/assets\/([^"]+)"\)\]/g)];
const side = Math.ceil(Math.sqrt(logos.length)), w = 164, h = 130;
const dark = JSON.parse(registry.match(/export const darkBadge = .*?=> (\[.*?\])/)[1]);

if (!logos.length || logos.length !== registry.split("require(").length - 1 ||
    new Set(logos.map(m => m[1])).size !== logos.length) throw new Error("Check badge registry");

// Jest can verify the checked-in sheet without installing the offline encoder.
function sheetManifest() {
  const inputs = createHash("sha256");
  for (const [, name, file] of logos) {
    inputs.update(JSON.stringify([name, file, dark.includes(name)]));
    inputs.update(fs.readFileSync(path.join(assets, file)));
  }
  const sheet = fs.readFileSync(path.join(output, "makes.webp"));
  return { side, names: logos.map(m => m[1]), inputsSha256: inputs.digest("hex"),
    sheetSha256: createHash("sha256").update(sheet).digest("hex") };
}

async function build() {
  const sharp = require("sharp");
  fs.mkdirSync(output, { recursive: true });
  const tiles = [];
  for (const [i, [, name, file]] of logos.entries()) {
    const background = dark.includes(name) ? "#12212d" : "#ffffff";
    const input = await sharp(path.join(assets, file)).flatten({ background })
      .resize(w - 8, h - 8, { fit: "contain", background })
      .extend({ top: 4, bottom: 4, left: 4, right: 4, background }).png().toBuffer();
    tiles.push({ input, left: i % side * w, top: Math.floor(i / side) * h });
  }
  await sharp({ create: { width: side * w, height: side * h, channels: 3, background: "white" } })
    .composite(tiles).webp({ quality: 81, effort: 6 }).toFile(path.join(output, "makes.webp"));
  const grid = sheetManifest();
  fs.writeFileSync(path.join(output, "makes.json"), JSON.stringify(grid, null, 2) + "\n");
  for (const name of ["hilux-white", "x3", "polo", "merc"]) {
    await sharp(path.join(assets, "images/stock", name + ".jpg")).resize(384, 384)
      .jpeg({ quality: 80, mozjpeg: true }).toFile(path.join(output, name + ".jpg"));
  }
  await sharp(path.join(assets, "images/logo-tradeapp.png")).resize({ width: 320 })
    .png({ palette: true }).toFile(path.join(output, "tradeapp.png"));
}
module.exports = { sheetManifest };
if (require.main === module) build().catch(error => { console.error(error); process.exitCode = 1; });
