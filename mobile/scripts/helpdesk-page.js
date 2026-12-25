/**
 * The help desk is its own installable app (#1554), so its address needs its own page: the browser reads the name, icon
 * and manifest before any code runs. dist/helpdesk.html is the finished dist/index.html with those swapped; the web
 * server sends it for /helpdesk (infrastructure/cloudflare/web/origin.mjs). Run after the other build steps.
 * In the app, showApp (src/pwa/pwa.ts) makes the same switch when someone moves to or from the help desk.
 */
const fs = require("fs");
const path = require("path");

const SWAPS = [
  ['"/manifest.webmanifest"', '"/helpdesk.webmanifest"'],
  ['"/icons/', '"/icons/helpdesk/'],
  ["<title>TradeApp</title>", "<title>TradeApp Helpdesk</title>"],
  ['name="apple-mobile-web-app-title" content="TradeApp"', 'name="apple-mobile-web-app-title" content="Helpdesk"'],
  ["Vehicle trade-in valuations, covers and reports for South African dealerships.", "Support tickets for the TradeApp help desk team."],
  ["Loading TradeApp", "Loading Helpdesk"],
  ["Kicking the tyres…", "Putting on the headset…"],
  ["Haggling with the numbers…", "Sorting the queue…"],
  ["Polishing the bonnet…", "Finding your tickets…"],
  ["Checking the spare wheel…", "Pouring the coffee…"],
  ["Warming up the showroom…", "Testing the microphone…"],
];

function helpdeskPage(html) {
  for (const [from, to] of SWAPS) {
    if (!html.includes(from)) throw new Error(`index.html no longer has ${from}: update scripts/helpdesk-page.js`);
    html = html.replaceAll(from, to);
  }
  return html.replace('href="/favicon.ico"', 'href="/icons/helpdesk/icon-192.png"'); // the export adds this one
}

if (require.main === module) {
  const dist = process.argv[2];
  fs.writeFileSync(path.join(dist, "helpdesk.html"), helpdeskPage(fs.readFileSync(path.join(dist, "index.html"), "utf8")));
}

module.exports = { helpdeskPage };
