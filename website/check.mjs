// node website/check.mjs: builds the website and fails on anything a visitor would trip over, or that our rules forbid.
import { spawnSync } from "node:child_process";
import { readFile, readdir, stat } from "node:fs/promises";
import { dirname, extname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const dist = join(here, "dist");
const problems = [];
const say = (page, text) => problems.push(`${page}: ${text}`);
const build = (args, env) => spawnSync(process.execPath, [join(here, "build.mjs"), ...args], { encoding: "utf8", env: { ...process.env, ...env } });
const all = (text, pattern) => [...text.matchAll(pattern)].map(match => match[1]);

// A production build needs a sign-in address, and refuses while any legal page is still a draft.
const sources = await Promise.all((await readdir(join(here, "src/pages"))).map(name => readFile(join(here, "src/pages", name), "utf8")));
const drafts = sources.filter(text => /^draft: /m.test(text)).length;
if (build(["--production"], { APP_URL: "" }).status === 0) say("build", "--production worked without APP_URL");
const live = build(["--production"], { APP_URL: "https://app.example" });
if ((live.status === 0) !== (drafts === 0)) say("build", `--production ${live.status === 0 ? "worked" : "failed"} with ${drafts} draft pages. ${live.stderr}`);

const preview = build([], { APP_URL: "https://app.example" });
if (preview.status !== 0) { console.error(preview.stderr); process.exit(1); }

const files = (await readdir(dist, { recursive: true, withFileTypes: true })).filter(entry => entry.isFile())
  .map(entry => "/" + relative(dist, join(entry.parentPath, entry.name)).replaceAll("\\", "/"));
const pages = new Map();
for (const file of files.filter(name => extname(name) === ".html")) pages.set(file.replace(/index\.html$/, ""), await readFile(join(dist, file), "utf8"));
for (const path of ["/", "/features/"]) {
  if (!pages.get(path)?.includes("Trust Report is billed once per car")) say(path, "missing Trust Report fee");
}
const home = pages.get("/") ?? "";
if (!home.includes("2.4 L diesel") || !home.includes("Rear-wheel drive")) say("/", "Hilux spec differs from car screen");
for (const path of ["/", "/what-is-cover/", "/llms.txt"]) {
  const text = (pages.get(path) ?? await readFile(join(dist, path), "utf8")).replace(/<[^>]+>/g, "");
  if (!text.includes("a month per dealership, VAT included.")) say(path, "missing VAT or dealership price basis");
}
if (!home.includes('"valueAddedTaxIncluded":true')) say("/", "structured price must include VAT");
if (home.includes("Accept highest")) say("/", "every responding dealer must be selectable");
const ids = new Map([...pages].map(([path, html]) => [path, all(html, /\sid="([^"]+)"/g)]));

// Ava's example has to understand what a dealer would type.
const [, words] = (await readFile(join(here, "src/site.js"), "utf8")).match(/<words>.*\n([\s\S]*?)\/\/ <\/words>/);
const understand = new Function("name", `${words}; return understand;`)(panel => panel);
for (const [said, want] of Object.entries({
  "2 dents on the bonnet": "bonnet Dents",
  "10 dents on the roof": "roof Dents",
  "Two dents on the bonnet, 1 800": "bonnet Dents 1800",
  "2 dents on the bonnet 1 800": "bonnet Dents 1800",
  "Rear bumper cracked 4.5k": "rear_bumper Needs replacing 4500",
  "Voorbuffer gebreek 4,5k": "front_bumper Needs replacing 4500",
  "Left rear door is dented R1 750": "left_rear_door Dents 1750",
  "Roof scratched, 2 thousand": "roof Scratches 2000",
  "Bonnet has no scratches": "bonnet ",
  "No scratches and dents on the bonnet": "bonnet ",
  "The bonnet isn’t dented": "bonnet ",
  "Nothing wrong with the roof": "roof ",
  "Die enjinkap is nie gekrap nie": "bonnet ",
  "Bonnet has no scratches but a dent": "bonnet Dents",
  "Bonnet scratched 900, not broken": "bonnet Scratches 900",
  "No dents on the bonnet, left front door scratched": "bonnet |left_front_door Scratches",
  "Ibhampa yangemuva iphukile": "rear_bumper Needs replacing",
  "Bonnet": "",
})) {
  const got = [...understand(said).found].map(([panel, [state, price]]) => `${panel} ${state}${price ? ` ${price}` : ""}`).join("|");
  if (got !== want) say("Ava", `"${said}" became "${got}", not "${want}"`);
}

const legal = ["/privacy/", "/terms/", "/trust-report-terms/", "/cookies/", "/access-to-information/"];
// Dealers and customers never read these words (CLAUDE.md). The privacy policy is the app's own text, so it is left out.
const banned = /\b(AI|ChatGPT|OpenAI|Gemini|artificial intelligence|language model|Kredo|OutVIN|CarTrust|Bimmervin|mbtools|Vincario|submissions?|buy-in)\b/gi;

for (const [path, html] of pages) {
  const once = (pattern, name) => { const n = html.match(pattern)?.length ?? 0; if (n !== 1) say(path, `${n} ${name}, not 1`); };
  once(/<h1[\s>]/g, "main headings");
  if (!/<title>[^<]+<\/title>/.test(html.split("</head>")[0])) say(path, "no title");
  once(/<meta name="description" content="[^"]+"/g, "descriptions");
  for (const id of new Set(ids.get(path).filter((id, i, list) => list.indexOf(id) !== i))) say(path, `two elements share the id "${id}"`);
  if (/\sstyle="|<style|\son[a-z]+="|<script(?![^>]*\ssrc=)(?![^>]*ld\+json)/.test(html)) say(path, "inline style or script, which the security policy blocks");
  for (const tag of html.match(/<img\b[^>]*>/g) ?? []) if (!/\salt="/.test(tag) || !/\swidth="/.test(tag) || !/\sheight="/.test(tag)) say(path, `picture without alt, width or height: ${tag.slice(0, 90)}`);
  for (const link of [...all(html, /\s(?:href|src|poster)="(\/[^"]*)"/g), ...all(html, /\ssrcset="([^"]+)"/g).flatMap(set => set.split(",").map(part => part.trim().split(" ")[0]))]) {
    const [target, anchor] = link.split("#");
    if (!pages.has(target) && !files.includes(target)) say(path, `link to nothing: ${link}`);
    else if (anchor && !ids.get(target)?.includes(anchor)) say(path, `no "${anchor}" on ${target}`);
  }
  for (const anchor of all(html, /\shref="#([^"]+)"/g)) if (!ids.get(path).includes(anchor)) say(path, `no "${anchor}" on this page`);
  for (const outside of all(html, /<(?:script|img|source|audio|video|iframe|link rel="(?:stylesheet|preload)")[^>]*\s(?:src|href)="(https?:[^"]+)"/g)) say(path, `loads ${outside} from another site`);
  if (!html.includes('href="https://app.example/login"')) say(path, "no Sign in link");
  const footer = html.slice(html.indexOf("<footer"));
  for (const page of legal) if (!footer.includes(`href="${page}"`)) say(path, `${page} is not in the footer`);
  if (path !== "/privacy/") {
    const words = html.replace(/<script[\s\S]*?<\/script>/g, " ").replace(/<[^>]+>/g, " ");
    for (const word of new Set(words.match(banned) ?? [])) say(path, `says "${word}"`);
  }
}

// Found by search engines and assistants, and closed to everything else.
const titles = [...pages].map(([path, html]) => [path, html.match(/<title>([^<]+)</)[1], html.match(/name="description" content="([^"]+)/)[1]]);
for (const [path, title, about] of titles) {
  if (titles.some(([other, ...same]) => other !== path && same.some((text, i) => text === [title, about][i]))) say(path, "shares its title or description with another page");
  if (path === "/404.html") continue;
  if (title.length > 80 || about.length < 40 || about.length > 165) say(path, `title of ${title.length} characters and description of ${about.length}`);
  const facts = pages.get(path).match(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/);
  const shown = pages.get(path).replace(/<script[\s\S]*?<\/script>/g, "").replace(/<[^>]+>/g, "").replace(/&quot;/g, '"').replace(/&amp;/g, "&").replace(/\s+/g, " ");
  try {
    for (const { mainEntity = [] } of JSON.parse(facts[1])["@graph"]) for (const { name, acceptedAnswer } of mainEntity)
      if (!shown.includes(name) || !shown.includes(acceptedAnswer.text.replace(/\s+/g, " "))) say(path, `structured data says something the page doesn't: ${name}`);
  } catch (error) { say(path, `structured data can't be read: ${error.message}`); }
}
const text = name => readFile(join(dist, name), "utf8");
const [sitemap, robots, security, headers] = await Promise.all(["sitemap.xml", "robots.txt", ".well-known/security.txt", "_headers"].map(text));
for (const path of pages.keys()) if (sitemap.includes(`<loc>https://tradeapp.co.za${path}</loc>`) !== (path !== "/404.html")) say(path, "is wrong in the sitemap");
if (/Disallow: \//.test(robots)) say("robots.txt", "keeps crawlers out");
if (!headers.includes("X-Robots-Tag: noindex")) say("_headers", "a preview must not be indexed");
for (const rule of ["default-src 'none'", "script-src 'self'", "frame-ancestors 'none'", "trusted-types 'none'", "nosniff", "Strict-Transport-Security", "Cross-Origin-Opener-Policy", "Referrer-Policy", "Permissions-Policy"]) if (!headers.includes(rule)) say("_headers", `lost ${rule}`);
if (/unsafe-/.test(headers)) say("_headers", "allows something unsafe");
const days = (Date.parse(security.match(/Expires: (\S+)/)[1]) - Date.now()) / 864e5;
if (days < 30 || days > 366) say("security.txt", `runs out in ${Math.round(days)} days: set SECURITY_CONTACT_UNTIL to a year from now`);

// What a first visit to the home page downloads before any picture.
let first = Buffer.byteLength(pages.get("/"));
for (const name of new Set([...pages.get("/").matchAll(/"(\/assets\/[^"]+\.(?:css|js|woff2))"/g)].map(match => match[1]))) first += (await stat(join(dist, name))).size;
if (first > 200_000) say("/", `${first} bytes of page, style, script and fonts; keep it under 200 000`);

const voiceHost = "https://ava-voice-preview-development.up.railway.app";
if (pages.get("/").includes(voiceHost)) say("/", "ordinary builds must omit the live voice trial");
const trial = build(["--ava-demo"], { APP_URL: "https://app.example" });
if (trial.status !== 0) say("build", "voice preview failed");
else {
  const home = await text("index.html");
  const client = home.match(/data-client="(\/assets\/ava-live\.[a-f0-9]+\.js)"/)?.[1];
  if (!client || !(await text(client.slice(1))).includes("mountAva") || !home.includes('<dialog id="ava-live"') ||
      !home.includes('data-service="' + voiceHost + '"') || home.includes('href="' + voiceHost) ||
      !home.includes("data-live-ava") || !home.includes('content="noindex, nofollow"') ||
      !home.includes("Hear a sample") || !(await text("cookies/index.html")).includes("microphone audio"))
    say("/", "check the in-page voice dialog, sample, indexing and disclosure");
}
build([]); // leaves a proper preview in dist, not the one with the made-up sign-in address
if (problems.length) { console.error(problems.join("\n")); process.exit(1); }
console.log(`${pages.size} pages checked, ${drafts} still drafts. First visit, before pictures: ${Math.round(first / 1000)} kB uncompressed.`);
