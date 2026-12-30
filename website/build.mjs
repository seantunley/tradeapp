// Builds the public website into website/dist: node website/build.mjs [--production]
// The logo, privacy policy, Trust Report terms, guides and inspection drawing are read from the app's own files.
import { createHash } from "node:crypto";
import { cp, mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { basename, dirname, extname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { BLOCKS, tokenizeInline } from "../mobile/src/features/legal/privacyPolicy.ts";
import { CONTACT, FAQ, FAQ_TOPICS, GUIDES } from "../mobile/src/redesign/support/content.ts";

const here = dirname(fileURLToPath(import.meta.url));
const repo = join(here, "..");
const src = join(here, "src");
const dist = join(here, "dist");
const production = process.argv.includes("--production");
const SITE = "https://tradeapp.co.za";
// Where dealers sign in. tradeapp.co.za is still the live app, so previews use the test site.
const APP = process.env.APP_URL ?? "https://tradeapp-test.infrastructure-040.workers.dev";
if (production && !process.env.APP_URL) throw new Error("Set APP_URL to the address dealers sign in at.");

const read = path => readFile(join(repo, path), "utf8");
const esc = text => String(text).replace(/[&<>"]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
const slug = text => text.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");

// --- Pieces taken from the app -------------------------------------------------------------------------------------
const wordmark = await read("mobile/src/components/brand/Wordmark.tsx");
const shape = name => wordmark.match(new RegExp(`const ${name} = "([^"]+)"`))[1];
function logo(tone, tagline) {
  const c = tone === "dark" ? ["#D0D2D5", "#FBFBFC", "#CCD0D3"] : ["#626A71", "#1B1D20", "#495158"];
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1783 448"><path fill="${c[0]}" d="${shape("FRAME")}"/>`
    + `<path fill="#22C78A" d="${shape("TICK")}"/><g fill-rule="evenodd" transform="translate(540 ${tagline ? 38 : 90.98})">`
    + `<path fill="${c[1]}" d="${shape("NAME")}"/>${tagline ? `<path transform="translate(10 267)" fill="${c[2]}" d="${shape("TAGLINE")}"/>` : ""}</g></svg>`;
}

const inline = text => tokenizeInline(text).map(({ kind, value }) =>
  kind === "bold" ? `<strong>${esc(value)}</strong>`
    : kind === "link" ? `<a href="${esc(value)}">${esc(value)}</a>`
      : kind === "code" ? (/^[^@\s]+@[^@\s]+$/.test(value) ? `<a href="mailto:${esc(value)}">${esc(value)}</a>` : esc(value))
        : esc(value).replace(/ {2}\n/g, "<br>")).join("");

const cells = (row, tag) => `<tr>${row.map(cell => `<${tag}>${inline(cell)}</${tag}>`).join("")}</tr>`;
const privacy = BLOCKS.map(block =>
  block.kind === "ul" ? `<ul>${block.items.map(item => `<li>${inline(item)}</li>`).join("")}</ul>`
    : block.kind === "table" ? `<div class="scroll" tabindex="0" role="region" aria-label="${esc(block.headers.join(", "))}"><table><thead>${cells(block.headers, "th")}</thead><tbody>${block.rows.map(row => cells(row, "td")).join("")}</tbody></table></div>`
      : block.kind === "p" ? `<p>${inline(block.text)}</p>` : `<${block.kind}>${inline(block.text)}</${block.kind}>`).join("\n");

// The clauses are a Python list of joined strings and (text, [sub-clauses], text after) tuples: read it as JSON.
const python = await read("backend/pdf_valuation/terms.py");
const clauses = JSON.parse(python.match(/^CLAUSES: list = (\[[\s\S]*?^\])/m)[1].split(/("(?:[^"\\]|\\.)*")/)
  .map((part, i) => i % 2 ? part : part.replace(/\(/g, "[").replace(/\)/g, "]")).join("")
  .replace(/"\s*\n\s*"/g, "").replace(/,(\s*\])/g, "$1"));
const reportTerms = `<p><strong>${esc(python.match(/^INTRO = "([^"]+)"/m)[1])}</strong></p><ol>${clauses.map(clause => {
  const [text, subs, after] = Array.isArray(clause) ? clause : [clause, [], ""];
  return `<li>${esc(text)}${subs.length ? `<ol class="letters">${subs.map(sub => `<li>${esc(sub)}</li>`).join("")}</ol>${esc(after)}` : ""}</li>`;
}).join("")}</ol>`;

// Not on the public site: billing (credits) and answers that name other companies' listing sites.
const publicFaq = FAQ.filter(entry => !/\bcredits?\b|AutoTrader|WeBuyCars|Cars\.co\.za/i.test(entry.join(" ")));
const support = FAQ_TOPICS.map(topic => `<section class="topic" id="topic-${slug(topic)}"><h2>${esc(topic)}</h2>
${GUIDES.filter(guide => guide.topic === topic).map(guide => `<details><summary>${esc(guide.title)}<span>${esc(guide.summary)}</span></summary><ol>${guide.steps.map(step => `<li>${esc(step)}</li>`).join("")}</ol></details>`).join("\n")}
${publicFaq.filter(entry => entry[0] === topic).map(([, question, answer]) => `<details><summary>${esc(question)}</summary><p>${esc(answer)}</p></details>`).join("\n")}</section>`).join("\n");

// The body panels a dealer can mark; glass and lights are left out of the demonstration.
const drawing = JSON.parse(await read("mobile/assets/images/body-panels.json"));
const panels = Object.entries(drawing.panels).filter(([id]) => /bumper|bonnet|boot|roof|door|fender|quarter/.test(id));
const panelName = id => (id[0].toUpperCase() + id.slice(1)).replace(/_/g, " ");

const tokens = {
  app: APP,
  privacy, reportTerms, support,
  supportTopics: FAQ_TOPICS.map(topic => `<a href="#topic-${slug(topic)}">${esc(topic)}</a>`).join(""),
  panelPaths: panels.map(([id, { d }]) => `<path data-panel="${id}" d="${d}"><title>${panelName(id)}</title></path>`).join(""),
  panelOptions: panels.map(([id]) => `<option value="${id}">${panelName(id)}</option>`).join(""),
  phone: CONTACT.phone, phoneLink: CONTACT.phone.replace(/\s/g, ""), whatsapp: CONTACT.whatsapp, email: CONTACT.email, hours: CONTACT.hours, hoursLines: CONTACT.hours.replace(" · ", "<br>"),
  year: "2026",
};

// --- Files, named by their content so browsers can keep them for good ------------------------------------------------
await rm(dist, { recursive: true, force: true });
await mkdir(join(dist, "assets"), { recursive: true });
const files = new Map();
for (const name of await readdir(join(src, "assets"))) files.set(name, await readFile(join(src, "assets", name)));
files.set("body-panels.webp", await readFile(join(repo, "mobile/assets/images/body-panels.webp")));
for (const [name, font] of [["antonio.woff2", "antonio-latin.woff2"], ["schibsted.woff2", "schibsted-grotesk-latin.woff2"], ["OFL-Antonio.txt"], ["OFL-SchibstedGrotesk.txt"]])
  files.set(name, await readFile(join(repo, "backend/routes/outside_fonts", font ?? name)));
for (const tone of ["dark", "light"]) files.set(`logo-${tone}.svg`, Buffer.from(logo(tone, false)));
files.set("logo-tagline.svg", Buffer.from(logo("dark", true)));

const named = new Map();
const link = text => text.replace(/\/assets\/([\w.-]+)/g, (_, name) => {
  if (!named.has(name)) throw new Error(`No such file: assets/${name}`);
  return `/assets/${named.get(name)}`;
});
async function publish(name, data) {
  const ext = extname(name);
  const out = `${basename(name, ext)}.${createHash("sha256").update(data).digest("hex").slice(0, 10)}${ext}`;
  named.set(name, out);
  await writeFile(join(dist, "assets", out), data);
}
for (const [name, data] of files) if (extname(name) !== ".txt") await publish(name, data);
for (const name of ["site.css", "site.js"]) await publish(name, link(await readFile(join(src, name), "utf8")));
for (const name of files.keys()) if (extname(name) === ".txt") await writeFile(join(dist, name), files.get(name));
for (const name of ["apple-touch-icon.png", "icon-192.png"]) await cp(join(repo, "mobile/public/icons", name), join(dist, name));

// --- Pages ---------------------------------------------------------------------------------------------------------
const layout = await readFile(join(src, "layout.html"), "utf8");
const fill = (html, values) => html.replace(/\{\{(\w+)\}\}/g, (_, key) => {
  if (!(key in values)) throw new Error(`Unknown token {{${key}}}`);
  return values[key];
});
const drafts = [];
const addresses = [];
for (const file of await readdir(join(src, "pages"))) {
  const name = basename(file, ".html");
  const [, head, body] = (await readFile(join(src, "pages", file), "utf8")).match(/^<!--\r?\n([\s\S]*?)-->\r?\n([\s\S]*)$/);
  const page = Object.fromEntries(head.trim().split(/\r?\n/).map(line => line.split(/: (.*)/s).slice(0, 2)));
  if (page.draft) drafts.push(name);
  const path = name === "index" ? "/" : `/${name}/`;
  const notice = page.draft ? `<p class="draft" role="note"><strong>Draft.</strong> ${esc(page.draft)}</p>` : "";
  const html = link(fill(layout.replace("{{body}}", () => notice + body), {
    ...tokens, title: esc(page.title), description: esc(page.description), canonical: SITE + path,
    robots: production && name !== "404" ? "index, follow" : "noindex, nofollow",
    theme: page.theme ?? "day",
  })).replace(/\bR \d{1,3}(?: \d{3})*|\d{1,3} \d{3} km/g, amount => amount.replaceAll(" ", "\u00a0")); // R 455 000 never breaks over two lines
  const out = name === "404" ? join(dist, "404.html") : join(dist, path, "index.html");
  await mkdir(dirname(out), { recursive: true });
  await writeFile(out, html);
  if (name !== "404") addresses.push(SITE + path);
}
if (production && drafts.length) {
  await rm(dist, { recursive: true, force: true });
  throw new Error(`Not approved yet: ${drafts.join(", ")}. Remove the "draft:" line from each page once its wording is approved.`);
}

await writeFile(join(dist, "robots.txt"), production ? `User-agent: *\nAllow: /\nSitemap: ${SITE}/sitemap.xml\n` : "User-agent: *\nDisallow: /\n");
await writeFile(join(dist, "sitemap.xml"), `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">${addresses.map(url => `<url><loc>${url}</loc></url>`).join("")}</urlset>\n`);
await cp(join(src, "_headers"), join(dist, "_headers"));
console.log(`Built ${addresses.length + 1} pages in website/dist (${production ? "production" : `preview; drafts: ${drafts.join(", ") || "none"}`}). Sign in goes to ${APP}`);
