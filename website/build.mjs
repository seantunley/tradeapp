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
// The voice trial is an opt-in preview. No demo URL or third-party code enters a live build.
const interim = process.argv.includes("--aws-interim");
if (interim && production) throw new Error("The interim build cannot be a production release.");
// AWS also requires a migrated server-side allowance. The ordinary interim release has no live button.
const liveAva = !production && process.argv.includes("--ava-demo");
const SITE = "https://tradeapp.co.za";
const SECURITY_CONTACT_UNTIL = "2027-12-30"; // security.txt needs an end date, at most a year ahead. The check warns a month before.
const MONTHLY = 3995; // the subscription in rand, given by the owner on 30 December 2026
// Where dealers sign in. tradeapp.co.za is still the live app, so previews use the test site.
const development = "https://tradeapp-test.infrastructure-040.workers.dev";
const APP = interim ? "https://dev.tradeapp.co.za" : process.env.APP_URL ?? development;
if (production && !process.env.APP_URL) throw new Error("Set APP_URL to the address dealers sign in at.");

const read = path => readFile(join(repo, path), "utf8");
const esc = text => String(text).replace(/[&<>"]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
const slug = text => text.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");

// --- Pieces taken from the app -------------------------------------------------------------------------------------
const wordmark = await read("mobile/src/components/brand/Wordmark.tsx");
const shape = name => wordmark.match(new RegExp(`const ${name} = "([^"]+)"`))[1];
const logo = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1783 448"><path fill="#D0D2D5" d="${shape("FRAME")}"/>`
  + `<path fill="#22C78A" d="${shape("TICK")}"/><g fill-rule="evenodd" transform="translate(540 38)">`
  + `<path fill="#FBFBFC" d="${shape("NAME")}"/><path transform="translate(10 267)" fill="#CCD0D3" d="${shape("TAGLINE")}"/></g></svg>`;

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

const price = `R ${String(MONTHLY).replace(/\B(?=(\d{3})+$)/g, " ")}`;
const tokens = {
  liveAva: liveAva ? '<button class="btn main big" type="button" aria-haspopup="dialog" aria-controls="ava-live" data-live-ava>Talk to Ava live</button>' : "",
  liveIntro: liveAva ? (await read("website/src/ava-live.html")).replace(/data-service="[^"]+"/, interim ? 'data-service="/ava"' : "$&") : "",
  livePrivacy: liveAva ? '<p>The live demo on the home page checks your browser for bots. When you start a call, your microphone audio goes to the voice service. TradeApp does not keep an audio recording. A temporary identifier derived from your network address helps limit repeat calls. Use fictional details only.</p>' : "",
  app: APP, monthly: MONTHLY, price, glassPrice: price.replace(" ", ""),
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
// The drawing in src/assets is the app's own at 1080 px, a third of the weight. If the app's changes, make it again.
if (createHash("sha256").update(await readFile(join(repo, "mobile/assets/images/body-panels.webp"))).digest("hex") !== "a055aef67b35eac677e09bad4a8fc19cd9aa203615447343d91b3fbe7f29963e")
  throw new Error("The app's inspection drawing changed: save it again as website/src/assets/body-panels.webp (1080 px), and update this hash.");
for (const [name, font] of [["schibsted.woff2", "schibsted-grotesk-latin.woff2"], ["OFL-SchibstedGrotesk.txt"]])
  files.set(name, await readFile(join(repo, "backend/routes/outside_fonts", font ?? name)));
files.set("logo.svg", Buffer.from(logo));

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
if (liveAva) await publish("ava-live.js", await read("infrastructure/ava-demo/demo.js"));
for (const name of ["site.css", "site.js"]) {
  const extra = liveAva && name === "site.css" ? await read("website/src/ava-live.css") : "";
  await publish(name, link(await readFile(join(src, name), "utf8") + extra));
}
for (const name of files.keys()) if (extname(name) === ".txt") await writeFile(join(dist, name), files.get(name));
for (const name of ["apple-touch-icon.png", "icon-192.png"]) await cp(join(repo, "mobile/public/icons", name), join(dist, name));

// --- Pages ---------------------------------------------------------------------------------------------------------
const layoutSource = await readFile(join(src, "layout.html"), "utf8");
const layout = interim
  ? layoutSource.replace(/^ *<a href="\/(terms|cookies|access-to-information)\/".*<\/a>\r?\n/gm, "")
  : layoutSource;
const fill = (html, values) => html.replace(/\{\{(\w+)\}\}/g, (_, key) => {
  if (!(key in values)) throw new Error(`Unknown token {{${key}}}`);
  return values[key];
});
const drafts = [];
const published = [];

// What search engines and assistants read about TradeApp. Only what the pages say too.
const organization = {
  "@type": "Organization", "@id": `${SITE}/#organization`, name: "TradeApp", url: `${SITE}/`, logo: `${SITE}/icon-192.png`, slogan: "Get Cover. Give Cover.",
  description: "TradeApp is a web app for South African motor dealers. A dealer with a trade-in gets cover, the price other dealers will pay for the car, before making the customer an offer. It is not insurance.",
  areaServed: { "@type": "Country", name: "South Africa" },
  contactPoint: { "@type": "ContactPoint", contactType: "customer support", telephone: CONTACT.phone, email: CONTACT.email, areaServed: "ZA" },
};
const home = [organization, { "@type": "WebSite", "@id": `${SITE}/#website`, name: "TradeApp", url: `${SITE}/`, inLanguage: "en-ZA", publisher: { "@id": organization["@id"] } }, {
  "@type": "SoftwareApplication", name: "TradeApp", url: `${SITE}/`, applicationCategory: "BusinessApplication", operatingSystem: "Any, in a web browser", publisher: { "@id": organization["@id"] },
  audience: { "@type": "BusinessAudience", audienceType: "Motor dealers in South Africa" },
  description: "Get cover on a trade-in, give cover on cars you want to buy, inspect a car by voice with Ava, and hand over a digitally sealed Trust Report.",
  offers: { "@type": "Offer", price: MONTHLY, priceCurrency: "ZAR", priceSpecification: { "@type": "UnitPriceSpecification", price: MONTHLY, priceCurrency: "ZAR", unitCode: "MON", valueAddedTaxIncluded: true } },
}];
const plain = html => html.replace(/<[^>]+>/g, "").replace(/&quot;/g, '"').replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&").replace(/\s+/g, " ").trim();
function facts(name, title, path, html) {
  const questions = [...html.matchAll(/<(?:h3|summary)>([^<]+\?)<\/(?:h3|summary)>\s*<p>([\s\S]*?)<\/p>/g)];
  const graph = name === "index" ? [...home] : [{ "@type": "BreadcrumbList", itemListElement: [["Home", "/"], [title, path]].map(([label, at], i) => ({ "@type": "ListItem", position: i + 1, name: label, item: SITE + at })) }];
  if (questions.length) graph.push({ "@type": "FAQPage", mainEntity: questions.map(([, question, answer]) => ({ "@type": "Question", name: plain(question), acceptedAnswer: { "@type": "Answer", text: plain(answer) } })) });
  return `<script type="application/ld+json">${JSON.stringify({ "@context": "https://schema.org", "@graph": graph }).replace(/</g, "\\u003c")}</script>`;
}
for (const file of await readdir(join(src, "pages"))) {
  const name = basename(file, ".html");
  const [, head, body] = (await readFile(join(src, "pages", file), "utf8")).match(/^<!--\r?\n([\s\S]*?)-->\r?\n([\s\S]*)$/);
  const page = Object.fromEntries(head.trim().split(/\r?\n/).map(line => line.split(/: (.*)/s).slice(0, 2)));
  if (page.draft) {
    drafts.push(name);
    if (interim) continue;
  }
  const path = name === "index" ? "/" : `/${name}/`;
  const notice = page.draft ? `<p class="draft" role="note"><strong>Draft.</strong> ${esc(page.draft)}</p>` : "";
  const disclosure = interim && name === "privacy" && liveAva
    ? '<section class="read"><h2>Voice preview</h2><div class="text"><p>The browser check uses a security cookie. When you start a call, your microphone audio goes to the voice service. TradeApp keeps no audio recording. A temporary network identifier limits repeat calls. Use made-up details only.</p></div></section>' : "";
  const template = layout.replace("{{body}}", () => notice + body + disclosure);
  const html = link(fill(interim ? template.replaceAll("{{app}}/register", "{{app}}/onboarding") : template, {
    ...tokens, title: esc(page.title), description: esc(fill(page.description, tokens)), canonical: SITE + path,
    robots: production && name !== "404" ? "index, follow" : "noindex, nofollow",
    theme: page.theme ?? "day", facts: "{{facts}}",
  })).replace(/\bR \d{1,3}(?: \d{3})*|\d{1,3} \d{3} km/g, amount => amount.replaceAll(" ", "\u00a0")); // R 455 000 never breaks over two lines
  const out = name === "404" ? join(dist, "404.html") : join(dist, path, "index.html");
  await mkdir(dirname(out), { recursive: true });
  const title = page.title.replace(/ \| TradeApp$/, "");
  await writeFile(out, html.replace("{{facts}}", () => name === "404" ? "" : facts(name, title, path, html)));
  if (name !== "404") published.push({ url: SITE + path, title, about: fill(page.description, tokens), updated: page.updated });
}
if (production && drafts.length) {
  await rm(dist, { recursive: true, force: true });
  throw new Error(`Not approved yet: ${drafts.join(", ")}. Remove the "draft:" line from each page once its wording is approved.`);
}

// Every crawler may read the site. A preview says noindex instead, which a crawler can only see if it's let in.
await writeFile(join(dist, "robots.txt"), `User-agent: *\nAllow: /\n${production ? `\nSitemap: ${SITE}/sitemap.xml\n` : ""}`);
await writeFile(join(dist, "sitemap.xml"), `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">${published.map(({ url, updated }) => `<url><loc>${url}</loc>${updated ? `<lastmod>${updated}</lastmod>` : ""}</url>`).join("")}</urlset>\n`);
await writeFile(join(dist, "llms.txt"), `# TradeApp\n\n> ${organization.description}\n\n${home[2].description} It costs ${price} a month per dealership, VAT included.\n\n## Pages\n\n${published.map(({ url, title, about }) => `- [${title}](${url}): ${about}`).join("\n")}\n`);
await mkdir(join(dist, ".well-known"));
await writeFile(join(dist, ".well-known/security.txt"), `Contact: mailto:${CONTACT.email}\nExpires: ${SECURITY_CONTACT_UNTIL}T00:00:00.000Z\nPreferred-Languages: en, af\nCanonical: ${SITE}/.well-known/security.txt\n`);
if (interim) {
  // The same-origin frame solves the AWS WAF challenge before a microphone prompt.
  await mkdir(join(dist, "ava"), { recursive: true });
  await writeFile(join(dist, "ava/check.html"), '<!doctype html><meta name="robots" content="noindex,nofollow"><title>Browser check</title><script src="/ava/check.js"></script>');
  await writeFile(join(dist, "ava/check.js"), 'parent.postMessage("tradeapp-ava-ready",location.origin);');
}
await writeFile(join(dist, "_headers"), (await readFile(join(src, "_headers"), "utf8")).replace("/*\n", production ? "/*\n" : "/*\n  X-Robots-Tag: noindex, nofollow\n"));
// The app moves off this address, so its two front doors keep working.
if (production) await writeFile(join(dist, "_redirects"), ["login", "register"].map(door => `/${door} ${APP}/${door} 302\n`).join(""));
console.log(`Built ${published.length + 1} pages in website/dist (${production ? "production" : `preview; drafts: ${drafts.join(", ") || "none"}`}). Sign in goes to ${APP}`);
