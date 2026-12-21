// Expo loads the layouts before resolving the selected route on every web launch.
// Advertise only content-addressed scripts. The router still owns execution.
import { readFile, readdir, writeFile } from "node:fs/promises";
import { join } from "node:path";

const root = process.argv[2];
const dir = "_expo/static/js/web";
const index = join(root, "index.html");
const html = await readFile(index, "utf8");
const links = (await readdir(join(root, dir)))
  .filter(name => /^_layout-[a-f0-9]{32}\.js$/.test(name))
  .sort()
  .map(name => `<link rel="preload" as="script" href="/${dir}/${name}" />`)
  .filter(link => !html.includes(link));
if (links.length && links.length <= 3) {
  await writeFile(index, html.replace("</head>", links.join("\n    ") + "\n  </head>"));
}
