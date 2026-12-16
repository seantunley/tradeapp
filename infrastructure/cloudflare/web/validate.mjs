// CI runs this without any deployment token, from mobile/.
import { resolve } from "node:path";
import { readFile } from "node:fs/promises";
import { prepare, config } from "./publish.mjs";
const { manifest } = await prepare(resolve("dist"));
const rules = config(JSON.parse(await readFile(new URL("./policy.json", import.meta.url),"utf8")), manifest);
if (rules.assets._headers.split("\n").some(line => line.length > 2000)) throw new Error("Header too long");
console.log("Validated", Object.keys(manifest).length, "public files for Workers Static Assets");
