/* TradeAPP · Car Feed prototype. Every screen, working on sample data kept in this browser (localStorage). */
const KEY = "tradeapp-carfeed-v3";
let S = load();
S.mine.filter(c => c.status === "valuing").forEach((c, i) => { if (TODAY - c.submitted > 6 * H) c.submitted = TODAY.getTime() - (i + 1) * 40 * 60e3; });
const FEATURES = { rewards: false }; // GET /api/app-config features (#440): Rewards is off unless the server switches it on
[...S.mine, ...S.queue].forEach(c => { if (c.body === "Double cab") c.body = "Bakkie"; if (c.body === "Hatch") c.body = "Hatchback"; });
if (!S.reports.some(r => r.id === "R-1047")) { S.reports.splice(0, 0, { id: "R-1047", car: "2018 Mercedes-Benz C180", vin: "WDD2050402F601118", type: "Accident & claim history", at: TODAY.getTime() - 2 * D, status: "Ready" }); save(); }
if (!S.gtabs1 && S.queue.length > 3) { const [, , back, mine] = S.queue; if (!mine.my) mine.my = { amt: mine.trade - 8000, at: TODAY.getTime() - 2 * D }; if (!back.my) back.my = { amt: back.trade - 9000, at: TODAY.getTime() - D, off: TODAY.getTime() - 3 * H }; S.gtabs1 = 1; save(); }
if (!S.offfeed1 && S.queue.length) { S.queue.push({ ...S.queue[S.queue.length - 1], id: "TA-24849", name: "2020 Suzuki Swift 1.2 GL", year: 2020, plate: "SAMPLE 01 GP", km: 58400, town: "Pretoria", trade: 139000, retail: 166000, covers: 3, closes: TODAY.getTime() - 2 * D, my: { amt: 134000, at: TODAY.getTime() - 9 * D }, saved: false, declined: false, vin: "SAMPLEVIN00000001" }); S.offfeed1 = 1; save(); }
if (new URLSearchParams(location.search).has("demo")) S.session = true; // prototype: open any screen signed in (used by the design checks)
const ui = { edit: null, subF: "all", hist: { tf: "month", q: "", st: "all", tab: "mine" }, carTab: "market", faq: 0, faqQ: "", vinType: "Accident & claim history", voucher: null, gal: 0, cur: 0 };

function load() { try { const s = JSON.parse(localStorage.getItem(KEY)); if (s && s.v === 3) return s; } catch (e) {} return seed(); }
function save() { try { localStorage.setItem(KEY, JSON.stringify(S)); } catch (e) {} }

/* ---------- helpers ---------- */
const $ = (s, r = document) => r.querySelector(s), $$ = (s, r = document) => [...r.querySelectorAll(s)];
const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const sp = n => Math.round(n).toString().replace(/\B(?=(\d{3})+(?!\d))/g, " ");
const rand = n => n ? `R ${sp(n)}` : "—";
const kms = n => n ? `${sp(n)} km` : "—";
const icon = (n, c = "") => `<svg class="i ${c}" aria-hidden="true"><use href="#i-${n}"/></svg>`;
const ph = p => PH[p] ? `background-image:url('${PH[p][0]}')` : "";
const day = t => new Date(t).toLocaleDateString("en-ZA", { day: "numeric", month: "short", year: "numeric" });
const left = t => { const ms = t - TODAY; if (ms <= 0) return "expired"; const d = Math.floor(ms / D), h = Math.floor((ms % D) / H); return d ? `${d}d ${h}h` : `${h}h`; };
const ago = t => { const ms = TODAY - t; if (ms < H) return "just now"; if (ms < D) return `${Math.floor(ms / H)}h ago`; const d = Math.floor(ms / D); return d === 1 ? "yesterday" : `${d}d ago`; };
const nm = c => c.name || `${c.year} ${c.make} ${c.model} ${c.deriv}`;
const short = c => c.name ? c.name.split(" ").slice(1, 3).join(" ") : `${c.make} ${c.model}`;
const vinOk = v => /^[A-HJ-NPR-Z0-9]{17}$/.test(v);
const digits = v => String(v || "").replace(/\D/g, "");
const topCover = c => [...(c.covers || [])].sort((a, b) => b.amt - a.amt)[0];
const feedEnd = c => c.submitted + 14 * D; // #454: a car is in the live feed 14 days from loading; covers have no timer
const inFeed = c => feedEnd(c) > TODAY;
const feedLine = c => inFeed(c) ? `In the live feed until ${day(feedEnd(c))}` : "No longer in the live feed";
const vsVal = (a, v) => a === v ? "at the trade value" : `${a > v ? "+" : "−"}${rand(Math.abs(a - v))} vs the trade value`;
const photoOfVin = v => (S.mine.find(c => c.vin === v) || S.queue.find(c => c.vin === v))?.p || null;
const mine = id => S.mine.find(c => c.id === id);
const qLive = c => c.closes > TODAY; // in the live feed: covers can be given or changed (#455)
const waiting = () => S.queue.filter(c => qLive(c) && !c.declined && (!c.my || c.my.off)).sort((a, b) => !!b.my?.off - !!a.my?.off); // owner-declined covers come back first (#442)
const givenCars = () => S.queue.filter(c => c.my && (!c.my.off || !qLive(c))) /* off-feed covers stay visible, read-only */, declinedCars = () => S.queue.filter(c => c.declined);
const GTABS = [["waiting", "Waiting", waiting], ["given", "Given", givenCars], ["declined", "Declined", declinedCars]];
const gtabOf = () => GTABS.find(t => t[0] === (ui.gtab || "waiting"));
const backTag = c => c.my?.off ? `<span class="tag gback">Declined ${rand(c.my.amt)} · give another price</span>` : "";
const calls = () => S.mine.filter(c => c.status === "call").sort((a, b) => feedEnd(a) - feedEnd(b));
const balance = () => S.points.activity.reduce((s, a) => s + a.pts, 0) - S.points.redemptions.filter(r => r.status !== "Refunded").reduce((s, r) => s + r.pts, 0);
const head = () => `<div class="mhead"><a class="logo" href="#home" aria-label="TradeApp home"><img src="${LOGO()}" data-logo alt="TradeApp" width="139" height="24"></a><div class="end"><a class="pill" href="#support">${icon("help")}Help</a><a class="round" href="#profile" aria-label="Profile">${esc(S.me.first[0] + S.me.last[0])}</a></div></div>`;
const backTo = (href, label) => `<a class="back" href="${href}">${icon("back", "s")}${label}</a>`;
const field = (label, id, value = "", attrs = "", pre = "") => `<div class="field"><label for="${id}">${label}</label><div class="input">${pre}<input id="${id}" value="${esc(value)}" ${attrs}></div></div>`;
const select = (label, id, opts, value = "", attrs = "") => `<div class="field"><label for="${id}">${label}</label><div class="input"><select id="${id}" ${attrs}>${opts.map(o => `<option${o === value ? " selected" : ""}>${esc(o)}</option>`).join("")}</select></div></div>`;
const chips = (name, opts, value, attrs = "") => opts.map(o => `<button type="button" class="chip" aria-pressed="${o === value}" data-act="pick" data-k="${name}" data-v="${esc(o)}" ${attrs}>${esc(o)}</button>`).join("");
function setPath(obj, path, v) { const k = path.split("."); let o = obj; k.slice(0, -1).forEach(x => o = o[x]); o[k.at(-1)] = v; }
function getPath(obj, path) { return path.split(".").reduce((o, x) => o?.[x], obj); }

/* ---------- Day / Night (Profile → Appearance; the app keeps the same choice on the device, Night by default) ---------- */
const isDay = () => document.documentElement.dataset.theme === "light";
const LOGO = () => `assets/brand/TradeApp-Primary-${isDay() ? "Charcoal" : "Transparent"}.svg`;
function setTheme(t) {
  if (t === "light") document.documentElement.dataset.theme = "light"; else delete document.documentElement.dataset.theme;
  try { localStorage.setItem("tradeapp-theme", t); } catch (e) {}
  $("meta[name=theme-color]").content = isDay() ? "#F4F1EB" : "#0A0A0A"; $$("img[data-logo]").forEach(i => i.src = LOGO());
}

/* ---------- toast, sheet ---------- */
let tt;
function toast(m) { const t = $("[data-toastbox]"); t.textContent = m; t.classList.add("on"); clearTimeout(tt); tt = setTimeout(() => t.classList.remove("on"), 2800); }
let lastFocus;
function sheet(html, after) {
  lastFocus = document.activeElement;
  $("[data-sheet-body]").innerHTML = html;
  $("[data-veil]").classList.add("on"); $("[data-sheet]").classList.add("on");
  setTimeout(() => { ($("[data-sheet] input, [data-sheet] textarea") || $("[data-sheet] button"))?.focus(); after && after(); }, 60);
}
function closeSheet() { $("[data-veil]").classList.remove("on"); $("[data-sheet]").classList.remove("on"); lastFocus?.focus?.(); }
function confirmSheet(title, body, okLabel, onOk, danger) {
  sheet(`<h2 id="sheet-title">${title}</h2><p class="sand">${body}</p><button class="btn ${danger ? "danger" : "primary"} block" data-act="sheetok">${okLabel}</button><button class="btn ghost block" data-act="close">Cancel</button>`);
  ACT.sheetok = () => { closeSheet(); onOk(); };
}
function err(form, msg) { const e = $("[data-err]", form); if (e) { e.textContent = msg; e.hidden = !msg; } }

/* ================= public screens ================= */
function vSignin() {
  return `<section class="si"><div class="si-photo"><div class="photo" style="${ph("hilux")}"></div><div class="scrim"></div>
    <div class="brand"><span class="logo"><img src="assets/brand/TradeApp-Primary-Transparent.svg" alt="TradeApp" width="139" height="24"></span><h1>Get cover.<br>Give cover.</h1></div></div>
    <form class="si-form" data-form="signin" novalidate autocomplete="off">
      ${field("Email", "em", S.me.email, 'type="email" autocomplete="off" data-1p-ignore data-lpignore="true"')}
      <div class="field"><label for="pw">Password</label><div class="input"><input id="pw" type="password" autocomplete="off" data-1p-ignore data-lpignore="true" value="sample-only"><button type="button" data-act="showpw" aria-label="Show password">${icon("eye")}</button></div></div>
      <p class="hint err" role="alert" data-err hidden></p>
      <button class="btn primary block" type="submit">Sign in</button>
      <button class="btn ghost block" type="button" data-act="passkey">${icon("key")}Use Face ID / passkey</button>
      <div class="si-links"><a class="link" href="#forgot">Forgot password?</a><a class="link" href="#request">Request dealer access</a></div>
      <div class="si-links"><button type="button" class="link" data-act="pubhelp">Need help?</button><a class="link" href="#why">Why TradeAPP</a></div>
      <p class="proto">Prototype · sample data · stock photos</p>
    </form></section>`;
}
function pubbar(right) { return `<header class="pubbar"><a class="logo" href="#${S.session ? "home" : "signin"}" aria-label="TradeApp"><img src="${LOGO()}" data-logo alt="TradeApp" width="139" height="24"></a><div style="display:flex;gap:10px">${right || ""}</div></header>`; }
function vRequest() {
  if (ui.requested) return `${pubbar()}<section class="wrap page" style="max-width:640px;padding-top:56px">
    <h1 class="h1">Request received</h1><p class="sub">Thanks, ${esc(ui.requested)}. We'll verify your dealership and email you within one working day.</p>
    <div style="margin-top:24px"><a class="btn primary" href="#signin">Back to sign in</a></div></section>`;
  return `${pubbar(`<a class="btn ghost sm" href="#signin">Sign in</a>`)}<section class="wrap page two" style="padding-top:32px">
    <div><h1 class="h1">Request dealer access</h1><p class="sub" style="max-width:52ch">TradeAPP is for verified South African dealerships. We check every request before switching on access.</p>
      <ol class="ra-steps">${[["Tell us about your dealership", "Two minutes. No documents yet."], ["We verify you", "Usually within one working day."], ["Start trading", "Submit cars and give cover straight away."]].map(([h, p]) => `<li><b>${h}</b><span class="sand small">${p}</span></li>`).join("")}</ol></div>
    <form class="panel" data-form="request" novalidate>
      <div class="grid2">${field("First name", "rq-f", "", 'autocomplete="given-name"')}${field("Surname", "rq-s", "", 'autocomplete="family-name"')}</div>
      ${field("Dealership name", "rq-d", "", 'placeholder="As registered" autocomplete="organization"')}
      <div class="grid2">${field("Work email", "rq-e", "", 'type="email" placeholder="you@example.com" autocomplete="off" data-1p-ignore data-lpignore="true"')}${field("Mobile", "rq-m", "", 'type="tel" inputmode="tel" placeholder="082 000 0000" autocomplete="tel"')}</div>
      <div class="grid2">${select("Province", "rq-p", PROVINCES, "Gauteng")}${select("Your role", "rq-r", ["Dealer principal", "Used car manager", "Sales executive"], "Dealer principal")}</div>
      ${field("Referral code (optional)", "rq-c", "", 'autocomplete="off"')}
      <p class="hint err" role="alert" data-err hidden></p>
      <button class="btn primary block" type="submit">Request access</button>
      <p class="hint">By requesting access you agree to the <a class="link" style="padding:0" href="#privacy">privacy policy</a>.</p>
    </form></section>`;
}
function vForgot() {
  if (ui.forgot) return `${pubbar()}<section class="wrap page" style="max-width:600px;padding-top:56px"><h1 class="h1">Check your email</h1>
    <p class="sub">If ${esc(ui.forgot)} has a TradeAPP account, a reset link is on its way. It works for one hour. Check your spam folder if it hasn't arrived in a few minutes.</p>
    <div style="margin-top:24px;display:flex;gap:10px;flex-wrap:wrap"><a class="btn primary" href="#signin">Back to sign in</a><button class="btn ghost" data-act="resend">Send it again</button></div></section>`;
  return `${pubbar()}<section class="wrap page" style="max-width:600px;padding-top:56px">${backTo("#signin", "Sign in")}<h1 class="h1" style="margin-top:8px">Reset your password</h1>
    <p class="sub">Enter the email you sign in with. We'll send a link to choose a new password.</p>
    <form data-form="forgot" novalidate style="display:grid;gap:14px;margin-top:20px">${field("Email", "fg-e", S.me.email, 'type="email" autocomplete="off" data-1p-ignore data-lpignore="true"')}
    <p class="hint err" role="alert" data-err hidden></p><button class="btn primary" type="submit">Send reset link</button></form></section>`;
}
function vWhy() {
  const pts = [["ranger", "Trade with confidence.", "A TransUnion trade value, then blind covers from verified dealers. You see every number; they never see each other's.", 1],
    ["x3", "Verified dealers", "Every dealership is checked before it can trade."],
    ["polo", "TransUnion valuation", "Every car is valued at its TransUnion trade value when you submit it."],
    ["merc", "Blind cover", "Dealers bid without seeing each other. You see them all."],
    ["swift", "Know the vehicle", "VIN-linked accident, ownership and recall checks."]];
  return `${pubbar(S.session ? `<a class="btn primary sm" href="#home">Back to the app</a>` : `<a class="btn ghost sm" href="#request">Request access</a><a class="btn primary sm" href="#signin">Sign in</a>`)}
    <div class="story">${pts.map(([p, t, d, first]) => `<section><div class="photo" style="${ph(p)}"></div><div class="scrim"></div><span class="stock" style="top:16px">Stock photo</span>
      <div class="in">${first ? `<h1>${t}</h1>` : `<h2>${t}</h2>`}<p>${d}</p></div></section>`).join("")}</div>
    <section class="wrap" style="padding:40px 18px 64px;display:flex;gap:10px;flex-wrap:wrap">${S.session ? "" : `<a class="btn primary" href="#request">Request dealer access</a><a class="btn ghost" href="#signin">Sign in</a>`}</section>`;
}
function inline(t) {
  return esc(t).replace(/\*\*(.+?)\*\*/g, "<b>$1</b>").replace(/`([^`]+)`/g, "<code>$1</code>")
    .replace(/(https?:\/\/[^\s<)]+)/g, '<a class="link" style="padding:0" href="$1" target="_blank" rel="noopener">$1</a>').replace(/ {2}\n|\n/g, "<br>");
}
function vPrivacy() {
  const B = window.PRIVACY.BLOCKS; const secs = B.filter(b => b.kind === "h2");
  const body = B.map(b => b.kind === "h2" ? `<h2 id="pp-${secs.indexOf(b)}">${esc(b.text.replace(/^\d+\.\s*/, ""))}</h2>` : b.kind === "h3" ? `<h3>${esc(b.text)}</h3>`
    : b.kind === "p" ? `<p>${inline(b.text)}</p>` : b.kind === "ul" ? `<ul>${b.items.map(i => `<li>${inline(i)}</li>`).join("")}</ul>`
    : `<table><thead><tr>${b.headers.map(h => `<th>${inline(h)}</th>`).join("")}</tr></thead><tbody>${b.rows.map(r => `<tr>${r.map(c => `<td>${inline(c)}</td>`).join("")}</tr>`).join("")}</tbody></table>`).join("");
  return `${S.session ? head() : pubbar(`<a class="btn ghost sm" href="#signin">Sign in</a>`)}<section class="wrap page pol">
    <nav class="pol-nav" aria-label="On this page"><span class="sand small" style="margin:0 12px 8px">On this page</span>${secs.map((s, i) => `<a href="#privacy" data-act="jump" data-v="pp-${i}">${esc(s.text.replace(/^\d+\.\s*/, ""))}</a>`).join("")}</nav>
    <article class="policy"><h1 class="h1">Privacy policy</h1><p class="sub">Last updated ${esc(window.PRIVACY.LAST_UPDATED)} · POPIA compliant</p>${body}</article></section>`;
}

/* ================= home ================= */
function vHome() {
  const c = calls(), w = waiting();
  const tiles = c.length ? c.map(x => { const t = topCover(x); return `
    <a class="tile" href="#car/${x.id}"><div class="photo" style="${ph(x.p)}"></div><div class="scrim"></div>
    <div class="in"><h3>${esc(nm(x))}</h3>
    <span class="small"><span class="plate sm" style="margin-right:8px;color:var(--white)">${esc(x.plate)}</span>Covers <b class="num">${coverRange(x)}</b> · ${x.covers.length} cover${x.covers.length > 1 ? "s" : ""}</span></div></a>`; }).join("")
    : `<div class="panel"><p class="sand">No cars are ready to sell right now. Covers on your cars show here as they land.</p><a class="link" href="#submissions">See all submissions</a></div>`;
  return `${head()}<div class="phone-only"><div class="wrap home-grid">
    <div class="h-top"><h1 class="h1">${esc(S.me.dealership)}</h1>
      <p class="sub num">${c.length ? `<span class="amber">${c.length} car${c.length > 1 ? "s" : ""} ready to sell</span>` : "No cars ready to sell"} · ${w.length} waiting for your cover</p>
      <a class="scanbig" href="#scan"><div><b>Get cover</b><span>Scan the licence disc or upload a photo</span></div>${icon("scan", "", "")}</a></div>
    <div class="h-give"><div class="sec first"><h2>Give cover</h2></div>
      <a class="queue" href="#give"><div class="stk">${w.slice(0, 4).map(x => `<i style="${ph(x.p)}"></i>`).join("")}</div><div style="flex:1"><b class="num">${w.length ? `${w.length} car${w.length > 1 ? "s" : ""} waiting` : "Queue clear"}</b><span class="sand small">${w.length ? "Place your blind cover, one car at a time" : "New cars appear here as dealers submit them"}</span></div>${icon("chev")}</a></div>
    <div class="h-call"><div class="sec"><h2>Ready to sell</h2></div><div class="tiles">${tiles}</div></div>
  </div></div>${homeDesk()}`;
}

/* ---------- desktop tables (trading-desk pattern) ---------- */
const thumb = p => `<span class="th dthumb" style="${ph(p)}"></span>`;
const carCell = (name, sub, href) => `${href ? `<a class="dcar" href="${href}">` : `<span class="dcar">`}<b>${esc(name)}</b><span class="sand small">${esc(sub)}</span>${href ? "</a>" : "</span>"}`;
const fig = n => `<span class="fig-n">${rand(n)}</span>`;
const statusTag = c => `<span class="tag ${ST[c.status][1]}">${ST[c.status][0]}</span>`;
function dtab(cols, rows, empty = "Nothing here yet.") {
  return `<table class="dtab"><thead><tr>${cols.map(([l, cls]) => `<th class="${cls}">${l ? esc(l) : cls === "tc" ? '<span class="sr">Photo</span>' : '<span class="sr">Actions</span>'}</th>`).join("")}</tr></thead>
    <tbody>${rows.length ? rows.map(r => `<tr>${r.map((v, i) => `<td class="${cols[i][1]}">${v}</td>`).join("")}</tr>`).join("") : `<tr><td colspan="${cols.length}" class="empty">${empty}</td></tr>`}</tbody></table>`;
}
/* sample market figures and headlines for the prototype; the real app needs a chosen source */
const MARKET = [["Petrol 95, inland", "R 23.41 / litre", "+37c from Wed", "up"], ["Diesel 50ppm, inland", "R 21.06 / litre", "−12c from Wed", "down"], ["Prime lending rate", "10.50%", "Unchanged in Nov", ""], ["Used-vehicle price index", "+4.1%", "Year on year, Q3", "up"]];
const NEWS = [["New-vehicle sales up 9% in November, bakkies lead", "naamsa", 1], ["Fuel prices move on Wednesday: petrol up, diesel down", "Department of Energy", 2], ["Reserve Bank holds the repo rate at 7%", "SARB", 13], ["Used-car prices rise 4.1% year on year", "Price index report", 16], ["Double cabs keep their value best after three years", "Industry report", 21]];
/* since you last signed in */
const fmtWhen = t => new Date(t).toLocaleString("en-ZA", { weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
function sinceList() { const t = S.since || TODAY.getTime() - 10 * H; return S.mine.map(m => ({ m, cs: m.covers.filter(v => v.at > t).sort((a, b) => b.amt - a.amt) })).filter(x => x.cs.length); }
function vSince() {
  const g = sinceList(), n = g.reduce((s, x) => s + x.cs.length, 0), when = fmtWhen(S.since || TODAY.getTime() - 10 * H);
  return `${head()}<div class="wrap page since"><div class="dh-head"><div><h1 class="h1">Since you last signed in</h1>
      <p class="sub">${n ? `${n} new cover${n > 1 ? "s" : ""} on ${g.length} of your car${g.length > 1 ? "s" : ""} since ${when}` : `No new covers since ${when}.`}</p></div><a class="btn primary" href="#home">Go to Home</a></div>
    <div class="since-grid">${g.map(({ m, cs }) => { const top = topCover(m); return `<section class="dh-block since-car">
      <a class="since-h" href="#car/${m.id}">${thumb(m.p)}<span class="dcar"><b>${esc(nm(m))}</b><span class="sand small">${esc(m.plate)} · ${cs.length} new of ${m.covers.length} · highest ${rand(top.amt)}</span></span></a>
      <ul class="rows">${cs.map(v => `<li><span><b>${esc(v.who)}</b>${v.amt === top.amt ? ' <span class="tag">Highest</span>' : ""}<span class="sand small" style="display:block">${esc(v.dealer)} · ${esc(v.region)} · ${ago(v.at)}</span></span><b class="fig-n">${rand(v.amt)}</b></li>`).join("")}</ul>
      <div class="since-act">${m.status === "call" ? `<span class="sand small">${feedLine(m)}</span>` : ""}<a class="btn ghost sm" href="#car/${m.id}">${m.status === "call" ? "Choose a cover" : "Open the car"}</a></div></section>`; }).join("")}</div></div>`;
}
/* the spread of live covers on a car, so no single price is suggested */
const openCv = x => !x.declined; // covers stay open until the outcome (#454)
const coverRange = c => { const a = c.covers.filter(openCv).map(x => x.amt); if (!a.length) return "No live covers"; const lo = Math.min(...a), hi = Math.max(...a); return lo === hi ? rand(lo) : `${rand(lo)}–${rand(hi)}`; };
/* Close the trade (real CloseTrade/OutcomeSheet): who bought it, the agreed price, saved as the outcome. */
const OUTSIDE = "Someone outside TradeAPP", PICK = "Choose who bought it";
const buyerOpt = y => `${y.who} · ${y.dealer}`;
function outcomeSheet(c, k) {
  if (!c) return; const cv = [...c.covers].sort((a, b) => b.amt - a.amt), x = k == null || isNaN(k) ? null : cv[k];
  sheet(`<h2 id="sheet-title">Close the trade</h2><p class="sand">${esc(nm(c))}</p><form data-form="outcome" data-id="${c.id}" novalidate>
    ${select("Who bought it?", "oc-b", [PICK, ...cv.filter(y => !y.declined).map(buyerOpt), OUTSIDE], x ? buyerOpt(x) : PICK, 'data-act-in="ocb"')}
    <p class="sand small" data-ocnote>${x ? `Their cover was ${rand(x.amt)}, placed ${ago(x.at)}.` : "Pick the dealer, or someone outside TradeAPP."}</p>
    ${field("Agreed price", "oc-a", x ? sp(x.amt) : "", 'inputmode="numeric" placeholder="Enter price" data-thousands', '<span class="pre">R</span>')}
    <p class="hint">Change the price if you agreed a different amount. A manager at your dealership records the outcome.</p>
    <p class="hint err" role="alert" data-err hidden></p>
    <button class="btn primary block" type="submit" data-ocsave>${x ? `Save: sold to ${esc(x.who)}` : "Save: deal done"}</button><button class="btn ghost block" type="button" data-act="close">Cancel</button></form>`);
}
function homeDesk() {
  const c = calls(), w = waiting(), month = S.mine.filter(x => new Date(x.submitted).getMonth() === TODAY.getMonth());
  const given = S.queue.filter(x => x.my).length, valuing = S.mine.filter(x => x.status === "valuing");
  const since = sinceList(), nNew = since.reduce((s, x) => s + x.cs.length, 0), newIds = new Set(since.map(x => x.m.id));
  const todo = [...c.map(x => ({ k: "call", at: feedEnd(x), x })), ...w.map(x => ({ k: "give", at: x.closes, x }))].sort((p1, p2) => p1.at - p2.at);
  const TF = [["all", "All", () => true], ["call", "Ready to sell", x => x.k === "call"], ["give", "Give cover", x => x.k === "give"], ["today", "Leaving the feed within 24h", x => x.k === "give" && x.at - TODAY < D]];
  const tf = TF.find(f => f[0] === (ui.todoF || "all")) || TF[0], shown = todo.filter(tf[2]);
  const hot = at => at - TODAY < D;
  const row = ({ k, at, x }) => k === "call"
    ? [thumb(x.p), `${carCell(nm(x), `${x.plate} · ${x.id}`, `#car/${x.id}`)}${newIds.has(x.id) ? '<span class="dtags"><span class="tag">New covers</span></span>' : ""}`,
      `<span class="sand small">${x.covers.length} cover${x.covers.length > 1 ? "s" : ""}</span><br><span class="fig-n">${coverRange(x).replace("–", "–<wbr>")}</span>`,
      at > TODAY ? `${left(at)}<br><span class="sand small">left in the feed</span>` : `<span class="sand">Out of the feed</span><br><span class="sand small">covers stay open</span>`, `<a class="btn ghost sm" href="#car/${x.id}">Choose a cover</a>`]
    : [thumb(x.p), `${carCell(x.name, `${x.plate} · ${x.town}`, `#cover/${x.id}`)}${x.my?.off ? `<span class="dtags">${backTag(x)}</span>` : ""}`,
      `<span class="sand small">TransUnion trade</span><br>${fig(x.trade)}`,
      `<span class="${hot(at) ? "amber" : ""}">${left(at)}</span><br><span class="sand small">left in the feed</span>`, `<button class="btn ${hot(at) ? "primary" : "ghost"} sm" data-act="togive" data-v="${x.id}">Give cover</button>`];
  const act = [...S.mine.flatMap(m => m.covers.map(v => ({ at: v.at, t: `${esc(v.who)} covered your ${esc(m.make)} ${esc(m.model)}`, sub: "", v: rand(v.amt), href: `#car/${m.id}` }))),
    ...S.queue.filter(q => q.my).map(q => ({ at: q.my.at, t: `You covered the ${esc(q.name.slice(5))}`, sub: "", v: rand(q.my.amt), href: `#cover/${q.id}` })),
    ...S.queue.filter(q => !q.declined).map(q => ({ at: q.closes - 14 * D, t: `New in the queue: ${esc(q.name)}`, sub: esc(q.town), v: "", href: `#cover/${q.id}` })),
    ...(FEATURES.rewards ? S.points.activity.map(x => ({ at: x.at, t: esc(x.what), sub: "", v: `+${x.pts} points`, href: "#rewards" })) : [])]
    .filter(x => x.at <= TODAY.getTime()).sort((p1, p2) => p2.at - p1.at).slice(0, 6);
  return `<section class="wrap page desk-only home-d"><div class="dh-head"><div><h1 class="h1">${esc(S.me.dealership)}</h1>
      <p class="sub num">${c.length ? `<span class="amber">${c.length} car${c.length > 1 ? "s" : ""} ready to sell</span>` : "No cars ready to sell"} · ${w.length} waiting for your cover${valuing.length ? ` · ${valuing.length} awaiting valuation` : ""}</p></div>
      <a class="btn primary" href="#scan">${icon("scan", "s")}Get cover</a></div>
    <div class="dh-grid">
      <section class="dh-block todo"><div class="sec"><h2>To do, soonest first</h2><span class="sand small"><a class="link" style="padding:0" href="#submissions">Submissions</a> · <a class="link" style="padding:0" href="#give">Cover queue</a></span></div>
        ${nNew ? `<div class="callout ok todo-new"><span class="todo-n num">${nNew}</span><p><b>New cover${nNew > 1 ? "s" : ""} since you last signed in</b><span class="sand small">On ${since.length} of your car${since.length > 1 ? "s" : ""}. Any cover can be chosen.</span></p><a class="btn primary sm" href="#since">See what's new</a></div>` : ""}
        <div class="chips todo-f" role="group" aria-label="Filter the to-do list">${TF.map(([k, l, f]) => `<button type="button" class="chip" aria-pressed="${tf[0] === k}" data-act="todof" data-v="${k}">${l} · ${todo.filter(f).length}</button>`).join("")}</div>
        <div class="todo-scroll" data-todo>${dtab([["", "tc"], ["Car", ""], ["Covers or trade value", "r"], ["Live feed", "r"], ["", "r"]], shown.map(row),
          todo.length ? `Nothing matches this filter. <button type="button" class="link" data-act="todof" data-v="all">Show all</button>` : "Nothing to do right now. New cars and covers show here.")}</div></section>
      <aside class="stack dh-rail">
      <div class="panel dh-block"><h2>This month</h2><ul class="rows"><li><span class="sand">Cars submitted</span><b class="num">${month.length}</b></li><li><span class="sand">Deals done</span><b class="num">${S.mine.filter(x => x.status === "done" && new Date(x.outcome.at).getMonth() === TODAY.getMonth()).length}</b></li><li><span class="sand">Covers given</span><b class="num">${given}</b></li>${FEATURES.rewards ? `<li><span class="sand">Reward points</span><b class="num">${sp(balance())}</b></li>` : ""}</ul></div>
      <div class="panel dh-block"><header><h2>Recent activity</h2><a class="link" href="#history">History</a></header>
        <ul class="rows act">${act.map(x => `<li><a href="${x.href}"><span>${x.t}<span class="sand small" style="display:block">${x.sub ? `${x.sub} · ` : ""}${ago(x.at)}</span></span>${x.v ? `<b class="num">${x.v}</b>` : ""}</a></li>`).join("")}</ul></div>
      <div class="panel dh-block"><header><h2>Market</h2><span class="sand small">Sample figures</span></header><ul class="rows mkt">${MARKET.map(([l, v, ch, dir]) => `<li><span><span class="sand">${l}</span><span class="small sand" style="display:flex;align-items:center;gap:4px">${dir ? icon(dir, "s") : ""}${ch}</span></span><b class="fig-n">${v}</b></li>`).join("")}</ul></div>
      <div class="panel dh-block"><header><h2>Industry news</h2><span class="sand small">Sample headlines</span></header><ul class="news">${NEWS.map(([h, src, d]) => `<li><b>${esc(h)}</b><span class="sand small">Sample · ${esc(src)} · ${d === 1 ? "yesterday" : `${d} days ago`}</span></li>`).join("")}</ul></div>
    </aside></div></section>`;
}
function carGauge(c, covers, val) {
  const tr = c.tu.trade, lo = Math.round(tr * .95 / 1000) * 1000, hi = Math.round(tr * 1.05 / 1000) * 1000, amts = covers.map(x => x.amt);
  const min = Math.floor(Math.min(lo, ...amts) * .92 / 1000) * 1000, max = Math.ceil(Math.max(c.tu.retail, ...amts) * 1.03 / 1000) * 1000;
  return `<div class="cgauge">${gauge({ min, max, lo, hi, val: tr, dots: amts, amt: tr, title: "TransUnion trade value", caption: "Each dot is a cover", id: `car:${c.id}` })}
    <ul class="rows"><li><span class="sand"><i class="lg band"></i>Close to the trade value</span><b>${rand(lo)}–${rand(hi)}</b></li><li><span class="sand">Retail value</span><b>${rand(c.tu.retail)}</b></li></ul></div>`;
}
const hiCv = cv => cv.find(openCv);
const dealShut = c => c.status === "done" || c.status === "nodeal";
const isBuyer = (c, x) => c.status === "done" && x.who === c.outcome.to;
// a cover on a closed deal shows what happened to it; an open one counts down
const cvWhen = (c, x, phone) => isBuyer(c, x) ? `<span class="green">Bought for ${rand(c.outcome.amt)}</span>`
  : c.status === "done" ? `<span class="sand">Closed with the sale</span>` : c.status === "nodeal" ? `<span class="sand">Closed, no deal</span>`
  : `<span class="sand">Open</span>`;
function coverTable(c, covers, val, noGauge) {
  return `<section class="desk-only ctab">
    ${noGauge ? "" : c.tu.trade ? carGauge(c, covers, val) : `<p class="sand small">Retail value ${rand(c.tu.retail)}</p>`}
    ${dtab([["Dealer", ""], [dealShut(c) ? "Result" : "Status", "r"], ["Vs trade value", "r"], ["Cover", "r"], ["", "r"]], covers.map((x, k) => [
      `<span class="dcar${x.declined ? " cv-off" : ""}"><b>${esc(x.who)}</b><span class="sand small">${x.declined ? "You declined this cover. The dealer can give you another price while the car is in the live feed." : `${esc(x.dealer)} · ${esc(x.region)} · placed ${ago(x.at)}`}</span>${x.declined ? '<span class="dtags"><span class="tag dim">Declined</span></span>' : isBuyer(c, x) ? '<span class="dtags"><span class="tag green">Bought</span></span>' : !dealShut(c) && x === hiCv(covers) ? '<span class="dtags"><span class="tag">Highest</span></span>' : ""}</span>`,
      cvWhen(c, x), val ? (x.amt === val ? "at valuation" : `${x.amt > val ? "+" : "−"}${rand(Math.abs(x.amt - val))}`) : "—", fig(x.amt),
      `<span class="dact"><a class="round" href="tel:${digits(x.phone)}" aria-label="Call ${esc(x.who)} on ${esc(x.phone)}" title="Call ${esc(x.phone)}">${icon("phone", "s")}</a><a class="round" href="https://wa.me/27${digits(x.phone).slice(1)}" target="_blank" rel="noopener" aria-label="WhatsApp ${esc(x.who)}" title="WhatsApp">${icon("chat", "s")}</a>${c.status === "call" && openCv(x) ? `<button class="btn primary sm" data-act="sellto" data-v="${c.id}" data-k="${k}">Sell to</button>` : ""}${c.status === "call" && openCv(x) ? `<button class="btn ghost sm" data-act="declinecover" data-v="${c.id}" data-ci="${c.covers.indexOf(x)}">Decline</button>` : ""}</span>`]))}</section>`;
}
const vinRows = () => { const q = (ui.vinQ || "").trim().toLowerCase(); return S.reports.filter(r => !q || `${r.car} ${r.vin} ${r.type}`.toLowerCase().includes(q)); };
const vinEmpty = () => (ui.vinQ || "").trim() ? "No reports match. Try a make, model or part of the VIN." : "No reports yet.";
function vinTable() {
  return `<div class="desk-only vscroll">${dtab([["", "tc"], ["Car and VIN", ""], ["Report", ""], ["Status", ""], ["", "r"]], vinRows().map(r => [thumb(photoOfVin(r.vin)), carCell(r.car, r.vin), `${esc(r.type)}<span class="sand small" style="display:block">Ordered ${day(r.at)}</span>`,
    r.status === "Ready" ? `<span class="tag green">Ready</span>` : `<span class="tag dim">Processing</span>`, r.status === "Ready" ? `<button class="btn ghost sm" data-act="viewreport" data-v="${r.id}">Download PDF</button>` : ""]), vinEmpty())}</div>`;
}

/* ================= get cover / scan ================= */
function vScan() {
  const link = ui.link;
  return `<div class="cam" role="region" aria-label="Disc scanner">
    <div class="bar"><a class="round on-photo" href="#home" aria-label="Close">${icon("x")}</a><h1>Scan licence disc</h1></div>
    <div class="ring" data-ring></div><p class="tip" data-tip>Fit the disc inside the circle</p>
    <div class="ctl"><label class="side" style="cursor:pointer"><span class="round">${icon("upload")}</span>Upload photo<input type="file" accept="image/*" class="sr" data-file></label>
      <button class="shutter" aria-label="Capture" data-act="capture"><i></i></button>
      <button class="side" data-act="manual"><span class="round">${icon("type")}</span>Type it</button></div></div>
  <div class="wrap gc-desk">
    <div class="gc-head"><div><h1 class="h1">Get cover</h1><p class="sub">Read the licence disc, or type the registration and VIN. The car is valued at its TransUnion trade value and dealers place blind covers.</p></div>
      ${S.draft ? `<p class="sand small">1 draft saved · <a class="link" style="padding:0" href="#submit/${S.draft.step}">Resume ${esc(draftName())}</a></p>` : ""}</div>
    <section class="panel gc-scan"><header><div><h2>Read the disc</h2><p class="sand small">Pick how you'll read it. Everything on the disc fills in for you.</p></div></header>
      <div class="chips" role="group" aria-label="How to read the disc">${GM.map(([k, l, i]) => `<button type="button" class="chip" data-act="gm" data-v="${k}" aria-pressed="${gm() === k}">${icon(i, "s")}${l}</button>`).join("")}</div>
      <div class="gc-stage" data-stage="${gm()}">${gcStage(link)}</div></section>
    <form class="panel gc-enter" data-form="enter" novalidate><header><div><h2>Enter it yourself</h2><p class="sand small">Type them from the disc or the logbook.</p></div></header>
      ${field("Registration", "reg", "", 'placeholder="e.g. CA 482-913" autocomplete="off" data-act-in="vincheck"')}
      <div class="field"><label for="vin">VIN</label><div class="input"><input id="vin" class="num" placeholder="17 characters" maxlength="20" autocomplete="off" style="letter-spacing:.06em" data-act-in="vincheck"></div><p class="hint" data-vinhint></p></div>
      <button class="btn ghost" type="submit" data-vingo disabled>Continue to vehicle details</button></form>
    <section class="gc-recent"><div class="sec"><h2>Current covers</h2><a class="link" href="#submissions">All submissions</a></div><div class="gscroll">${dtab([["", "tc"], ["Car", ""], ["Covers", "r"], ["Highest cover", "r"], ["Last cover", "r"], ["Live feed", "r"], ["Status", "r"]], S.mine.filter(c => c.status === "call" || c.status === "valuing").map(c => { const last = c.covers.reduce((a, v) => Math.max(a, v.at), 0);
      return [thumb(c.p), carCell(nm(c), `${c.plate} · ${c.id}`, `#car/${c.id}`), c.covers.length, c.covers.length ? fig(topCover(c).amt) : "—", last ? ago(last) : "—", inFeed(c) ? `${left(feedEnd(c))} left` : "Out of the feed", statusTag(c)]; }), "No covers yet")}</div></section>
  </div>`;
}
/* desktop ways in to a disc read */
const GM = [["cam", "This computer's camera", "camera"], ["phone", "My phone", "phone"], ["wedge", "Handheld scanner", "barcode"], ["upload", "Upload a photo", "upload"]];
const gm = () => ui.gm || "phone";
let CAM = null;
function stopCam() { CAM?.getTracks().forEach(t => t.stop()); CAM = null; }
function gcStage(link) {
  const phone = esc(S.me.phone.replace(/\d{3} (\d{4})$/, "••• $1"));
  if (gm() === "cam") return `<video data-cam playsinline muted></video><span class="vring" aria-hidden="true"></span>
    <div class="gs-in cam-idle">${ui.camErr ? `<b>${esc(ui.camErr)}</b>` : `<b>Hold the disc up to your camera</b><p class="sand small">Fit it inside the circle. A laptop's built-in camera or a USB webcam both work.</p>`}
      <button type="button" class="btn primary sm" data-act="camstart">${icon("camera", "s")}${ui.camErr ? "Try again" : "Start camera"}</button></div>
    <div class="cam-live"><span class="sand small">Fit the disc inside the circle</span><button type="button" class="btn primary sm" data-act="camcap">${icon("check", "s")}Read the disc</button><button type="button" class="btn ghost sm" data-act="camstop">Stop camera</button></div>`;
  if (gm() === "phone") return `<div class="gs-in">${link ? `<b>Waiting for the scan…</b><p class="sand small">Link sent to ${phone}. Open it on your phone and scan the disc; the details land here. The link works for 15 minutes.</p>
      <div class="gs-row"><button type="button" class="btn primary sm" data-act="simscan">${icon("check", "s")}Simulate the phone scan</button><button type="button" class="btn ghost sm" data-act="sendlink">Send a new link</button></div>`
    : `<b>Scan with your phone</b><p class="sand small">We'll text a scan link to ${phone}. The details land here as soon as the disc is read.</p><div class="gs-row"><button type="button" class="btn primary sm" data-act="sendlink">${icon("link", "s")}Send scan link</button></div>`}</div>`;
  if (gm() === "wedge") return `<form class="gs-in" data-form="wedge" novalidate><b><label for="wedge-in">Scan the barcode on the disc</label></b><p class="sand small">Any USB or Bluetooth 2D barcode scanner that types into the page works. Click the box, then scan.</p>
      <div class="input"><input id="wedge-in" autocomplete="off" spellcheck="false" placeholder="Waiting for the scanner…" data-autofocus></div><p class="err" data-err role="alert"></p>
      <div class="gs-row"><button type="button" class="btn ghost sm" data-act="simwedge">Simulate a scan</button></div></form>`;
  return `<label class="gs-in drop" data-drop>${icon("upload")}<b>Drop a photo of the disc here</b><p class="sand small">or click to choose one from this computer</p><input type="file" accept="image/*" class="sr" data-file></label>`;
}
async function camStart() {
  ui.camErr = null;
  if (!window.isSecureContext || !navigator.mediaDevices?.getUserMedia) return camFail("This page can't use the camera here. Open TradeAPP over a secure (https) link, or pick another way.");
  try {
    CAM = await navigator.mediaDevices.getUserMedia({ audio: false, video: { facingMode: "environment", width: { ideal: 1280 } } });
    const v = $("[data-cam]"); v.srcObject = CAM; await v.play(); $(".gc-stage").classList.add("live");
  } catch (e) { camFail(e.name === "NotAllowedError" ? "Camera access is blocked. Allow it from the address bar, or pick another way." : "No camera found on this computer. Send a link to your phone or use a scanner."); }
}
function camFail(msg) { stopCam(); ui.camErr = msg; render(true); }
const DISC_SAMPLE = "%MVL1CC09%0157%4024T0B4%1%4024046J9YPK%CA615208%Double Cab%Toyota%Hilux%White%AHTKB3CD802719466%2GDC618804%2027-03-31%";

function draftName() { const f = S.draft?.f || {}; return [f.year, f.make, f.model].filter(Boolean).join(" ") || "your draft"; }
function newDraft(decoded, f = {}) {
  S.draft = { step: 1, decoded: !!decoded, f: Object.assign({ plate: "", vin: "", engine: "", register: "", expiry: "", mm: "", year: "", prod: "", make: "", model: "", deriv: "", colour: "", fuel: "", gearbox: "", province: "", km: "" }, decoded ? DECODED : {}, f),
    service: { history: "", lastDate: "", lastKm: "", warranty: "", maint: "", plan: "" }, cond: { overall: "", cosmetic: "", interior: "", mech: "", general: "", paint: "", accident: "" }, shots: [0, 0, 0, 0, 0, 0], recon: [["Bodywork", "", ""]] };
  save();
}
function decodeThen(msg) { const r = $("[data-ring]"), t = $("[data-tip]"); if (r) { r.classList.add("busy"); t.textContent = "Reading the disc…"; } toast(msg || "Reading the disc…"); setTimeout(() => { newDraft(true); go("submit/1"); toast("Licence disc read. Check the details."); }, 1200); }

/* ================= submit wizard ================= */
const COND = {"Excellent": "Looks new. No faults.", "Very good": "Minor wear. Nothing to fix.", "Good": "Scratches or dents. Small repairs.", "Fair": "Visible damage or mechanical problems."};
const STEPS = ["Vehicle", "Service history & plans", "Condition & photos", "Recon & submit"];
function vSubmit(step) {
  if (!S.draft) newDraft(false);
  const desk = isDesk(), ST = desk ? DSTEPS : STEPS, N = ST.length;
  const d = S.draft; step = Math.min(N, Math.max(1, +step || d.step)); d.step = step; save();
  const f = d.f, yrs = Array.from({ length: 22 }, (_, i) => String(2026 - i));
  const bind = p => `data-bind="${p}"`;
  let body = "";
  if (step === 1) body = `${d.decoded ? `<div class="callout ok"><div style="flex:1"><b>Licence disc read</b><p class="sand small">${esc(draftName())} ${esc(f.deriv)} · check the details below</p></div><a class="btn ghost sm" href="#scan">Re-scan</a></div>` : ""}
    <div class="grid3" style="margin-top:16px">${field("Registration", "s-plate", f.plate, bind("f.plate"))}${desk ? vinField("s-vin", f.vin, bind("f.vin") + ' maxlength="18" style="letter-spacing:.06em"') : field("VIN", "s-vin", f.vin, bind("f.vin") + ' maxlength="17" style="letter-spacing:.06em"')}${field("Engine number", "s-eng", f.engine, bind("f.engine"))}
    ${field("Register / control no.", "s-reg", f.register, bind("f.register"))}${field("Licence disc expiry", "s-exp", f.expiry, bind("f.expiry") + ' placeholder="MM / YYYY"')}${field("M&M code", "s-mm", f.mm, bind("f.mm"))}</div>
    <div class="sec" style="margin-top:26px"><h2>Specification</h2></div>
    <div class="grid3">${select("Year registered", "s-yr", ["", ...yrs], f.year, bind("f.year"))}${select("Year of production", "s-pr", ["", ...yrs], f.prod, bind("f.prod"))}${select("Make", "s-mk", ["", ...Object.keys(MAKES)], f.make, bind("f.make") + ' data-rerender')}
    ${select("Model", "s-md", ["", ...(MAKES[f.make] || [])], f.model, bind("f.model"))}${field("Derivative", "s-dv", f.deriv, bind("f.deriv") + ' placeholder="e.g. 2.4 GD-6 Raider"')}${select("Colour", "s-cl", ["", "White", "Silver", "Grey", "Black", "Blue", "Red", "Other"], f.colour, bind("f.colour"))}
    ${select("Fuel type", "s-fu", ["", "Diesel", "Petrol", "Hybrid", "Electric"], f.fuel, bind("f.fuel"))}${select("Transmission", "s-tr", ["", "Manual", "Automatic"], f.gearbox, bind("f.gearbox"))}${select("Province", "s-pv", ["", ...PROVINCES], f.province, bind("f.province"))}</div>
    <div class="grid2" style="max-width:740px;margin-top:14px">${field("Current mileage (km)", "s-km", f.km ? sp(digits(f.km)) : "", bind("f.km") + ' inputmode="numeric" placeholder="e.g. 86 000" data-thousands')}${select("Body type", "s-bt", ["", ...BODY_TYPES], f.body || "", bind("f.body"))}</div>
    <label class="check"><input type="checkbox" data-act-in="unseen" ${d.unseen ? "checked" : ""}><span>I haven't seen the car: value it as if perfect, subject to view and less to spend</span></label>${desk ? `
    <div class="sec" style="margin-top:26px"><h2>Extras fitted</h2><span class="sand small">Pick all that apply. Covering dealers ask about these.</span></div>
    <div class="chips" role="group" aria-label="Extras fitted">${EXTRAS.map(x => `<button type="button" class="chip" aria-pressed="${(d.extras || []).includes(x)}" data-act="extra" data-v="${esc(x)}">${esc(x)}</button>`).join("")}</div>` : ""}`;
  if (step === 2) { const s = d.service; body = d.unseen ? unseenNote("the service history") : `<div class="field"><span class="lab2 sand small">Service history</span><div class="chips">${chips("service.history", ["Full, with agents", "Full, agents and non-agents", "Partial", "None"], s.history)}</div></div>
    <div class="grid2" style="margin-top:16px">${field("Last service date", "s-ld", s.lastDate, bind("service.lastDate") + ' placeholder="MM / YYYY"')}${field("Last service mileage", "s-lk", s.lastKm, bind("service.lastKm") + ' inputmode="numeric" data-thousands')}</div>
    <div class="grid3" style="margin-top:16px">${[["Factory warranty", "warranty"], ["Maintenance plan", "maint"], ["Service plan", "plan"]].map(([l, k]) => `<div class="field"><span class="lab2 sand small">${l}</span><div class="seg2">${chips("service." + k, ["Active", "Expired"], s[k])}</div></div>`).join("")}</div>`; }
  if (step === 3) { const c = d.cond; body = `${d.unseen ? unseenNote("the condition") : `<div class="field"><span class="lab2 sand small">Overall condition</span><div class="chips">${chips("cond.overall", Object.keys(COND), c.overall)}</div><p class="hint" data-desc="cond.overall">${COND[c.overall] || "Choose the one that fits best."}</p></div>
    <div class="grid2" style="margin-top:16px">${[["Cosmetic appearance", "cosmetic"], ["Interior condition", "interior"], ["Mechanical health", "mech"], ["General condition", "general"]].map(([l, k]) => `<div class="field"><span class="lab2 sand small">${l}</span><div class="seg3">${chips("cond." + k, ["Poor", "Fair", "Good"], c[k])}</div></div>`).join("")}</div>${desk ? panelMap(d) : ""}`}
    <div class="field" style="margin-top:18px"><span class="lab2 sand small">Photos · ${d.shots.filter(Boolean).length} of 6 photos</span><div class="shots">${SHOTS.map((s, i) => `<button type="button" class="shot ${d.shots[i] ? "on" : ""}" style="--ph:url('${PH[photoFor(f)]?.[0] || ""}')" data-act="shot" data-v="${i}" aria-pressed="${!!d.shots[i]}">${icon(d.shots[i] ? "check" : "plus")}<span>${s}</span></button>`).join("")}</div><p class="hint">Tap a slot to add a sample photo.</p></div>
    ${d.unseen ? "" : `<div class="grid2" style="margin-top:16px">${[["Evidence of paint work", "paint"], ["Previous accident damage", "accident"]].map(([l, k]) => `<div class="field"><span class="lab2 sand small">${l}</span><div class="seg2">${chips("cond." + k, ["No", "Yes"], c[k], 'data-rerender')}</div></div>`).join("")}</div>
    ${c.paint === "Yes" ? `<div class="field" style="margin-top:12px"><span class="lab2 sand small">Paint repair quality</span><div class="seg3">${chips("cond.paintQ", PAINT_Q, c.paintQ)}</div></div>` : ""}
    ${c.accident === "Yes" ? `<div class="field" style="margin-top:12px"><span class="lab2 sand small">Type of damage</span><div class="chips">${DAMAGE.map(x => `<button type="button" class="chip" aria-pressed="${(c.dtypes || []).includes(x)}" data-act="dtype" data-v="${esc(x)}">${esc(x)}</button>`).join("")}</div></div>` : ""}`}`; }
  if (step === 4) body = d.unseen ? unseenNote("a recon estimate") : `<span class="lab2 sand small">Reconditioning costs</span><div class="stack" style="gap:8px;margin-top:6px">${d.recon.map((r, i) => `<div class="recon">
      <div class="input"><select aria-label="Category" data-bind="recon.${i}.0">${["Bodywork", "Tyres", "Mechanical", "Interior", "Glass", "Detailing", "Other"].map(o => `<option${o === r[0] ? " selected" : ""}>${o}</option>`).join("")}</select></div>
      <div class="input"><input aria-label="What needs doing" placeholder="Area, e.g. rear bumper" value="${esc(r[1])}" data-bind="recon.${i}.1"></div>
      <div class="input"><span class="pre">R</span><input aria-label="Cost" inputmode="numeric" placeholder="0" value="${r[2] ? sp(digits(r[2])) : ""}" data-bind="recon.${i}.2" data-thousands data-total></div>
      <button type="button" class="round" data-act="recondel" data-v="${i}" aria-label="Remove line">${icon("x")}</button></div>`).join("")}</div>
    <div style="display:flex;justify-content:space-between;align-items:center;margin-top:12px;flex-wrap:wrap;gap:12px"><button type="button" class="btn ghost sm" data-act="reconadd">+ Add recon line</button><span class="sand">Recon estimate <b class="big num" data-recon style="margin-left:8px">${rand(reconTotal())}</b></span></div>${desk ? "" : `
    <div class="callout dim" style="margin-top:22px"><div><b>What happens next</b><p class="sand small">Submitting accepts the TransUnion trade value as this car's valuation, and the car goes straight to cover. The car is in the live feed for 14 days, and covers stay open until you record the outcome. You'll be notified as covers land.</p></div></div>`}`;
  if (step === 5) body = reviewBody(d);
  const nav = ST.map((s, i) => `<a href="#submit/${i + 1}" ${i + 1 === step ? 'aria-current="step"' : ""} class="${i + 1 < step ? "done" : ""}" data-act="stepnav" data-v="${i + 1}"><i aria-hidden="true">${i + 1 < step ? icon("check", "s") : ""}</i>${s}</a>`).join("");
  const backBtn = step > 1 ? `<button type="button" class="btn ghost" data-act="stepback">Back</button>` : `<button type="button" class="btn ghost" data-act="savedraft">Save draft</button>`;
  const nextLbl = step < N ? (desk && ui.back5 ? "Back to review" : "Continue") : "Submit for cover";
  return `${head()}<div class="wrap wz"><aside class="wz-side" aria-label="Submission steps">${backTo("#scan", "Get cover")}${nav}
      <div style="margin-top:24px;display:grid;gap:8px"><button class="btn ghost" data-act="savedraft">Save draft</button><button class="link" data-act="resetdraft">Reset</button></div></aside>
    <form class="page" data-form="step" novalidate style="padding-top:0">
      <div class="steps" aria-hidden="true">${ST.map((_, i) => `<i class="${i < step ? "on" : ""}"></i>`).join("")}</div>
      ${desk ? `<div class="wz-top"><div><h1 class="h1">${ST[step - 1]}</h1><p class="sub">Step ${step} of ${N}</p></div><div class="wz-acts">${backBtn}<button class="btn primary" type="submit">${nextLbl}</button></div></div>` : `<h1 class="h1">${ST[step - 1]}</h1><p class="sub" style="margin-bottom:18px">Step ${step} of ${N}</p>`}${body}
      <p class="hint err" role="alert" data-err hidden style="margin-top:12px"></p>
      ${desk ? "" : `<div class="wz-foot">${backBtn}
        <button class="btn primary" type="submit">${nextLbl}</button></div>`}</form>
    <aside class="wz-sum">${PH[photoFor(f)] && d.shots.some(Boolean) ? `<div class="tile" style="height:200px;margin:0"><div class="photo" style="${ph(photoFor(f))}"></div></div>` : ""}
      <h2 class="h2">${esc([f.year, f.make, f.model, f.deriv].filter(Boolean).join(" ") || "New vehicle")}</h2><span class="sand small num">${esc(f.vin || "VIN not entered")}</span>
      <ul class="rows">${[["Mileage", f.km ? kms(digits(f.km)) : "—"], ["Service", d.service.history || "—"], ["Overall", d.cond.overall || "—"], ...(desk ? [["Extras", String((d.extras || []).length)], ["Panels marked", String(marked(d).length)]] : []), ["Photos", `${d.shots.filter(Boolean).length} / 6`], ["Recon est.", rand(reconTotal())]].map(([k, v]) => `<li><span class="sand">${k}</span><b>${esc(v)}</b></li>`).join("")}</ul></aside></div>`;
}
const TU_LOGO = '<svg class="tu-logo" viewBox="0 0 53.155021 14.075962" fill="currentColor" role="img" aria-label="TransUnion"><g transform="translate(-754.2898 -463.14141)"><path d="m 762.46542,472.74583 c -0.13229,-0.10584 -0.29104,-0.18521 -0.47625,-0.23813 -0.18521,-0.0529 -0.37042,-0.0794 -0.52917,-0.0794 -0.13229,0 -0.26458,0.0265 -0.39687,0.0529 -0.13229,0.0265 -0.26459,0.0794 -0.37042,0.1323 -0.10583,0.0529 -0.21167,0.13229 -0.3175,0.23812 -0.10583,0.10583 -0.15875,0.21167 -0.21167,0.3175 0,-0.18521 -0.0529,-0.3175 -0.15875,-0.42333 -0.0794,-0.10584 -0.21166,-0.18521 -0.34395,-0.23813 -0.1323,-0.0529 -0.29105,-0.0794 -0.4498,-0.0794 -0.15875,0 -0.3175,0.0265 -0.5027,0.0529 v 0.68792 c 0.10583,0 0.21166,0 0.26458,0.0265 0.0794,0.0265 0.10583,0.0529 0.13229,0.10583 0.0265,0.0529 0.0529,0.10584 0.0529,0.18521 0,0.0794 0,0.15875 0,0.26458 v 3.20146 h 1.00541 v -2.56646 c 0,-0.1852 0.0265,-0.34395 0.10584,-0.47625 0.0529,-0.13229 0.13229,-0.23812 0.23812,-0.3175 0.10584,-0.0794 0.23813,-0.15875 0.37042,-0.1852 0.13229,-0.0265 0.29104,-0.0794 0.42333,-0.0794 0.26459,0 0.50271,0.0529 0.71438,0.15875 v 0 z"/><path d="m 766.88396,476.26479 c -0.0794,-0.0265 -0.10583,-0.0794 -0.13229,-0.1323 -0.0265,-0.0529 -0.0529,-0.13229 -0.0529,-0.21166 0,-0.0794 0,-0.15875 0,-0.26459 v -2.80458 c -0.29104,-0.13229 -0.58208,-0.23812 -0.89958,-0.29104 -0.29104,-0.0794 -0.60854,-0.10583 -0.92604,-0.10583 -0.37042,0 -0.68792,0.0529 -1.00542,0.15875 -0.29104,0.10583 -0.55562,0.26458 -0.79375,0.47625 -0.23812,0.21166 -0.39687,0.44979 -0.52917,0.76729 -0.13229,0.29104 -0.21166,0.635 -0.21166,1.00541 0,0.3175 0.0265,0.60855 0.13229,0.87313 0.0794,0.26458 0.21167,0.50271 0.37042,0.71437 0.15875,0.21167 0.37041,0.37042 0.635,0.47625 0.26458,0.10584 0.55562,0.15875 0.87312,0.15875 0.3175,0 0.635,-0.0794 0.92604,-0.26458 0.29104,-0.15875 0.50271,-0.39687 0.60854,-0.71437 0,0.23812 0.0265,0.42333 0.10584,0.55562 0.0794,0.13229 0.15875,0.23813 0.29104,0.29104 0.13229,0.0794 0.26458,0.10584 0.42333,0.10584 0.15875,0 0.3175,0 0.47625,-0.0529 v -0.74083 c -0.13229,0.0265 -0.23812,0.0265 -0.29104,0 z m -1.16417,-1.53459 c 0,0.42334 -0.10583,0.74084 -0.3175,1.00542 -0.1852,0.26458 -0.47625,0.39687 -0.84666,0.39687 -0.42334,0 -0.71438,-0.13229 -0.92604,-0.37041 -0.21167,-0.23813 -0.29105,-0.55563 -0.29105,-0.97896 0,-0.23813 0.0529,-0.44979 0.1323,-0.66146 0.0794,-0.18521 0.15875,-0.37042 0.29104,-0.50271 0.13229,-0.13229 0.26458,-0.23812 0.44979,-0.3175 0.15875,-0.0794 0.37042,-0.10583 0.58208,-0.10583 0.13229,0 0.29104,0 0.44979,0.0265 0.15875,0.0265 0.3175,0.0794 0.47625,0.13229 z"/><path d="m 771.67292,472.98395 c -0.13229,-0.15875 -0.3175,-0.29104 -0.55563,-0.39687 -0.21166,-0.10584 -0.47625,-0.15875 -0.79375,-0.15875 -0.15875,0 -0.29104,0 -0.44979,0.0265 -0.15875,0.0265 -0.29104,0.0794 -0.42333,0.13229 -0.13229,0.0529 -0.26458,0.13229 -0.37042,0.23812 -0.10583,0.10584 -0.21166,0.21167 -0.26458,0.37042 0,-0.21167 -0.0529,-0.37042 -0.13229,-0.47625 -0.0794,-0.10583 -0.18521,-0.18521 -0.3175,-0.23813 -0.13229,-0.0265 -0.29104,-0.0529 -0.44979,-0.0529 -0.15875,0 -0.34396,0.0265 -0.50271,0.0529 v 0.68792 c 0.10583,0 0.21166,0 0.26458,0.0265 0.0794,0.0265 0.10583,0.0529 0.13229,0.10583 0.0265,0.0529 0.0529,0.10584 0.0529,0.18521 0,0.0794 0,0.18521 0,0.3175 v 3.14854 h 1.00542 v -2.51354 c 0,-0.18521 0.0264,-0.34396 0.0794,-0.47625 0.0529,-0.15875 0.13229,-0.26458 0.23813,-0.37042 0.10583,-0.10583 0.21166,-0.1852 0.34395,-0.23812 0.1323,-0.0529 0.29105,-0.0794 0.4498,-0.0794 0.29104,0 0.55562,0.10584 0.74083,0.29105 0.21167,0.1852 0.29104,0.47625 0.29104,0.8202 v 2.59292 h 1.00542 v -2.59292 c 0,-0.26458 -0.0265,-0.52916 -0.10584,-0.76729 0.0265,-0.26458 -0.0794,-0.44979 -0.23812,-0.635 z"/><path d="m 776.17084,474.65083 c -0.15875,-0.10584 -0.37042,-0.15875 -0.58209,-0.21167 -0.21166,-0.0529 -0.44979,-0.0794 -0.68791,-0.10583 -0.34396,-0.0529 -0.60855,-0.10584 -0.79375,-0.15875 -0.18521,-0.0794 -0.26459,-0.18521 -0.26459,-0.37042 0,-0.10583 0.0265,-0.18521 0.0794,-0.26458 0.0529,-0.0794 0.10583,-0.13229 0.21166,-0.18521 0.0794,-0.0529 0.18521,-0.10583 0.29105,-0.13229 0.10583,-0.0265 0.23812,-0.0529 0.34395,-0.0529 0.10584,0 0.23813,0 0.34396,0.0265 0.13229,0.0265 0.23813,0.0529 0.3175,0.10583 0.10584,0.0529 0.15875,0.10584 0.23813,0.18521 0.0529,0.0794 0.10583,0.15875 0.10583,0.26458 h 0.87313 c 0,-0.21166 -0.0265,-0.42333 -0.1323,-0.58208 -0.10583,-0.15875 -0.23812,-0.29104 -0.39687,-0.42333 -0.18521,-0.10584 -0.37042,-0.21167 -0.60854,-0.26459 -0.23813,-0.0529 -0.47625,-0.0794 -0.74084,-0.0794 -0.23812,0 -0.47625,0.0265 -0.71437,0.0794 -0.23813,0.0529 -0.42333,0.1323 -0.60854,0.26459 -0.18521,0.10583 -0.3175,0.26458 -0.42334,0.42333 -0.10583,0.15875 -0.15875,0.37042 -0.15875,0.60854 0,0.26459 0.0794,0.44979 0.18521,0.60854 0.13229,0.15875 0.26459,0.26459 0.44979,0.34396 0.18521,0.0794 0.39688,0.13229 0.635,0.18521 0.23813,0.0265 0.4498,0.0794 0.68792,0.10583 0.29104,0.0265 0.52917,0.10584 0.71438,0.18521 0.1852,0.0794 0.26458,0.21167 0.26458,0.42334 0,0.13229 -0.0265,0.23812 -0.10583,0.34395 -0.0794,0.0794 -0.15875,0.15875 -0.23813,0.21167 -0.10583,0.0529 -0.21167,0.0794 -0.34396,0.10583 -0.13229,0.0265 -0.23812,0.0265 -0.37041,0.0265 -0.1323,0 -0.23813,-0.0265 -0.37042,-0.0265 -0.10583,-0.0265 -0.21167,-0.0794 -0.3175,-0.13229 -0.10583,-0.0529 -0.15875,-0.13229 -0.23813,-0.21166 -0.0529,-0.0794 -0.10583,-0.18521 -0.10583,-0.29105 h -0.97896 c 0.0265,0.26459 0.0794,0.50271 0.21167,0.68792 0.13229,0.18521 0.26458,0.3175 0.47625,0.42333 0.18521,0.10584 0.39687,0.18521 0.635,0.23813 0.23812,0.0529 0.47625,0.0794 0.71437,0.0794 0.23813,0 0.47625,-0.0265 0.71438,-0.0794 0.23812,-0.0529 0.44979,-0.13229 0.60854,-0.26458 0.15875,-0.1323 0.3175,-0.26459 0.42333,-0.42334 0.10584,-0.18521 0.15875,-0.39687 0.15875,-0.635 0,-0.26458 -0.0529,-0.47625 -0.15875,-0.635 -0.0529,-0.18521 -0.1852,-0.29104 -0.34395,-0.39687 z"/><path d="m 787.38917,472.98395 c -0.13229,-0.15875 -0.3175,-0.29104 -0.55563,-0.39687 -0.21166,-0.10584 -0.47625,-0.15875 -0.79375,-0.15875 -0.15875,0 -0.29104,0 -0.44979,0.0265 -0.15875,0.0265 -0.29104,0.0794 -0.42333,0.13229 -0.13229,0.0529 -0.26458,0.13229 -0.37042,0.23812 -0.10583,0.10584 -0.21166,0.21167 -0.26458,0.37042 0,-0.21167 -0.0529,-0.37042 -0.13229,-0.47625 -0.0794,-0.10583 -0.18521,-0.18521 -0.3175,-0.23813 -0.13229,-0.0265 -0.29104,-0.0529 -0.44979,-0.0529 -0.15875,0 -0.34396,0.0265 -0.47625,0.0529 v 0.68792 c 0.10583,0 0.21166,0 0.26458,0.0265 0.0794,0.0265 0.10583,0.0529 0.13229,0.10583 0.0265,0.0529 0.0529,0.10584 0.0529,0.18521 0,0.0794 0,0.18521 0,0.3175 v 3.14854 h 1.00541 v -2.51354 c 0,-0.18521 0.0265,-0.34396 0.0794,-0.47625 0.0529,-0.15875 0.13229,-0.26458 0.23812,-0.37042 0.10584,-0.10583 0.21167,-0.1852 0.34396,-0.23812 0.13229,-0.0529 0.29104,-0.0794 0.44979,-0.0794 0.29105,0 0.55563,0.10584 0.74084,0.29105 0.21166,0.1852 0.29104,0.47625 0.29104,0.8202 v 2.59292 h 1.00542 v -2.59292 c 0,-0.26458 -0.0265,-0.52916 -0.10584,-0.76729 0,-0.26458 -0.10583,-0.44979 -0.26458,-0.635 z"/><path d="m 789.16188,470.57624 c -0.15875,0 -0.29104,0.0529 -0.42334,0.15875 -0.13229,0.10584 -0.1852,0.23813 -0.1852,0.4498 0,0.21166 0.0794,0.34395 0.1852,0.44979 0.1323,0.10583 0.26459,0.15875 0.42334,0.13229 0.15875,0 0.29104,-0.0529 0.39687,-0.15875 0.13229,-0.10583 0.18521,-0.23813 0.18521,-0.44979 0,-0.21167 -0.0529,-0.34396 -0.18521,-0.44979 -0.10583,-0.10584 -0.23812,-0.1323 -0.39687,-0.1323 z"/><path d="m 794.34771,473.01041 c -0.21167,-0.18521 -0.47625,-0.3175 -0.76729,-0.42333 -0.29104,-0.10584 -0.58208,-0.13229 -0.89958,-0.13229 -0.29105,0 -0.58209,0.0529 -0.84667,0.13229 -0.26458,0.10583 -0.52917,0.23812 -0.74083,0.42333 -0.21167,0.18521 -0.39688,0.42333 -0.52917,0.71438 -0.13229,0.29104 -0.21167,0.60854 -0.21167,1.00541 0,0.39688 0.0794,0.74084 0.21167,1.00542 0.13229,0.29104 0.3175,0.52917 0.52917,0.74083 0.21166,0.18521 0.47625,0.34396 0.74083,0.42334 0.29104,0.10583 0.55562,0.13229 0.87312,0.13229 0.29105,0 0.58209,-0.0529 0.87313,-0.13229 0.29104,-0.0794 0.52917,-0.23813 0.74083,-0.42334 0.21167,-0.18521 0.39688,-0.42333 0.52917,-0.74083 0.13229,-0.29104 0.21167,-0.635 0.21167,-1.00542 0,-0.39687 -0.0794,-0.71437 -0.21167,-1.00541 -0.10583,-0.29105 -0.29104,-0.52917 -0.50271,-0.71438 z m -0.39687,2.35479 c -0.0794,0.18521 -0.18521,0.3175 -0.29105,0.44979 -0.10583,0.1323 -0.26458,0.21167 -0.42333,0.26459 -0.15875,0.0529 -0.3175,0.10583 -0.47625,0.10583 -0.15875,0 -0.34396,-0.0265 -0.50271,-0.0794 -0.15875,-0.0529 -0.3175,-0.15875 -0.42333,-0.26459 -0.13229,-0.13229 -0.23813,-0.26458 -0.3175,-0.44979 -0.0794,-0.18521 -0.10583,-0.39687 -0.10583,-0.635 0,-0.23812 0.0264,-0.42333 0.10583,-0.60854 0.0794,-0.18521 0.15875,-0.3175 0.29104,-0.42333 0.13229,-0.10584 0.26458,-0.21167 0.42333,-0.26459 0.15875,-0.0529 0.3175,-0.0794 0.47625,-0.10583 0.15875,0 0.34396,0.0265 0.50271,0.0794 0.15875,0.0529 0.3175,0.1323 0.44979,0.26459 0.1323,0.10583 0.23813,0.26458 0.3175,0.44979 0.0794,0.18521 0.1323,0.39687 0.1323,0.635 -0.0265,0.18521 -0.0794,0.39687 -0.15875,0.58208 z"/><path d="m 754.42209,471.47583 v -0.9525 h 4.78895 v 0.9525 h -1.87854 v 5.50333 h -1.05833 v -5.50333 z"/><path d="m 777.49375,474.80958 v -4.28625 h 1.05834 v 4.25979 c 0,0.84667 0.635,1.32292 1.4552,1.32292 0.82021,0 1.42875,-0.47625 1.42875,-1.32292 v -4.25979 h 1.05834 v 4.28625 c 0,1.42875 -1.13771,2.24896 -2.48709,2.24896 -1.37583,0 -2.51354,-0.82021 -2.51354,-2.24896 z"/><path d="m 800.06271,475.92083 v -0.71438 0 -0.87312 c 0,-0.26459 -0.0265,-0.52917 -0.10583,-0.76729 -0.0794,-0.23813 -0.18521,-0.42334 -0.3175,-0.60855 -0.13229,-0.15875 -0.3175,-0.29104 -0.55563,-0.39687 -0.21166,-0.10583 -0.47625,-0.15875 -0.79375,-0.15875 -0.15875,0 -0.29104,0 -0.44979,0.0265 -0.15875,0.0265 -0.29104,0.0794 -0.42333,0.13229 -0.13229,0.0529 -0.26459,0.13229 -0.37042,0.23812 -0.10583,0.10584 -0.21167,0.21167 -0.26458,0.37042 0,-0.21167 -0.0529,-0.37042 -0.13229,-0.47625 -0.0794,-0.10583 -0.18521,-0.18521 -0.3175,-0.23812 -0.1323,-0.0265 -0.29105,-0.0529 -0.4498,-0.0529 -0.15875,0 -0.34395,0.0265 -0.47625,0.0529 v 0.68791 c 0.10584,0 0.21167,0 0.26459,0.0265 0.0794,0.0265 0.10583,0.0529 0.13229,0.10583 0.0265,0.0529 0.0529,0.10584 0.0529,0.18521 0,0.0794 0,0.18521 0,0.3175 v 3.14854 h 1.00541 v -2.51354 c 0,-0.18521 0.0265,-0.34396 0.0794,-0.47625 0.0529,-0.15875 0.13229,-0.26458 0.23812,-0.37041 0.10584,-0.10584 0.21167,-0.18521 0.34396,-0.23813 0.13229,-0.0529 0.29104,-0.0794 0.44979,-0.0794 0.29104,0 0.55563,0.10583 0.74084,0.29104 0.21166,0.18521 0.29104,0.47625 0.29104,0.82021 v 1.50812 0 0.10583 c 0,1.0848 0.66146,1.19063 1.53458,1.03188 v -0.635 c -0.39687,0.0265 -0.47625,-0.10583 -0.47625,-0.44979 z"/><path d="m 802.68209,463.27374 c -1.7198,0 -3.22792,0.92605 -4.02167,2.32834 -0.29104,0.55562 -0.34396,1.03187 -0.10583,1.42875 0.26458,0.47625 0.87312,0.52916 1.19062,0.52916 h 0.58208 l -0.21166,0.66146 c -0.13229,0.39688 -0.0794,0.84667 0.13229,1.13771 0.21167,0.29104 0.52917,0.44979 0.92604,0.44979 0.26458,0 0.55563,-0.0529 0.82021,-0.15875 -0.0794,-0.10583 -0.13229,-0.21166 -0.18521,-0.34396 -0.0265,-0.10583 -0.0794,-0.21166 -0.0794,-0.34395 -0.15875,0.0794 -0.34396,0.10583 -0.52917,0.10583 -0.10583,0 -0.26458,-0.0265 -0.34396,-0.15875 -0.0794,-0.10583 -0.10583,-0.26458 -0.0529,-0.44979 l 0.29105,-0.89959 h 0.92604 l 0.23812,-0.76729 h -0.89958 l 0.39687,-1.24354 h -0.79375 l -0.39687,1.24354 h -0.84667 c -0.26458,0 -0.42333,-0.0794 -0.50271,-0.21166 -0.0794,-0.15875 0,-0.47625 0.21167,-0.84667 v -0.0265 c 0.71438,-1.03187 1.87854,-1.71979 3.22792,-1.71979 2.14312,0 3.88937,1.74625 3.88937,3.88937 0,2.14313 -1.74625,3.88938 -3.88937,3.88938 -1.905,0 -3.4925,-1.37583 -3.83646,-3.175 l -0.74083,0.15875 c 0.42333,2.14312 2.30187,3.78354 4.57729,3.78354 2.56646,0 4.65666,-2.09021 4.65666,-4.65667 0.0265,-2.51354 -2.06375,-4.60375 -4.6302,-4.60375 z"/><path d="m 805.64542,469.20041 c -0.18521,0 -0.42333,-0.0265 -0.58208,-0.13229 -0.0529,-0.0529 -0.1323,-0.10583 -0.15875,-0.23813 v 0 c 0,-0.0529 0,-0.13229 0.0265,-0.21166 l 0.58209,-1.77271 v 0 h -0.79375 v 0 l -0.50271,1.53458 c 0,0 0,0 0,0 -0.13229,0.39688 -0.55563,0.71438 -0.92604,0.71438 -0.10584,0 -0.23813,-0.0265 -0.29104,-0.13229 -0.0529,-0.0794 -0.10584,-0.18521 -0.0265,-0.37042 l 0.58208,-1.77271 h -0.79375 l -0.50271,1.53458 c -0.13229,0.37042 -0.0794,0.7673 0.13229,1.05834 0.21167,0.26458 0.50271,0.42333 0.89959,0.42333 0.37041,0 0.76729,-0.15875 1.08479,-0.42333 0.10583,0.15875 0.23812,0.26458 0.42333,0.34396 0.26459,0.0794 0.42334,0.0794 0.60854,0.0794 0.0794,0 0.18521,-0.0265 0.21167,-0.0265 0.0265,-0.0265 0.0265,-0.0529 0.0529,-0.0794 0.0265,-0.0529 0.0529,-0.10584 0.0794,-0.15875 0.0265,-0.0529 0.0529,-0.10584 0.0794,-0.15875 0.0265,-0.0529 0.0529,-0.10584 0.0794,-0.15875 0.0265,-0.0265 0.0265,-0.0794 0.0529,-0.10584 -0.0794,0.0529 -0.18521,0.0529 -0.3175,0.0529 z"/><path d="m 801.09459,476.44999 c 0,-0.79375 1.19062,-0.79375 1.19062,0 0,0.79375 -1.19062,0.79375 -1.19062,0 z m 1.08479,0 c 0,-0.68791 -0.97896,-0.68791 -0.97896,0 0,0.68792 0.97896,0.68792 0.97896,0 z m -0.23813,0.26459 v 0 l -0.10583,0.0265 -0.15875,-0.21167 h -0.13229 v 0.21167 h -0.0794 v -0.58209 h 0.23813 c 0.10583,0 0.21166,0.0794 0.21166,0.18521 0,0.0794 -0.0529,0.15875 -0.13229,0.15875 z m -0.37041,-0.26459 h 0.13229 c 0.0794,0 0.13229,-0.0529 0.13229,-0.10583 0,-0.0794 -0.0529,-0.10583 -0.13229,-0.10583 h -0.13229 z"/></g></svg>';
const BODY_TYPES = ["Hatchback", "Sedan", "SUV", "Bakkie"], PAINT_Q = ["Excellent", "Fair", "Poor"], DAMAGE = ["Cosmetic", "Structural", "Mechanical", "Glass", "Electrical / Functional"];
const unseenNote = what => `<p class="sand">The car is unseen, so ${what} isn't needed. It's valued as if perfect, subject to view.</p>`;
const isDesk = () => matchMedia("(min-width:960px)").matches;
const DSTEPS = ["Vehicle", "Service history & plans", "Condition & photos", "Recon", "Review & submit"];
const EXTRAS = ["Canopy", "Tonneau cover", "Tow bar", "Nudge bar", "Roll bar", "Aftermarket wheels", "Lift kit", "Aftermarket sound", "Non-factory leather", "Sunroof"];
const vinField = (id, v, attrs) => `<div class="field"><label for="${id}">VIN</label><div class="input"><input id="${id}" class="num" value="${esc(v)}" autocomplete="off" ${attrs}><button type="button" class="in-act" data-act="scanvin" data-v="${id}">${icon("barcode", "s")}Scan</button></div></div>`;

/* body panels, seen from above, front at the top */
const PANELS = [["fbump", "Front bumper", [62, 10, 116, 26, 12]], ["bonnet", "Bonnet", [62, 40, 116, 78, 8]], ["wscreen", "Windscreen", [66, 122, 108, 30, 6], 1], ["roof", "Roof", [66, 156, 108, 98, 6]],
  ["rglass", "Rear window", [66, 258, 108, 24, 6], 1], ["boot", "Boot or tailgate", [62, 286, 116, 56, 8]], ["rbump", "Rear bumper", [62, 346, 116, 26, 12]],
  ["lff", "Left front fender", [24, 40, 34, 78, 8]], ["lfd", "Left front door", [24, 122, 34, 80, 6]], ["lrd", "Left rear door", [24, 206, 34, 76, 6]], ["lrq", "Left rear quarter", [24, 286, 34, 56, 8]],
  ["rff", "Right front fender", [182, 40, 34, 78, 8]], ["rfd", "Right front door", [182, 122, 34, 80, 6]], ["rrd", "Right rear door", [182, 206, 34, 76, 6]], ["rrq", "Right rear quarter", [182, 286, 34, 56, 8]]];
const DMG = ["No damage", "Scratches", "Dents", "Resprayed", "Needs replacing"];
const marked = d => PANELS.filter(([k]) => { const e = (d.damage || {})[k]; return e && ((e.s && e.s !== "No damage") || e.um); });
const dmgCls = s => ({ Scratches: "s-scr", Dents: "s-dent", Resprayed: "s-resp", "Needs replacing": "s-repl" }[s] || "");
function panelMap(d) {
  const dm = d.damage || {}, sel = PANELS.find(([k]) => k === ui.panel), e = sel ? dm[sel[0]] || {} : null, m = marked(d);
  return `<div class="sec" style="margin-top:22px"><h2>Body panels</h2><span class="sand small">Click a panel to mark damage or a paint-meter reading</span></div>
    <div class="dmg"><svg class="carmap" viewBox="0 0 240 384" role="group" aria-label="Body panels, seen from above, front at the top">
      ${[[14, 58], [218, 58], [14, 290], [218, 290]].map(([x, y]) => `<rect class="wh" x="${x - 6}" y="${y}" width="10" height="40" rx="4"/>`).join("")}
      ${PANELS.map(([k, l, [x, y, w, h, r], glass]) => { const st = (dm[k] || {}).s; return `<rect class="pn ${glass ? "glass" : ""} ${dmgCls(st)} ${ui.panel === k ? "sel" : ""}" x="${x}" y="${y}" width="${w}" height="${h}" rx="${r}" tabindex="0" role="button" aria-pressed="${ui.panel === k}" aria-label="${l}${st && st !== "No damage" ? `: ${st.toLowerCase()}` : ""}" data-act="panel" data-v="${k}"><title>${l}</title></rect>`; }).join("")}
    </svg>
    <div class="dmg-ed">${sel ? `<b>${sel[1]}</b>
      <div class="chips" role="group" aria-label="${sel[1]} condition">${DMG.map(s => `<button type="button" class="chip" aria-pressed="${(e.s || "No damage") === s}" data-act="pstate" data-v="${s}">${s}</button>`).join("")}</div>
      <div class="field" style="max-width:300px"><label for="pum">Paint meter reading in microns (optional)</label><div class="input"><input id="pum" inputmode="numeric" placeholder="e.g. 180" value="${esc(e.um || "")}" data-act-in="pum"></div></div>`
      : `<b>No panel selected</b><p class="sand small">Click a panel on the car to mark scratches, dents, a respray or a panel that needs replacing.</p>`}
      <div class="legend small sand"><span><i class="s-scr"></i>Scratches</span><span><i class="s-dent"></i>Dents</span><span><i class="s-resp"></i>Resprayed</span><span><i class="s-repl"></i>Needs replacing</span></div>
      <ul class="rows">${m.length ? m.map(([k, l]) => { const x = dm[k]; return `<li><span class="sand">${l}</span><b>${esc([x.s && x.s !== "No damage" ? x.s : "", x.um ? `${x.um} microns` : ""].filter(Boolean).join(" · "))}</b></li>`; }).join("") : `<li><span class="sand">No panels marked yet</span></li>`}</ul></div></div>`;
}
function reviewBody(d) {
  const f = d.f, s = d.service, c = d.cond, m = marked(d), dm = d.damage || {};
  const sect = (n, title, rows) => `<section class="rv"><header><h2>${title}</h2><button type="button" class="link" data-act="redit" data-v="${n}">Edit</button></header>
    <ul class="rows">${rows.map(([k, v]) => `<li><span class="sand">${k}</span><b>${esc(v || "—")}</b></li>`).join("")}</ul></section>`;
  return `<p class="sand">Check everything before it goes out. Dealers see this exactly as it is here.</p><div class="rv-grid">
    ${sect(1, "Vehicle", [["Registration", f.plate], ["VIN", f.vin], ["Vehicle", [f.year, f.make, f.model, f.deriv].filter(Boolean).join(" ")], ["Colour", f.colour], ["Fuel · gearbox", [f.fuel, f.gearbox].filter(Boolean).join(" · ")], ["Mileage", f.km ? kms(digits(f.km)) : ""], ["Body type", f.body], ["Province", f.province], ["Seen", d.unseen ? "Not seen: valued as if perfect, subject to view" : "Seen"], ["Extras fitted", (d.extras || []).join(", ") || "None"]])}
    ${sect(2, "Service history & plans", [["Service history", s.history], ["Last service", [s.lastDate, s.lastKm ? kms(digits(s.lastKm)) : ""].filter(Boolean).join(" · ")], ["Factory warranty", s.warranty], ["Maintenance plan", s.maint], ["Service plan", s.plan]])}
    ${sect(3, "Condition & photos", [["Overall", c.overall], ["Cosmetic · interior", [c.cosmetic || "—", c.interior || "—"].join(" · ")], ["Mechanical · general", [c.mech || "—", c.general || "—"].join(" · ")], ["Body panels", m.length ? m.map(([k, l]) => `${l} (${(dm[k].s && dm[k].s !== "No damage" ? dm[k].s : `${dm[k].um} microns`).toLowerCase()})`).join(", ") : "None marked"], ["Paint work · accident", [c.paint || "—", c.accident || "—"].join(" · ")], ["Photos", `${d.shots.filter(Boolean).length} of 6`]])}
    ${sect(4, "Recon", [...d.recon.filter(r => r[1] || digits(r[2])).map(r => [`${r[0]} · ${r[1] || "—"}`, rand(+digits(r[2]) || 0)]), ["Recon estimate", rand(reconTotal())]])}</div>
    <div class="callout dim" style="margin-top:22px"><div><b>What happens next</b><p class="sand small">Submitting accepts the TransUnion trade value as this car's valuation, and the car goes straight to cover. The car is in the live feed for 14 days, and covers stay open until you record the outcome. You'll be notified as covers land.</p></div></div>`;
}

/* trade-range gauge: a half dial, the trade range as a band, the needle on one amount */
const SWEPT = new Set();  // gauges whose needle has already swept in; re-renders place it without moving
const kRand = v => `${Math.round(v / 1000)}k`;
function gauge({ min, max, lo, hi, val, dots = [], amt, title, caption, id = "", compact = false }) {
  const cx = 130, cy = 132, r = 100, t = v => Math.max(0, Math.min(1, (v - min) / (max - min)));
  const pt = (v, rad) => { const a = Math.PI * t(v); return [(cx - rad * Math.cos(a)).toFixed(1), (cy - rad * Math.sin(a)).toFixed(1)]; };
  const arc = (v1, v2, rad) => `M${pt(v1, rad)} A${rad} ${rad} 0 0 1 ${pt(v2, rad)}`;
  const seg = (v, r1, r2) => `M${pt(v, r1)} L${pt(v, r2)}`;
  const ticks = Array.from({ length: 41 }, (_, i) => { const v = min + (max - min) * i / 40, major = i % 10 === 0; return `<path class="${major ? "g-maj" : "g-min"}" d="${seg(v, r + 11, r + (major ? 21 : 16))}"/>`; }).join("");
  const lbl = (v, rad, cls = "") => { const [x, y] = pt(v, rad), a = t(v); return `<text class="g-lbl ${cls}" x="${x}" y="${y}" text-anchor="${a < .35 ? "end" : a > .65 ? "start" : "middle"}">${kRand(v)}</text>`; };
  const deg = (-90 + 180 * t(amt)).toFixed(1), swept = SWEPT.has(id);
  return `<figure class="gauge ${compact ? "compact" : ""}" ${id ? `data-gauge="${id}"` : ""} data-min="${min}" data-max="${max}" data-lo="${lo}" data-hi="${hi}">
    <svg viewBox="0 -28 260 178" role="img" aria-label="${esc(title)} ${rand(amt)}. Close to the trade value between ${rand(lo)} and ${rand(hi)}${val ? `, TransUnion trade ${rand(val)}` : ""}.">
      <path class="g-face" d="M${cx - r + 8} ${cy} A${r - 8} ${r - 8} 0 0 1 ${cx + r - 8} ${cy} Z"/>
      ${ticks}
      <path class="g-track" d="${arc(min, max, r)}"/><path class="g-band" d="${arc(lo, hi, r)}"/>
      <path class="g-edge" d="${seg(lo, r - 9, r + 9)}"/><path class="g-edge" d="${seg(hi, r - 9, r + 9)}"/>
      ${lbl(lo, r + 30)}${lbl(hi, r + 30)}
      ${dots.map(v => { const [x, y] = pt(v, r - 20); return `<circle class="g-dot" cx="${x}" cy="${y}" r="3.5"/>`; }).join("")}
      ${val ? `<path class="g-val" d="M${pt(val, r - 12)} L${pt(val, r + 9)}"/>` : ""}
      <text class="g-end" x="${cx - r}" y="${cy + 16}" text-anchor="middle">${kRand(min)}</text><text class="g-end" x="${cx + r}" y="${cy + 16}" text-anchor="middle">${kRand(max)}</text>
      <g class="needle ${swept ? "still" : ""}" data-needle data-a="${deg}" ${id ? `data-k="${id}"` : ""} style="transform:rotate(${swept ? deg : -90}deg)">
        <path d="M${cx - 4.5} ${cy} L${cx - 1} ${cy - r + 16} L${cx + 1} ${cy - r + 16} L${cx + 4.5} ${cy} L${cx + 2.5} ${cy + 7} L${cx - 2.5} ${cy + 7} Z"/></g>
      <circle class="g-hub" cx="${cx}" cy="${cy}" r="9"/><circle class="g-pin" cx="${cx}" cy="${cy}" r="3"/>
    </svg><figcaption>${compact ? "" : `<span class="sand small">${esc(title)}</span>`}<b data-gamt ${compact ? "hidden" : ""}>${rand(amt)}</b><span class="small" data-gcap>${caption}</span></figcaption></figure>`;
}
const gaugeCap = (v, lo, hi) => v < lo ? "Below the trade value" : v > hi ? "Above the trade value" : "Close to the trade value";
function spinNeedles() { const n = $$("[data-needle]:not(.still)"); if (!n.length) return; requestAnimationFrame(() => requestAnimationFrame(() => n.forEach(x => { x.style.transform = `rotate(${x.dataset.a}deg)`; if (x.dataset.k) SWEPT.add(x.dataset.k); x.classList.add("live"); }))); }
const photoFor = f => ({ Toyota: f.model === "Hilux" ? "hilux" : null, BMW: "x3", "Mercedes-Benz": "merc", Ford: "ranger", Volkswagen: "polo", Suzuki: "swift" }[f.make] || null);
const reconTotal = () => (S.draft?.recon || []).reduce((s, r) => s + (+digits(r[2]) || 0), 0);
function stepValid(step) {
  const d = S.draft, f = d.f;
  if (step === 1) { if (!f.plate.trim()) return "Enter the registration."; if (!vinOk(f.vin.toUpperCase())) return "The VIN must be 17 characters, without I, O or Q."; if (!f.make || !f.model) return "Choose the make and model."; if (!f.year) return "Choose the year registered."; if (!(+digits(f.km) > 0)) return "Enter the current mileage."; }
  if (step === 1 && !f.body) return "Choose the body type.";
  if (step === 2 && !d.unseen && !d.service.history) return "Choose the service history.";
  if (step === 3) { if (!d.unseen && !d.cond.overall) return "Choose the overall condition."; if (d.shots.filter(Boolean).length < 2) return "Add at least 2 photos."; }
  if (step === 4 && d.recon.some(r => r[1] && !digits(r[2]))) return "Add a cost to each recon line, or remove it.";
  return "";
}
function submitDraft() {
  const d = S.draft, f = d.f, id = `TA-${24870 + S.mine.length}`;
  S.mine.unshift({ id, p: photoFor(f), year: +f.year, make: f.make, model: f.model, deriv: f.deriv || "", body: f.body || "", plate: f.plate.toUpperCase(), vin: f.vin.toUpperCase(), engine: f.engine, colour: f.colour || "—",
    fuel: f.fuel || "—", gearbox: f.gearbox || "—", km: +digits(f.km), province: f.province || "—", cond: d.cond.overall, service: d.service.history, submitted: TODAY.getTime(), status: "valuing",
    tu: { list: 0, trade: 0, retail: 0 }, range: null, recon: d.recon.filter(r => r[1] || digits(r[2])).map(r => [r[0], r[1], +digits(r[2])]), covers: [], buyin: null, outcome: null, isNew: true });
  S.points.activity.unshift({ what: `Vehicle submitted · ${f.make} ${f.model}`, pts: 50, at: TODAY.getTime() });
  S.draft = null; save(); go(`submitted/${id}`);
}
function vSubmitted(id) {
  const c = mine(id) || S.mine[0];
  return `${head()}<section class="landed">${c?.p ? `<div class="photo" style="${ph(c.p)}"></div>` : `<div class="photo"></div>`}<div class="scrim"></div>
    <div class="in"><span class="plate" style="justify-self:start">${esc(c?.plate || "")}</span><h1 class="h1">Submitted for cover</h1>
      <p class="lead">Your ${esc(c ? c.model : "car")} is valued at its TransUnion trade value and the network can now place covers. We'll notify you as covers land.</p>
      <div style="display:flex;gap:10px;flex-wrap:wrap"><a class="btn primary" href="#scan">Back to Get cover</a><a class="btn ghost" href="#scan" data-act="submitanother">Submit another</a></div></div></section>`;
}

/* ================= give cover feed ================= */
function gList(tab) {
  const rows = tab === "given" ? givenCars() : declinedCars();
  if (!rows.length) return `<div class="glist"><p class="empty">${tab === "given" ? "No covers standing. Covers you give show here until the dealer declines them or the deal closes." : "No declined cars. Cars you decline leave Waiting and show here, so you can undo."}</p></div>`;
  return `<ul class="glist">${rows.map(c => `<li><a href="#cover/${c.id}"><span class="th" style="${ph(c.p)}"></span><span class="gl-t"><b>${esc(c.name)}</b><span class="sand small">${esc(c.plate)} · ${esc(c.town)}</span>
    ${tab === "given" ? `<span class="small"><span class="green">Your cover ${rand(c.my.amt)}</span> · <span class="sand">placed ${ago(c.my.at)}${qLive(c) ? "" : " · no longer in the live feed"}</span></span>` : `<span class="sand small">You declined this car</span>`}</span></a>
    ${tab === "given" && !qLive(c) ? `<span class="sand small">Read-only</span>` : tab === "given" ? `<button type="button" class="btn ghost sm" data-act="withdraw" data-v="${c.id}">Withdraw</button>` : `<button type="button" class="btn ghost sm" data-act="undecline" data-v="${c.id}">Undo</button>`}</li>`).join("")}</ul>`;
}
function vGive() {
  const q = waiting(), tab = ui.gtab || "waiting";
  const cards = q.map((c, i) => `<article class="card" data-i="${i}" aria-label="${esc(c.name)}"><div class="photo" style="${ph(c.p)}"></div><div class="scrim top"></div><div class="scrim"></div><span class="stock">Stock photo</span>
    <div class="info">${backTag(c)}<h2>${esc(c.name)}</h2><p class="meta"><span class="plate" style="margin-right:8px;color:var(--white)">${esc(c.plate)}</span>${esc(c.body)} · ${kms(c.km)} · ${esc(c.town)}</p>
      <div class="figs"><div class="fig"><small>Trade value</small><b class="num">${rand(c.trade)}</b></div><div class="fig"><small>Retail value</small><b class="num">${rand(c.retail)}</b></div><div class="fig"><small>Covers</small><b class="num">${c.covers}</b></div></div>
      <p class="closing ${c.closes - TODAY < D ? "amber" : "sand"}">Leaves the live feed in ${left(c.closes)}</p></div>
    <div class="rail"><div class="cell"><button class="glyph place" data-act="place" data-v="${c.id}" aria-label="${c.my?.off ? "Give another price on" : "Place cover on"} ${esc(c.name)}">${icon("plus", "", "")}</button><span class="lb">${c.my?.off ? "Give another price" : "Place cover"}</span></div>
      <div class="cell"><button class="glyph" aria-pressed="${c.saved}" data-act="savecar" data-v="${c.id}" aria-label="Save">${icon("save")}</button><span class="lb">${c.saved ? "Saved" : "Save"}</span></div>
      <div class="cell"><a class="glyph" href="#cover/${c.id}" aria-label="Details">${icon("info")}</a><span class="lb">Details</span></div>
      <div class="cell"><button class="glyph" data-act="skip" data-v="${i}" aria-label="Next car">${icon("skip")}</button><span class="lb">Skip</span></div></div></article>`).join("");
  return `<div class="feed-wrap"><aside class="strip" aria-label="Cars waiting for cover"><h2>${q.length} waiting</h2>${q.map((c, i) => `<button data-act="jumpcar" data-v="${i}"><i style="${ph(c.p)}"></i><div><b>${esc(c.name)}</b><span class="num ${c.closes - TODAY < D ? "amber" : ""}">${rand(c.trade)} · leaves the feed in ${left(c.closes)}</span></div></button>`).join("")}
      ${S.queue.some(c => c.my) ? `<a class="link" href="#history/given" style="margin:10px 8px">Covers you've placed</a>` : ""}</aside>
    <div class="stage${tab === "waiting" ? "" : " glist-on"}"><div class="fhead"><h1>Give cover</h1><span class="sand num" data-count>${tab === "waiting" && q.length ? `1 of ${q.length}` : ""}</span>
        <div class="chips gtabs" role="tablist" aria-label="Give cover lists">${GTABS.map(([k, l, f]) => `<button type="button" role="tab" class="chip" aria-selected="${tab === k}" aria-pressed="${tab === k}" data-act="gtab" data-v="${k}">${l} · ${f().length}</button>`).join("")}</div></div>
      ${tab !== "waiting" ? gList(tab) : `<div class="dots" aria-hidden="true">${q.map(() => "<i></i>").join("")}</div>
      ${q.length ? `<div class="feed" data-feed tabindex="0" aria-label="Car feed. Use the arrow keys to move between cars.">${cards}</div>`
      : `<div class="feed-empty"><div><h2 class="h1" style="font-size:40px">You're through the queue</h2><p class="sub">New cars appear here as dealers submit them.</p><button type="button" class="btn ghost" style="margin-top:18px" data-act="gtab" data-v="given">See covers you've given</button></div></div>`}`}</div></div>${giveDesk()}`;
}
/* Desktop Give cover: a sortable trading table; a row opens in place (phone keeps the feed). */
const GCOLS = [["car", "Car"], ["province", "Province"], ["km", "Mileage", 1], ["trade", "Trade value", 1], ["retail", "Retail value", 1], ["covers", "Covers", 1], ["closes", "Leaves feed in", 1]];
const GF = [["all", "All cars"], ["new", "New since your last visit"]];
const bandOf = c => { const per = c.km / Math.max(.5, 2026 - c.year + .5), t = [10000, 15000, 20000, 25000]; let i = 0; while (i < 4 && per >= t[i]) i++; return ["Very low", "Low", "Average", "High", "Very high"][i]; };
const gOpt = (c, o) => (!o.prov || c.province === o.prov) && (!o.body || c.body === o.body) && (!o.band || bandOf(c) === o.band);
const gMatch = (c, k) => k === "new" ? c.closes - 14 * D > (S.since || TODAY.getTime() - 10 * H) : true;
function giveRows() {
  const f = ui.gf || "all", q = (ui.gq || "").trim().toLowerCase(), s = ui.gs || { k: "closes", d: 1 };
  const val = c => ({ car: c.name, province: c.province, km: c.km, trade: c.trade, retail: c.retail, covers: c.covers, closes: c.closes })[s.k];
  return gtabOf()[2]().filter(c => gMatch(c, f) && gOpt(c, ui.go || {}) && (!q || `${c.name} ${c.province} ${c.town} ${c.plate}`.toLowerCase().includes(q)))
    .sort((a, b) => (val(a) > val(b) ? 1 : val(a) < val(b) ? -1 : 0) * s.d);
}
function giveBody() {
  const rows = giveRows(); if (!ui.gsel || !rows.some(c => c.id === ui.gsel)) ui.gsel = rows[0]?.id || null;
  if (!rows.length) return `<tr><td colspan="8" class="empty">${gtabOf()[2]().length ? "No cars match. Clear the search or choose another filter." : ui.gtab === "given" ? "No covers standing. Covers you give show here until the dealer declines them or the deal closes." : ui.gtab === "declined" ? "No declined cars. Cars you decline leave Waiting and show here, so you can undo." : "You're through the queue. New cars appear here as dealers submit them."}</td></tr>`;
  return rows.map(c => { const open = ui.gopen === c.id, lo = Math.round(c.trade * .96 / 1000) * 1000, hi = Math.round(c.trade * 1.04 / 1000) * 1000;
    return `<tr class="${open ? "open" : ""} ${ui.gsel === c.id ? "sel" : ""}" data-act="gopen" data-v="${c.id}">
      <td><span class="th" style="${ph(c.p)}"></span></td>
      <td><button class="rowbtn" aria-expanded="${open}" data-act="gopen" data-v="${c.id}"><b>${esc(c.name)}</b></button><div class="sand small">${esc(c.plate)} · ${esc(c.body)} · ${esc(c.cond)}${c.saved ? " · saved" : ""}</div>${c.my?.off ? `<div class="dtags">${backTag(c)}</div>` : c.my ? `<div class="dtags"><span class="tag green">Your cover ${rand(c.my.amt)}</span></div>` : c.declined ? `<div class="dtags"><span class="tag dim">Declined by you</span></div>` : ""}</td>
      <td>${esc(c.province)}</td><td class="r num">${kms(c.km)}</td><td class="r fig-n">${rand(c.trade)}</td><td class="r fig-n">${rand(c.retail)}</td>
      <td class="r fig-n">${c.covers}${c.my && !c.my.off ? `<div class="green small" style="font-family:var(--body)">incl. yours</div>` : ""}</td><td class="r ${qLive(c) && c.closes - TODAY < D ? "amber" : ""}">${qLive(c) ? left(c.closes) : `<span class="sand">Out of the feed</span>`}</td></tr>
    ${open ? `<tr class="xrow"><td colspan="8"><div class="ex">${exGallery(c)}
      <ul class="rows"><li><span class="sand">Condition</span><b>${esc(c.cond)}</b></li><li><span class="sand">Service history</span><b>${esc(c.service)}</b></li><li><span class="sand">Gearbox · fuel</span><b>${esc(c.gearbox)} · ${esc(c.fuel)}</b></li>
        <li><span class="sand">Recon estimate</span><b class="num">${rand(c.recon.reduce((s, r) => s + r[2], 0))}</b></li><li><span class="sand">Where</span><b>${esc(c.town)}, ${esc(c.province)}</b></li><li><a class="link" href="#cover/${c.id}">Details, reports and photos</a><span class="sand small">Stock photo</span></li></ul>
      ${!qLive(c) ? `<div class="stack"><div class="callout dim"><div><b>No longer in the live feed</b><p class="sand small">${c.my ? `Your cover of ${rand(c.my.amt)} stays open until the dealer records the outcome.` : "Covers can no longer be given."} Nothing can be given or changed now.</p></div></div></div>` : c.declined ? `<div class="stack"><p class="sand">You declined this car.</p><button class="btn ghost" data-act="undecline" data-v="${c.id}">Undo</button></div>` : c.my && !c.my.off ? `<div class="stack"><div class="callout ok"><div><b>You covered ${rand(c.my.amt)}</b><p class="sand small">Placed ${ago(c.my.at)}. It stays open until the dealer records the outcome.</p></div></div><button class="btn ghost" data-act="withdraw" data-v="${c.id}">Withdraw my cover</button></div>`
      : `<form class="stack" data-form="cover" data-id="${c.id}" novalidate>${gauge({ min: Math.round(c.trade * .85 / 1000) * 1000, max: Math.round(c.retail * 1.05 / 1000) * 1000, lo, hi, amt: c.trade, title: "Your cover", caption: "Type your cover", id: `give:${c.id}`, compact: true })}${coverInput(c, 0)}<p class="hint" data-amthint>Blind: the submitting dealer sees your number; other dealers never do.</p>
        ${c.my?.off ? `<p class="sand small">The dealer declined your cover of ${rand(c.my.amt)}. You can give another price while the car is in the live feed.</p>` : ""}<button class="btn primary" type="submit" data-coverbtn>${c.my?.off ? "Give another price" : "Give cover"}</button><button type="button" class="btn ghost" data-act="decline" data-v="${c.id}">Decline this car</button></form>`}</div></td></tr>` : ""}`; }).join("");
}
function exGallery(c) {
  const g = galOf(c.p); if (!g.length) return `<span class="ph"></span>`;
  const i = (ui.exg || 0) % g.length;
  return `<div class="exg"><span class="ph" style="background-image:url('${g[i][0]}')" role="img" aria-label="${esc(c.name)}, ${g[i][1]}"></span>
    ${g.length > 1 ? `<button type="button" class="round on-photo exg-p" data-act="exgal" data-v="-1" aria-label="Previous photo">${icon("back")}</button><button type="button" class="round on-photo exg-n" data-act="exgal" data-v="1" aria-label="Next photo">${icon("chev")}</button>` : ""}
    <span class="exg-c">${i + 1} of ${g.length} · ${g[i][1]}</span>
    <div class="exg-th">${g.map(([src, l], k) => `<button type="button" class="${k === i ? "on" : ""}" style="background-image:url('${src}')" data-act="exgo" data-v="${k}" aria-label="Photo ${k + 1}: ${l}" aria-current="${k === i}"></button>`).join("")}</div></div>`;
}
function giveDesk() {
  const all = gtabOf()[2](), tab = gtabOf()[0], s = ui.gs || { k: "closes", d: 1 }, f = ui.gf || "all";
  return `<section class="wrap page desk-only give-desk"><div class="gd-head"><div><h1 class="h1">Give cover</h1><p class="sub">Cars from other dealers. Your number is blind.</p></div></div>
    <div class="tabsbar gd-tabs" role="tablist" aria-label="Give cover lists">${GTABS.map(([k, l, fn]) => `<button type="button" role="tab" aria-selected="${tab === k}" data-act="gtab" data-v="${k}">${l} · ${fn().length}</button>`).join("")}</div>
    <div class="gtools"><div class="chips" role="group" aria-label="Filter">${GF.map(([k, l]) => `<button class="chip" aria-pressed="${f === k}" data-act="gfilter" data-v="${k}">${l} · ${all.filter(c => gMatch(c, k)).length}</button>`).join("")}</div>
      <div class="input"><input aria-label="Search make, model, derivative or reference" placeholder="Search make, model, derivative or reference" value="${esc(ui.gq || "")}" data-act-in="gq"></div></div>
    <div class="gfilters">${[["prov", "All provinces", PROVINCES], ["body", "Any body type", BODY_TYPES], ["band", "Any mileage for its age", ["Very low", "Low", "Average", "High", "Very high"]]].map(([k, l, os]) => `<div class="input sm"><select aria-label="${l}" data-act-in="gopt" data-k="${k}"><option value="">${l}</option>${os.map(o => `<option${(ui.go || {})[k] === o ? " selected" : ""}>${esc(o)}</option>`).join("")}</select></div>`).join("")}
      ${Object.values(ui.go || {}).some(Boolean) ? `<button class="link" data-act="gclear">Clear all · ${Object.values(ui.go).filter(Boolean).length}</button>` : ""}
      <button class="btn ghost sm" data-act="gsave">Save this search</button>
      ${(S.searches || []).length ? `<span class="sand small">Saved searches</span>${S.searches.map((x, i) => `<button class="chip" data-act="guse" data-v="${i}">${esc(x.name)}${x.ch.length ? "" : " · alerts off"}</button>`).join("")}` : ""}</div>
    <div class="tscroll"><table><thead><tr><th><span class="sr">Photo</span></th>${GCOLS.map(([k, l, r]) => `<th class="${r ? "r" : ""}" aria-sort="${s.k === k ? (s.d > 0 ? "ascending" : "descending") : "none"}"><button data-act="gsort" data-v="${k}">${l}${s.k === k ? icon(s.d > 0 ? "up" : "down", "s") : ""}</button></th>`).join("")}</tr></thead>
    <tbody data-gbody>${giveBody()}</tbody></table></div></section>`;
}
addEventListener("keydown", e => {
  if (!location.hash.startsWith("#home") || !isDesk() || e.target.closest("input,textarea,select") || $("[data-sheet].on") || !["j", "k"].includes(e.key)) return;
  const rows = $$("[data-todo] tbody tr").filter(r => r.querySelector("a,button")); if (!rows.length) return;
  const i = rows.findIndex(r => r.contains(document.activeElement)), n = e.key === "j" ? Math.min(rows.length - 1, i + 1) : Math.max(0, i < 0 ? 0 : i - 1);
  e.preventDefault(); rows.forEach(r => r.classList.remove("sel")); rows[n].classList.add("sel"); const t = rows[n].querySelector(".btn"); if (t) t.focus();
});
addEventListener("keydown", e => {
  if (!location.hash.startsWith("#give") || !matchMedia("(min-width:960px)").matches || e.target.closest("input,textarea,select") || $("[data-sheet].on")) return;
  const rows = giveRows(); if (!rows.length) return; const i = Math.max(0, rows.findIndex(c => c.id === ui.gsel));
  if (["j", "ArrowDown"].includes(e.key)) { e.preventDefault(); ui.gsel = rows[Math.min(rows.length - 1, i + 1)].id; render(true); }
  else if (["k", "ArrowUp"].includes(e.key)) { e.preventDefault(); ui.gsel = rows[Math.max(0, i - 1)].id; render(true); }
  else if (e.key === "Enter" && !e.target.closest("button,a")) { e.preventDefault(); ui.gopen = ui.gopen === ui.gsel ? null : ui.gsel; render(true); }
});
function afterGive() {
  const feed = $("[data-feed]"); if (!feed) return;
  const q = waiting();
  const io = new IntersectionObserver(es => es.forEach(e => { if (e.isIntersecting) { ui.cur = +e.target.dataset.i;
    $("[data-count]").textContent = `${ui.cur + 1} of ${q.length} waiting`; $$(".dots i").forEach((d, k) => d.classList.toggle("on", k === ui.cur));
    $$(".strip button").forEach((b, k) => b.setAttribute("aria-current", k === ui.cur)); } }), { root: feed, threshold: .6 });
  $$(".card", feed).forEach(c => io.observe(c));
  feed.addEventListener("keydown", e => { if (["ArrowDown", "j"].includes(e.key)) { e.preventDefault(); goCard(ui.cur + 1); } if (["ArrowUp", "k"].includes(e.key)) { e.preventDefault(); goCard(ui.cur - 1); } });
  feed.focus({ preventScroll: true });
  if (ui.cur) goCard(ui.cur, true);
}
function goCard(i, instant) { const cards = $$(".card"); if (!cards.length) return; i = Math.max(0, Math.min(cards.length - 1, i)); cards[i].scrollIntoView({ behavior: instant || matchMedia("(prefers-reduced-motion:reduce)").matches ? "auto" : "smooth" }); }
function placeSheet(id) {
  const c = S.queue.find(x => x.id === id); const lo = Math.round(c.trade * .96 / 1000) * 1000, hi = Math.round(c.trade * 1.04 / 1000) * 1000;
  sheet(`<h2 id="sheet-title">Place cover</h2><p class="sand">${esc(c.name)} · <span class="plate sm">${esc(c.plate)}</span></p>
    <div class="figs"><div class="fig"><small>Trade value</small><b class="num">${rand(c.trade)}</b></div><div class="fig"><small>Retail value</small><b class="num">${rand(c.retail)}</b></div></div>
    <form data-form="cover" data-id="${id}" novalidate>${coverInput(c, lo)}<p class="hint" data-amthint>Blind: the dealer sees your number and your name; other dealers never do. It stays open until the dealer records the outcome.</p>
      <button class="btn primary block" type="submit">Confirm cover</button><button class="btn ghost block" type="button" data-act="close">Cancel</button></form>`);
}
function coverInput(c, val) {
  const lo = Math.round(c.trade * .96 / 1000) * 1000, hi = Math.round(c.trade * 1.04 / 1000) * 1000, max = c.retail * 1.05, pc = v => Math.max(0, Math.min(100, v / max * 100));
  return `<div><div style="display:flex;justify-content:space-between" class="small sand"><span>Trade value ${rand(c.trade)}</span><span>Retail value ${rand(c.retail)}</span></div>
    <div class="band" aria-hidden="true"><i></i><b style="left:${pc(lo)}%;width:${pc(hi) - pc(lo)}%"></b><em style="left:${pc(c.retail)}%"></em></div></div>
    <div class="field"><label for="amt">Your cover</label><div class="input"><span class="pre">R</span><input id="amt" inputmode="numeric" autocomplete="off" value="${val ? sp(val) : ""}" data-thousands style="font-family:var(--display);font-size:24px"></div></div>
    <div class="stepper">${[-5000, -1000, 1000, 5000].map(v => `<button type="button" class="btn ghost sm" data-act="bump" data-v="${v}">${v > 0 ? "+" : "−"}${Math.abs(v) / 1000}k</button>`).join("")}</div>`;
}
function placeCover(id, amt) {
  const c = S.queue.find(x => x.id === id); if (!qLive(c)) return toast("This car is no longer in the live feed"); if (!c.my) c.covers += 1; c.my = { amt, at: TODAY.getTime() };
  S.points.activity.unshift({ what: `Cover given · ${short(c)}`, pts: 25, at: TODAY.getTime() }); save();
}

/* ================= give cover: car detail ================= */
function gallery(p) {
  return `<div class="hero"><div class="photo" style="${ph(p)}"></div><div class="scrim"></div><span class="cnt">Stock photo · the dealer's own 6 photos show here</span></div>`;
}
function meter(km, year) { const perYr = km / Math.max(.5, (2026 - year) + .9), lv = perYr < 10000 ? 0 : perYr < 15000 ? 1 : perYr < 22000 ? 2 : perYr < 30000 ? 3 : 4, names = ["Very low", "Low", "Average", "High", "Very high"];
  return `<div class="panel"><header><h2>Mileage</h2><span class="tag ${lv < 2 ? "green" : lv > 2 ? "amber" : "line"}">${names[lv]}</span></header><div><b class="big num">${sp(km)}</b> <span class="sand">km · ${sp(perYr)} km a year on a ${year} model</span></div>
    <div class="meter">${names.map((_, i) => `<i class="${i <= lv ? "on" : ""}"></i>`).join("")}</div><div class="meter-l">${names.map((n, i) => i === lv ? `<b>${n}</b>` : `<span>${n}</span>`).join("")}</div></div>`; }
/* live listings for a car in the cover queue (sample data) */
/* Live listings, as the real app does it: TradeAPP reads and stores AutoTrader and WeBuyCars adverts and shows them in a
   pop-up; Cars.co.za is not read, so its button opens that site's search. Sample adverts for the prototype. */
const SITES = {
  at: { name: "AutoTrader", logo: "assets/brands/autotrader.png", n: 14, f: 1.01, base: "retail", url: "https://www.autotrader.co.za/cars-for-sale", note: "Dealer stock from dealers rated 3 stars or more. Asking prices, not sold prices." },
  wbc: { name: "WeBuyCars", logo: "assets/brands/webuycars.png", n: 6, f: 1.03, base: "trade", url: "https://www.webuycars.co.za/buy-a-car", note: "WeBuyCars' own stock, not reconditioned; condition varies by car. Asking prices." },
  cc: { name: "Cars.co.za", logo: "assets/brands/carscoza_appicon.png", url: "https://www.cars.co.za/usedcars/" },
};
const LDEALERS = ["Sandton Auto Hub", "Cape Motor City", "Umhlanga Pre-Owned", "Midrand Car Centre", "Bloem Motors", "Bay Auto Gqeberha", "Pretoria East Cars"];
const carInfo = (kind, id) => { if (kind === "q") { const c = S.queue.find(x => x.id === id); return c && { id, name: c.name.slice(5), year: c.year, km: c.km, retail: c.retail, trade: c.trade, p: c.p }; }
  const c = mine(id); return c && { id, name: [c.make, c.model, c.deriv].filter(Boolean).join(" "), year: c.year, km: c.km, retail: c.tu.retail, trade: c.tu.trade, p: c.p }; };
function siteAds(c, k) { const s = SITES[k], base = s.base === "retail" ? c.retail : c.trade;
  return Array.from({ length: Math.min(s.n, 5) }, (_, i) => ({ year: c.year + [0, -1, 1, 0, -1][i], km: Math.max(5000, c.km + [-12000, 18000, -30000, 6000, 41000][i]),
    where: k === "wbc" ? `WeBuyCars ${["Silverton", "Montague Gardens", "Pinetown", "Midrand", "Bloemfontein"][i]}` : LDEALERS[(i + c.id.length) % LDEALERS.length], price: Math.round(base * s.f * [1, .96, 1.07, 1.01, .93][i] / 1000) * 1000 })); }
function siteBtns(kind, id) {
  const c = carInfo(kind, id); if (!c) return "";
  return `<div class="sitebtns" role="group" aria-label="Live listings">${["at", "wbc"].map(k => { const a = siteAds(c, k).map(x => x.price);
    return `<button type="button" class="sitebtn" data-act="site" data-v="${k}" data-kind="${kind}" data-id="${id}"><img src="${SITES[k].logo}" alt=""><span><b>${SITES[k].name}</b><span class="sand small">${SITES[k].n} listings</span><span class="sand small">from ${rand(Math.min(...a))}</span></span></button>`; }).join("")}
    <a class="sitebtn" href="${SITES.cc.url}" target="_blank" rel="noopener"><img src="${SITES.cc.logo}" alt=""><span><b>Cars.co.za</b><span class="sand small">Opens their site</span></span>${icon("link", "s")}</a></div>`;
}
function siteSheet(kind, id, k) {
  const c = carInfo(kind, id), s = SITES[k]; if (!c || !s) return; const g = galOf(c.p);
  sheet(`<div class="site-h"><img src="${s.logo}" alt=""><div><h2 id="sheet-title">${s.name}</h2><p class="sand small">${s.n} listings like this ${c.year} ${esc(c.name)}. ${s.note}</p></div></div>
    <ul class="lcards">${siteAds(c, k).map((a, i) => `<li class="lcard"><span class="lph" style="background-image:url('${g.length ? g[i % g.length][0] : ""}')"></span><span class="lt"><b>${a.year} ${esc(c.name)}</b><span class="sand small">${esc(a.where)} · ${kms(a.km)}</span><a class="link" href="${s.url}" target="_blank" rel="noopener">View on ${s.name}</a></span><b class="num">${rand(a.price)}</b></li>`).join("")}</ul>
    <p class="hint">${s.n > 5 ? `Showing 5 of ${s.n}. ` : ""}Sample listings for the prototype; the photos are stock.</p><button type="button" class="btn ghost block" data-act="close">Close</button>`);
}
/* VIN-linked reports on a car you might cover: only the ones the seller ordered (give/DetailSections.tsx) */
function vinSheet(id) {
  const c = S.queue.find(x => x.id === id); if (!c) return; const rs = S.reports.filter(x => x.vin === c.vin);
  sheet(`<h2 id="sheet-title">VIN-linked reports</h2><p class="sand">${esc(c.name)} · <span class="num">${esc(c.vin)}</span></p>
    ${rs.length ? `<ul class="rows">${rs.map(r => `<li><span><b>${esc(r.type)}</b><span class="sand small" style="display:block">${r.status === "Ready" ? "Ordered by the seller" : "Ordered by the seller · pending"}</span></span>${r.status === "Ready" ? `<button type="button" class="btn ghost sm" data-act="viewreport" data-v="${r.id}">View</button>` : `<span class="tag dim">Processing</span>`}</li>`).join("")}</ul>`
      : `<p class="sand">The seller hasn't ordered any VIN reports.</p>`}
    <button type="button" class="btn ghost block" data-act="close">Close</button>`);
}
function coverBar(c) {
  if (!qLive(c)) return "";
  const right = c.declined ? `<button type="button" class="btn ghost sm" data-act="undecline" data-v="${c.id}">Undo decline</button>`
    : c.my && !c.my.off ? `<button type="button" class="btn ghost sm" data-act="withdraw" data-v="${c.id}">Withdraw</button>`
    : `<button type="button" class="btn primary" data-act="place" data-v="${c.id}">${c.my?.off ? "Give another price" : "Place cover"}</button>`;
  const sub = c.declined ? `<span class="small sand">You declined this car</span>` : c.my?.off ? `<span class="small amber">Declined ${rand(c.my.amt)}</span>` : c.my ? `<span class="small green">You covered ${rand(c.my.amt)}</span>`
    : `<span class="small ${c.closes - TODAY < D ? "amber" : "sand"}">Leaves the live feed in ${left(c.closes)}</span>`;
  return `<div class="cbar-pad" aria-hidden="true"></div><div class="cbar" data-cbar><div class="l"><span class="nm">${esc(c.name)}</span>${sub}</div>${right}</div>`;
}
function afterCover() {
  const bar = $("[data-cbar]"), title = $(".detail h1"); if (!bar || !title) return;
  new IntersectionObserver(([e]) => bar.classList.toggle("on", !e.isIntersecting && e.boundingClientRect.top < 0)).observe(title);
}
function vCover(id) {
  const q = S.queue, i = q.findIndex(x => x.id === id), c = q[i]; if (!c) return notFound();
  const lo = Math.round(c.trade * .96 / 1000) * 1000, hi = Math.round(c.trade * 1.04 / 1000) * 1000;
  const desk = isDesk();
    const bar = `${head()}<div class="wrap" style="display:flex;justify-content:space-between;align-items:center;gap:10px;padding-top:10px;flex-wrap:wrap">${backTo("#give", "Back to all cars")}
      <div style="display:flex;gap:8px;align-items:center"><a class="btn ghost sm" href="#cover/${q[(i - 1 + q.length) % q.length].id}">Previous</a><a class="btn ghost sm" href="#cover/${q[(i + 1) % q.length].id}">Next</a><span class="sand small num">${i + 1} of ${q.length}</span></div></div>`;
  const P_top = `${gallery(c.p)}
      <div><h1 class="h1" style="font-size:40px">${esc(c.name)}</h1><p class="sand" style="margin-top:8px">${c.declined ? `<span class="tag dim">Declined</span>` : c.my ? `<span class="tag green">You covered ${rand(c.my.amt)}</span>` : `<span class="tag">Waiting for your cover</span>`} <span class="plate sm" style="margin:0 8px;color:var(--white)">${esc(c.plate)}</span>${kms(c.km)} · ${esc(c.cond)} · ${esc(c.service)} · ${esc(c.province)} · ${esc(c.id)} · <span class="${c.closes - TODAY < D ? "amber" : ""}">leaves the live feed in ${left(c.closes)}</span></p></div>`;
  const P_ident = `<div class="panel"><header><h2>Identity & licence</h2><span class="tag line">From licence disc</span></header><dl class="kv"><div><dt>Registration</dt><dd class="mono">${esc(c.plate)}</dd></div><div><dt>VIN</dt><dd class="mono">${esc(c.vin)}</dd></div><div><dt>Colour</dt><dd>${esc(c.colour)}</dd></div><div><dt>Gearbox · fuel</dt><dd>${esc(c.gearbox)} · ${esc(c.fuel)}</dd></div></dl></div>`;
  const P_meter = `${meter(c.km, c.year)}`;
  const P_cond = `<div class="panel"><h2>Condition & service</h2><ul class="rows"><li><span class="sand">Overall condition</span><b>${esc(c.cond)}</b></li><li><span class="sand">Service history</span><b>${esc(c.service)}</b></li><li><span class="sand">Last service</span><b>Mar 2026 · ${kms(Math.max(5000, c.km - 9000))}</b></li><li><span class="sand">Warranty · plans</span><b>Maintenance plan active</b></li></ul></div>`;
  const P_recalls = `<div class="panel"><h2>Recalls & known issues</h2><p class="sand small">General guidance · confirm recall status with the manufacturer by VIN</p><p class="sand">No recalls rundown on this car yet.</p></div>`;
  const P_recon = `<div class="panel"><header><h2>Reconditioning estimate</h2><b class="big num">${rand(c.recon.reduce((s, r) => s + r[2], 0))}</b></header>${c.recon.length ? `<ul class="rows">${c.recon.map(r => `<li><span>${esc(r[0])} <span class="sand">· ${esc(r[1])}</span></span><b class="num">${rand(r[2])}</b></li>`).join("")}</ul>` : `<p class="sand small">No reconditioning listed.</p>`}</div>`;
  const nRep = S.reports.filter(x => x.vin === c.vin).length;
  const P_vin = `<div class="panel lst-card"><header><h2>VIN-linked reports</h2><span class="sand small">${nRep ? `${nRep} ordered by the seller` : "None ordered"}</span></header><button type="button" class="btn ghost sm" data-act="vinsheet" data-v="${c.id}">See the reports</button></div>`;
  const OFF = `<div class="callout dim"><div><b>No longer in the live feed</b><p class="sand small">${c.my ? `Your cover of ${rand(c.my.amt)} stays open until the dealer records the outcome.` : "Covers can no longer be given."} Nothing can be given or changed now.</p></div></div>`;
  const P_cover = !qLive(c) ? `<div class="panel"><header><h2>Your cover</h2></header>${OFF}</div>` : `<form class="panel" data-form="cover" data-id="${c.id}" novalidate><header><h2>Your cover</h2></header>
        ${!qLive(c) ? `<div class="callout dim"><div><b>No longer in the live feed</b><p class="sand small">${c.my ? `Your cover of ${rand(c.my.amt)} stays open until the dealer records the outcome.` : "Covers can no longer be given."} Nothing can be given or changed now.</p></div></div>` : c.declined ? `<p class="sand">You declined this car.</p><button type="button" class="btn ghost" data-act="undecline" data-v="${c.id}">Undo</button>` : c.my && !c.my.off ? `<div class="callout ok"><div><b>Covered at ${rand(c.my.amt)}</b><p class="sand small">Placed ${ago(c.my.at)}. It stays open until the dealer records the outcome.</p></div></div><button type="button" class="btn ghost" data-act="withdraw" data-v="${c.id}">Withdraw my cover</button>`
        : `${isDesk() ? gauge({ min: Math.round(c.trade * .85 / 1000) * 1000, max: Math.round(c.retail * 1.05 / 1000) * 1000, lo, hi, amt: c.trade, title: "Your cover", caption: "Type your cover", id: `cover:${c.id}`, compact: true }) : ""}${coverInput(c, isDesk() ? 0 : lo)}<p class="hint" data-amthint>Blind: the submitting dealer sees your number; other dealers never do.</p><button class="btn primary block" type="submit" data-coverbtn>Give cover</button><button type="button" class="btn ghost block" data-act="decline" data-v="${c.id}">Decline this car</button>`}</form>`;
  const P_tu = `<div class="panel"><header><h2>TransUnion values</h2><span class="sand small">Updated ${day(TODAY - 9 * D)}</span></header><ul class="rows"><li><span class="sand">Trade value</span><b class="big num" style="font-size:24px">${rand(c.trade)}</b></li><li><span class="sand">Retail value</span><b class="big num" style="font-size:24px">${rand(c.retail)}</b></li></ul></div>`;
  const P_lst = `<div class="panel lst-card"><header><h2>Live listings</h2><span class="sand small">Asking prices</span></header>${siteBtns("q", c.id)}</div>`;
  const P_strip = `<div class="panel tu-strip"><div class="tu-head">${TU_LOGO}<span class="sand small">Vehicle values</span></div><div><span class="sand small">M&amp;M code</span><b class="mono">${esc(c.mm || "60070330")}</b></div><div><span class="sand small">New list price</span><b>${rand(Math.round(c.retail * 1.38 / 1000) * 1000)}</b></div><div><span class="sand small">Trade value</span><b>${rand(c.trade)}</b></div><div><span class="sand small">Retail value</span><b>${rand(c.retail)}</b></div><div class="tu-sites"><span class="sand small">Live listings</span>${siteBtns("q", c.id)}</div><div class="tu-foot"><span class="sand small">Updated ${day(TODAY - 9 * D)}</span><button type="button" class="btn ghost sm" data-act="vinsheet" data-v="${c.id}">${icon("file", "s")}VIN reports · ${nRep}</button></div></div>`;
  if (desk) return `${bar}<div class="detail cv-top"><div class="stack">${P_top}${P_strip}</div><aside class="side">${P_cover}${P_ident}${P_meter}</aside></div>
    <div class="wrap cv-more cv-three">${P_cond}${P_recon}${P_recalls}</div>`;
  return `${bar}
    <div class="detail"><div class="stack">${P_top}
      ${qLive(c) ? "" : OFF}
      ${P_ident}
      ${P_tu}
      ${P_meter}
      ${P_cond}
      ${P_recalls}
      ${P_recon}
      ${P_vin}</div>
    <aside class="side">${P_lst}</aside></div>${coverBar(c)}`;
}

/* ================= submissions + my car ================= */
const ST = { call: ["Ready to sell", "amber"], valuing: ["Awaiting valuation", "dim"], done: ["Deal done", ""], nodeal: ["No deal", "line"] };
function vSubs() {
  const f = ui.subF, q = (ui.subQ || "").trim().toLowerCase(), rows = S.mine.filter(c => (f === "all" || c.status === f) && (!q || `${nm(c)} ${c.plate} ${c.id} ${c.vin}`.toLowerCase().includes(q))), n = k => S.mine.filter(c => c.status === k).length;
  const note = c => { return c.status === "call" ? feedLine(c) : c.status === "done" ? `Sold ${day(c.outcome.at)} · ${rand(c.outcome.amt)}` : c.status === "valuing" ? `Submitted ${ago(c.submitted)}` : "Closed without a trade"; };
  return `${head()}<div class="wrap page fitlist"><div class="sub-head"><h1 class="h1">Submissions</h1><div class="sub-tools desk-only"><div class="input"><input aria-label="Search vehicle, reference or VIN" placeholder="Search vehicle, reference or VIN" value="${esc(ui.subQ || "")}" data-act-in="subq"></div><a class="btn primary sm" href="#scan">${icon("plus", "s")}New submission</a></div></div>
    <div class="chips scroll" role="group" aria-label="Filter" style="margin-top:16px">${[["all", `All · ${S.mine.length}`], ["call", `Ready to sell · ${n("call")}`], ["valuing", `Awaiting valuation · ${n("valuing")}`], ["done", `Deal done · ${n("done")}`], ["nodeal", `No deal · ${n("nodeal")}`]].map(([k, l]) => `<button class="chip" aria-pressed="${f === k}" data-act="subf" data-v="${k}">${l}</button>`).join("")}</div>
    <div class="desk-only tscroll subs-t">${dtab([["", "tc"], ["Car", ""], ["Submitted", ""], ["Covers", "r"], ["Top cover", "r"], ["Where it stands", ""], ["Status", ""], ["", "r"]], rows.map(c => { const t = topCover(c);
      return [thumb(c.p), carCell(nm(c), `${c.plate} · ${c.id}`, `#car/${c.id}`), day(c.submitted), `<span class="fig-n">${c.covers.length}</span>`, t ? fig(t.amt) : "—", note(c),
        `<span class="tag ${ST[c.status][1]}">${ST[c.status][0]}</span>`, `<a class="btn ghost sm" href="#car/${c.id}">Open</a>`]; }), "No cars here. Cars move here as their status changes.")}</div>
    <ul class="list phone-only">${rows.length ? rows.map(c => { const t = topCover(c); return `<li><a href="#car/${c.id}"><span class="th" style="${ph(c.p)}"></span>
      <div><b>${esc(nm(c))}</b><span>${esc(c.plate)} · ${esc(c.id)}</span></div><div class="dt"><span>${c.covers.length} cover${c.covers.length === 1 ? "" : "s"}</span></div>
      <div class="dt"><span class="num">${c.status === "call" ? (inFeed(c) ? `in the feed ${left(feedEnd(c))} more` : "out of the feed") : c.status === "done" ? `Sold ${day(c.outcome.at)}` : c.status === "valuing" ? `Submitted ${ago(c.submitted)}` : "Closed without a trade"}</span></div>
      <div class="r"><span class="tag ${ST[c.status][1]}">${ST[c.status][0]}</span>${c.status === "call" && isDesk() ? `<span class="small num">${coverRange(c)}</span>` : `<b class="num" style="font-family:var(--display)">${c.status === "done" ? rand(c.outcome.amt) : t ? rand(t.amt) : "—"}</b>`}</div></a></li>`; }).join("")
      : `<li class="empty">No cars here. Cars move here as their status changes.</li>`}</ul></div>`;
}
const galOf = p => PH[p] ? [[PH[p][0], "Front quarter"], ...(GAL[p] || []).map(([f, l]) => [`assets/photos/${f}.jpg`, l])] : [];
function carDesk(c, covers, t, s, val, tl, state, tabsHtml, gal) {
  const buyin = c.status === "done" && c.buyin ? `<p class="mc-buyin mc-locked"><span class="sand">Buy-in</span><b class="num">${c.buyin ? rand(c.buyin) : "Not recorded"}</b><span class="sand small">Locked: the deal is done</span></p>` : `<form class="mc-buyin" data-form="buyin" data-id="${c.id}" novalidate><label for="bi-${c.id}">Buy-in</label>
      <span class="tip" tabindex="0" aria-describedby="bi-tip-${c.id}">${icon("info", "s")}<span class="tip-b" role="tooltip" id="bi-tip-${c.id}">What you paid for this car. Private to your dealership: no other dealer sees it. It is used to show your profit or loss when you sell.</span></span>
      <div class="input"><span class="pre">R</span><input id="bi-${c.id}" inputmode="numeric" placeholder="0" value="${c.buyin ? sp(c.buyin) : ""}" data-thousands name="buyin"></div><button class="btn ghost sm" type="submit">Save</button></form>`;
  const act = c.status === "call"
    ? `<div class="mc-act"><b class="mc-q">${c.covers.length} cover${c.covers.length > 1 ? "s" : ""} · ${coverRange(c)}</b><span class="sand small">Choose any cover below and press Sell to. Covers stay open until you record the outcome. ${feedLine(c)}.</span><div class="mc-btns"><button class="btn ghost sm" data-act="dealdone" data-v="${c.id}">Record a sale</button><button class="btn ghost sm" data-act="nodeal" data-v="${c.id}">No deal</button></div>${buyin}</div>`
    : `<div class="mc-act">${state}${buyin}</div>`;
  const thumb2 = c.p ? `<button type="button" class="mc-thumb" style="background-image:url('${gal[0][0]}')" data-act="photos" data-v="${c.id}" aria-label="See ${gal.length} photos"><span>${gal.length} photo${gal.length === 1 ? "" : "s"}</span></button>` : "";
  return `${head()}<div class="wrap page mc">${backTo("#submissions", "Submissions")}
    <section class="panel mc-head">${thumb2}
      <div class="mc-t"><h1 class="h1">${esc(nm(c))}</h1>
        <p class="sand"><span class="tag ${ST[c.status][1]}">${ST[c.status][0]}</span> <span class="plate sm">${esc(c.plate)}</span> ${esc(c.cond)} · ${esc(c.id)}</p>
        <div class="timeline">${tl.map(([k, v], i) => `<div class="${i < (c.outcome ? 4 : c.status === "valuing" ? 1 : 3) ? "on" : ""}"><b>${k}</b>${esc(v)}</div>`).join("")}</div></div>
      ${act}</section>
    <section class="panel mc-specs"><dl>${[["Year", c.year], ["Mileage", kms(c.km)], ["Transmission", c.gearbox], ["Fuel", c.fuel], ["Colour", c.colour], ["Service history", c.service], ["Province", c.province]].map(([k, v]) => `<div><dt>${k}</dt><dd>${esc(String(v))}</dd></div>`).join("")}<div><dt>VIN</dt><dd class="mono">${esc(c.vin)}</dd></div>${c.body ? `<div><dt>Body type</dt><dd>${esc(c.body)}</dd></div>` : ""}</dl>
      ${c.tu.trade ? `<div class="mc-tu">${TU_LOGO}<div><dt>Trade value</dt><dd>${rand(c.tu.trade)}</dd></div><div><dt>Retail value</dt><dd>${rand(c.tu.retail)}</dd></div></div>` : ""}
      <button class="btn ghost sm" data-act="pdf">${icon("download", "s")}Valuation PDF</button></section>
    <div class="mc-grid">
      <div class="mc-cov">${covers.length ? coverTable(c, covers, val, true) : `<div class="mc-empty"><h2>Covers</h2><p class="sand">No covers yet. Dealers in the network will see this vehicle and place blind covers.</p></div>`}</div>
      <aside class="mc-side">
      ${covers.length && c.tu.trade ? `<section class="panel mc-gauge"><h2>Where the covers sit</h2>${carGauge(c, covers, val)}</section>` : `<section class="panel mc-gauge"><h2>Where the covers sit</h2><p class="sand small">Covers show here against the trade value as they land.</p></section>`}
      <section class="panel side-tabs mc-tabs">${tabsHtml}</section></aside>
    </div></div>`;
}
function photosSheet(id) {
  const c = mine(id); const g = galOf(c?.p); if (!g.length) return;
  sheet(`<h2 id="sheet-title">Photos</h2><p class="sand">${esc(nm(c))} · stock photos for the prototype</p>
    <div class="pgrid">${g.map(([src, l]) => `<figure><span style="background-image:url('${src}')" role="img" aria-label="${esc(l)}"></span><figcaption class="sand small">${esc(l)}</figcaption></figure>`).join("")}</div>
    <button type="button" class="btn ghost block" data-act="close">Close</button>`);
}
function vCar(id) {
  const c = mine(id); if (!c) return notFound();
  const covers = [...c.covers].sort((a, b) => b.amt - a.amt), t = covers[0], s = feedEnd(c), val = c.tu.trade || 0;
  const tl = [["Submitted", day(c.submitted)], ["Valued", c.tu.trade ? day(c.submitted) : "In progress"], ["Covers", `${c.covers.length} received`], ["Outcome", c.outcome ? (c.outcome.kind === "sold" ? "Deal done" : "No deal") : c.status === "call" ? "Ready to sell" : "—"]];
  const state = c.status === "valuing" ? `<div class="callout dim"><div style="flex:1"><b>Awaiting valuation</b><p class="sand small">Waiting for the TransUnion trade value. Covers show here as dealers place them, and we notify you.</p></div></div><button class="btn ghost sm" data-act="simcovers" data-v="${c.id}">Prototype: simulate covers arriving</button>`
    : c.status === "done" ? `<div class="callout ok"><div><b>Sold to ${esc(c.outcome.to)} for ${rand(c.outcome.amt)}</b><p class="sand small">${day(c.outcome.at)}${c.buyin ? ` · ${c.outcome.amt - c.buyin >= 0 ? "+" : "−"}${rand(Math.abs(c.outcome.amt - c.buyin))} on your buy-in` : ""}</p></div></div>`
    : c.status === "nodeal" ? `<div class="callout dim"><div><b>No deal</b><p class="sand small">${esc(c.outcome.reason)} · ${day(c.outcome.at)}</p></div></div>`
    : `<div class="callout"><div><b>Ready to sell</b><p class="sand small">Covers stay open until you record the outcome. Sell to any dealer below, or record no deal. ${feedLine(c)}.</p></div></div>`;
  const desk = isDesk(), tab = desk && ui.carTab === "photos" ? "market" : ui.carTab, gal = galOf(c.p), gi = Math.min(ui.gal, Math.max(0, gal.length - 1));
  const tabBody = tab === "market" ? `<ul class="rows">${[["TransUnion trade", rand(c.tu.trade)], ["TransUnion retail", rand(c.tu.retail)]].map(([k, v]) => `<li><span class="sand">${k}</span><b class="num">${v}</b></li>`).join("")}</ul><p class="sand small" style="margin:16px 0 8px">Live listings</p>${siteBtns("m", c.id)}<p class="hint" style="margin-top:8px">Listing figures are sample data.</p>`
    : tab === "cond" ? `<div class="panel"><ul class="rows"><li><span class="sand">Overall</span><b>${esc(c.cond)}</b></li><li><span class="sand">Service history</span><b>${esc(c.service)}</b></li>${c.recon.map(r => `<li><span>${esc(r[0])} <span class="sand">· ${esc(r[1])}</span></span><b class="num">${rand(r[2])}</b></li>`).join("")}<li><span class="sand">Recon estimate</span><b class="num">${rand(c.recon.reduce((a, r) => a + r[2], 0))}</b></li></ul></div>`
    : tab === "photos" ? `<ul class="rows">${SHOTS.map(x => `<li><span>${x}</span><span class="sand small">Added at submission</span></li>`).join("")}</ul><p class="hint" style="margin-top:8px">${desk ? "Scroll the photos on the left with the arrows, the thumbnails, or the ← and → keys." : "The prototype has one stock photo per car, shown above."}</p>`
    : tab === "vin" ? `<div class="panel"><ul class="rows">${["Accident & claim history", "Ownership report"].map(tp => { const r = S.reports.find(x => x.vin === c.vin && x.type === tp); return `<li><div><b>${tp}</b><div class="sand small">${r ? `${r.status} · ${day(r.at)}` : "Not ordered"}</div></div>${r ? (r.status === "Ready" ? `<button class="btn ghost sm" data-act="viewreport" data-v="${r.id}">View</button>` : `<span class="tag dim">Processing</span>`) : `<button class="btn ghost sm" data-act="order" data-v="${tp}" data-car="${esc(nm(c))}" data-vin="${esc(c.vin)}">Order</button>`}</li>`; }).join("")}</ul></div>`
    : `<ul class="rows">${c.tu.trade ? `<li><div><b>Initial offer</b><div class="sand small">TransUnion trade value, accepted when you submitted · ${day(c.submitted)}</div></div><b class="num">${rand(c.tu.trade)}</b></li>` : `<li class="sand">No valuation history yet.</li>`}</ul>`;
  const tabsHtml = `<div class="tabsbar" role="tablist">${(desk ? [["market", "Market"], ["cond", "Condition & recon"], ["vin", "VIN reports"], ["offers", "Offer history"]] : [["market", "Market"], ["cond", "Condition & recon"], ["photos", "Photos"], ["vin", "VIN reports"], ["offers", "Offer history"]]).map(([k, l]) => `<button role="tab" aria-selected="${tab === k}" data-act="cartab" data-v="${k}">${l}</button>`).join("")}</div>
      <div role="tabpanel">${tabBody}</div>`;
  if (desk) return carDesk(c, covers, t, s, val, tl, state, tabsHtml, gal);
  return `${head()}<div class="detail"><div class="stack">
      <div class="hero"><a class="round bk" href="#submissions" aria-label="Back">${icon("back")}</a>${c.p ? `<div class="photo" style="${desk && gal.length ? `background-image:url('${gal[gi][0]}')` : ph(c.p)}"></div>` : `<div class="photo"></div>`}<div class="scrim"></div>${desk && gal.length > 1 ? `
        <div class="gal-ctl"><button type="button" class="round on-photo" data-act="galmove" data-v="-1" aria-label="Previous photo">${icon("back")}</button><span>${gi + 1} of ${gal.length} · ${gal[gi][1]}</span><button type="button" class="round on-photo" data-act="galmove" data-v="1" aria-label="Next photo">${icon("chev")}</button></div>` : ""}
        <div class="in"><h1>${esc(nm(c))}</h1><p class="sand"><span class="tag ${ST[c.status][1]}" style="margin-right:8px">${ST[c.status][0]}</span><span class="plate sm" style="margin-right:8px;color:var(--white)">${esc(c.plate)}</span>${kms(c.km)} · ${esc(c.cond)} · ${esc(c.province)} · ${esc(c.id)}</p></div></div>
      ${desk && gal.length > 1 ? `<div class="gal-th" role="group" aria-label="Photos">${gal.map(([src, l], i) => `<button type="button" class="${i === gi ? "on" : ""}" style="background-image:url('${src}')" data-act="gal" data-v="${i}" aria-label="Photo ${i + 1}: ${l}" aria-current="${i === gi}"></button>`).join("")}<span class="sand small">Stock photos for the prototype · ← → to scroll</span></div>` : ""}
      <div class="timeline">${tl.map(([k, v], i) => `<div class="${i < (c.outcome ? 4 : c.status === "valuing" ? 1 : 3) ? "on" : ""}"><b>${k}</b>${esc(v)}</div>`).join("")}</div>
      ${state}
      ${covers.length ? coverTable(c, covers, val) : ""}
      ${covers.length ? `<div class="phone-only"><div class="sec" style="margin:8px 0 0"><h2>${covers.length} cover${covers.length > 1 ? "s" : ""}, highest first</h2></div><p class="sand small">TransUnion trade ${rand(c.tu.trade)} · retail ${rand(c.tu.retail)}</p>
      <ul class="covers">${covers.map((x, k) => `<li class="${x === hiCv(covers) ? "top" : ""}${x.declined ? " cv-off" : ""}"><div class="who"><b>${esc(x.who)} ${x.declined ? `<span class="tag dim" style="margin-left:6px">Declined</span>` : isBuyer(c, x) ? `<span class="tag green" style="margin-left:6px">Bought</span>` : !dealShut(c) && x === hiCv(covers) ? `<span class="tag" style="margin-left:6px">Highest</span>` : ""}</b><span>${x.declined ? "You declined this cover. The dealer can give you another price while the car is in the live feed." : `${esc(x.dealer)} · ${esc(x.region)} · ${ago(x.at)}`}</span>
          <span>${cvWhen(c, x, 1)}${val ? ` · <span class="sand">${vsVal(x.amt, val)}</span>` : ""}</span></div>
        <span class="amt num">${rand(x.amt)}</span>
        <div class="act"><a class="contact" href="tel:${digits(x.phone)}">${icon("phone", "s")}Call ${esc(x.phone)}</a><a class="contact" href="https://wa.me/27${digits(x.phone).slice(1)}" target="_blank" rel="noopener">${icon("chat", "s")}WhatsApp</a>${c.status === "call" && openCv(x) ? `<button class="btn ghost sm" data-act="sellto" data-v="${c.id}" data-k="${k}">Sell to</button>` : ""}${c.status === "call" && openCv(x) ? `<button class="btn ghost sm" data-act="declinecover" data-v="${c.id}" data-ci="${c.covers.indexOf(x)}">Decline</button>` : ""}</div></li>`).join("")}</ul></div>` : ""}
      ${c.status === "done" && c.buyin ? `<div class="panel"><h2>My buy-in price</h2><ul class="rows"><li><span class="sand">Buy-in</span><b class="num">${c.buyin ? rand(c.buyin) : "Not recorded"}</b></li></ul><p class="hint">Locked: the deal is done.</p></div>` : `<form class="panel" data-form="buyin" data-id="${c.id}" novalidate><header><div><h2>My buy-in price</h2><p class="sand small">What you paid for it. Private to your dealership.</p></div></header>
        <div style="display:flex;gap:10px"><div class="input" style="flex:1"><span class="pre">R</span><input aria-label="Buy-in price" inputmode="numeric" value="${c.buyin ? sp(c.buyin) : ""}" data-thousands name="buyin"></div><button class="btn ghost" type="submit">Save</button></div></form>`}
      ${desk ? "" : tabsHtml}</div>
    <aside class="side">${c.status === "call" ? `<div class="panel"><h2>Close the trade</h2><p class="sand small">Valuation valid ${Math.max(0, Math.ceil((c.submitted + 30 * D - TODAY) / D))} more days.</p>
        <button class="btn primary block" data-act="dealdone" data-v="${c.id}">Deal done</button><button class="btn ghost block" data-act="nodeal" data-v="${c.id}">No deal</button></div>` : ""}
      <div class="panel"><dl class="kv"><div><dt>Year</dt><dd>${c.year}</dd></div><div><dt>Mileage</dt><dd>${kms(c.km)}</dd></div><div><dt>Transmission</dt><dd>${esc(c.gearbox)}</dd></div><div><dt>Fuel</dt><dd>${esc(c.fuel)}</dd></div>
        <div><dt>Colour</dt><dd>${esc(c.colour)}</dd></div><div><dt>Condition</dt><dd>${esc(c.cond)}</dd></div><div><dt>Service history</dt><dd>${esc(c.service)}</dd></div><div><dt>Province</dt><dd>${esc(c.province)}</dd></div><div style="grid-column:1/-1"><dt>VIN</dt><dd class="mono">${esc(c.vin)}</dd></div></dl></div>
      <button class="btn ghost block" data-act="pdf">${icon("download", "s")}Download valuation PDF</button>${desk ? `<div class="side-tabs">${tabsHtml}</div>` : ""}</aside></div>
    ${c.status === "call" ? `<div class="cbar-pad" aria-hidden="true"></div><div class="cbar" data-cbar><div class="l"><span class="nm">${esc(nm(c))}</span><span class="small sand">Covers ${coverRange(c)}</span></div><button type="button" class="btn ghost sm" data-act="nodeal" data-v="${c.id}">No deal</button><button type="button" class="btn primary sm" data-act="dealdone" data-v="${c.id}">Deal done</button></div>` : ""}`;
}
function simCovers(id) {
  const c = mine(id), base = Math.round((c.tu.trade || 150000 + Math.random() * 200000) / 1000) * 1000; const now = TODAY.getTime();
  if (!c.tu.trade) { c.tu = { list: 0, trade: base, retail: Math.round(base * 1.17 / 1000) * 1000 }; }
  c.covers = [{ who: "Sipho Ndlovu", dealer: "McCarthy Toyota Centurion", region: "Gauteng", amt: base + 6000, at: now - 20 * 60e3, exp: now - 20 * 60e3 + 14 * D, phone: "082 555 0142" },
    { who: "Lerato Dlamini", dealer: "Dlamini Auto", region: "Gauteng", amt: base - 2000, at: now - 5 * 60e3, exp: now - 5 * 60e3 + 14 * D, phone: "079 555 0121" }];
  c.status = "call"; save(); render(); toast("2 covers landed on your car");
}

/* ================= history ================= */
function histRows() {
  const st = c => ({ call: "Ready to sell", valuing: "Awaiting valuation", done: "Deal done", nodeal: "No deal" }[c.status]);
  return [...S.mine.map(c => ({ id: c.id, name: nm(c), km: c.km, submitted: c.submitted, valuation: c.status === "valuing" ? 0 : c.tu.trade || 0, top: topCover(c)?.amt || 0, status: st(c), p: c.p, href: `#car/${c.id}` })), ...S.older.map(o => ({ ...o, href: "" }))];
}
function tfOk(t) { const d = new Date(t), m = TODAY.getMonth(), y = TODAY.getFullYear(), tf = ui.hist.tf;
  return tf === "all" || (tf === "month" && d.getMonth() === m && d.getFullYear() === y) || (tf === "last" && d.getMonth() === (m + 11) % 12 && d.getFullYear() === (m ? y : y - 1)) || (tf === "3m" && TODAY - t <= 92 * D) || (tf === "year" && d.getFullYear() === y); }
function vHistory(tab) {
  if (tab) ui.hist.tab = tab;
  const h = ui.hist, q = h.q.trim().toLowerCase();
  const all = histRows().filter(r => tfOk(r.submitted)), shown = all.filter(r => (h.st === "all" || r.status === h.st) && (!q || `${r.id} ${r.name}`.toLowerCase().includes(q)));
  const given = [...S.queue.filter(c => c.my).map(c => ({ id: c.id, name: c.name, amt: c.my.amt, at: c.my.at, result: c.my.off ? "Declined by the dealer" : "Open", href: `#cover/${c.id}` })), ...S.given].filter(g => tfOk(g.at));
  const statuses = ["Ready to sell", "Awaiting valuation", "Deal done", "No deal", "No valuation"];
  const tfs = [["month", "This month"], ["last", "Last month"], ["3m", "Last 3 months"], ["year", "This year"], ["all", "All time"]];
  const label = tfs.find(x => x[0] === h.tf)[1];
  return `${head()}<div class="wrap page fitlist"><div style="display:flex;justify-content:space-between;align-items:flex-end;gap:12px;flex-wrap:wrap"><h1 class="h1">History</h1><button class="btn ghost sm" data-act="csv">${icon("download", "s")}Export CSV</button></div>
    <div class="chips scroll" style="margin-top:16px" role="group" aria-label="Timeframe">${tfs.map(([k, l]) => `<button class="chip" aria-pressed="${h.tf === k}" data-act="tf" data-v="${k}">${l}</button>`).join("")}</div>
    <p class="h3" style="margin:18px 0 4px">${label} · ${all.length} vehicle${all.length === 1 ? "" : "s"} submitted · ${all.filter(r => r.status === "Deal done").length} deal${all.filter(r => r.status === "Deal done").length === 1 ? "" : "s"} done · ${given.length} cover${given.length === 1 ? "" : "s"} given</p>
    <div class="tabsbar" role="tablist" style="margin-top:10px"><button role="tab" aria-selected="${h.tab === "mine"}" data-act="htab" data-v="mine">My cars</button><button role="tab" aria-selected="${h.tab === "given"}" data-act="htab" data-v="given">Covers given</button></div>
    ${h.tab === "mine" ? `<div class="input search"><input placeholder="Search reference, make or model" aria-label="Search history" value="${esc(h.q)}" data-act-in="hq"></div>
    <div class="chips scroll" role="group" aria-label="Status"><button class="chip" aria-pressed="${h.st === "all"}" data-act="hst" data-v="all">All · ${all.length}</button>${statuses.map(s => `<button class="chip" aria-pressed="${h.st === s}" data-act="hst" data-v="${s}">${s} · ${all.filter(r => r.status === s).length}</button>`).join("")}</div>
    <div class="desk-only tscroll subs-t" data-htable>${histTable(shown)}</div>
    <ul class="list phone-only" data-hlist>${histList(shown)}</ul>`
    : `<div class="desk-only tscroll subs-t">${dtab([["", "tc"], ["Vehicle", ""], ["Placed", ""], ["Your cover", "r"], ["Result", ""]], given.map(g => [thumb(S.queue.find(x => x.id === g.id)?.p || ""), carCell(g.name, g.id, g.href || ""), day(g.at), fig(g.amt), `<span class="tag line">${esc(g.result)}</span>`]), "No covers given in this timeframe.")}</div>
    <ul class="list phone-only">${given.length ? given.map(g => `<li><${g.href ? `a href="${g.href}"` : 'div class="row"'}><span class="th" style="${ph(S.queue.find(x => x.id === g.id)?.p || "")}"></span><div><b>${esc(g.name)}</b><span>${esc(g.id)} · placed ${day(g.at)}</span></div><div class="dt"></div><div class="dt"></div><div class="r"><span class="tag ${g.result === "Accepted" ? "green" : g.result === "Open" ? "" : "dim"}">${g.result}</span><b class="num" style="font-family:var(--display)">${rand(g.amt)}</b></div></${g.href ? "a" : "div"}></li>`).join("") : `<li class="empty">No covers given in this timeframe.</li>`}</ul>`}</div>`;
}
function histTable(rows) {
  return dtab([["", "tc"], ["Vehicle", ""], ["Submitted", ""], ["Mileage", "r"], ["Valuation", "r"], ["Top cover", "r"], ["Status", ""]], rows.map(r => [thumb(r.p), carCell(r.name, r.id, r.href || ""), day(r.submitted), r.km ? kms(r.km) : "—", r.valuation ? fig(r.valuation) : "—", r.top ? fig(r.top) : "—",
    `<span class="tag ${r.status === "Deal done" ? "green" : r.status === "Ready to sell" ? "amber" : r.status === "Awaiting valuation" ? "dim" : "line"}">${r.status}</span>`]), "Nothing matches. Try another timeframe or clear the search.");
}
function histList(rows) {
  return rows.length ? rows.map(r => `<li><${r.href ? `a href="${r.href}"` : 'div class="row"'}><span class="th" style="${r.p ? ph(r.p) : ""}"></span><div><b>${esc(r.name)}</b><span>${esc(r.id)} · ${kms(r.km)}</span></div>
    <div class="dt"><span>Submitted ${day(r.submitted)}</span></div><div class="dt"><span>Valuation ${rand(r.valuation)}</span></div>
    <div class="r"><span class="tag ${r.status === "Deal done" ? "green" : r.status === "Ready to sell" ? "amber" : r.status === "Awaiting valuation" ? "dim" : "line"}">${r.status}</span><b class="num" style="font-family:var(--display)">${rand(r.top)}</b></div></${r.href ? "a" : "div"}></li>`).join("")
    : `<li class="empty">Nothing matches. Try another timeframe or clear the search.</li>`;
}
function exportCsv() {
  const q = ui.hist.q.trim().toLowerCase(), rows = histRows().filter(r => tfOk(r.submitted) && (ui.hist.st === "all" || r.status === ui.hist.st) && (!q || `${r.id} ${r.name}`.toLowerCase().includes(q)));
  const cell = v => `"${String(v).replace(/"/g, '""')}"`;
  const csv = [["Reference", "Vehicle", "Mileage (km)", "Submitted", "Valuation (R)", "Top cover (R)", "Status"], ...rows.map(r => [r.id, r.name, r.km, new Date(r.submitted).toISOString().slice(0, 10), r.valuation || "", r.top || "", r.status])].map(r => r.map(cell).join(",")).join("\r\n");
  const a = document.createElement("a"); a.href = URL.createObjectURL(new Blob([csv], { type: "text/csv" })); a.download = "tradeapp-history.csv"; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  toast(`Exported ${rows.length} row${rows.length === 1 ? "" : "s"}`);
}

/* ================= VIN reports ================= */
const RTYPES = [["Accident & claim history", "Insurance claims, write-offs and theft markers linked to the VIN."], ["Ownership report", "Previous owners, finance interest and microdot registration."]];
function vVin() {
  return `${head()}<div class="wrap page two vin-two"><div><h1 class="h1">VIN reports</h1><p class="sub">Accident & claim history, ownership and spec reports, linked to the VIN.</p>
      <div class="input search vin-q"><input aria-label="Search car, VIN or report" placeholder="Search car, VIN or report" value="${esc(ui.vinQ || "")}" data-act-in="vinq"></div>
      ${vinTable()}
      <div class="stack phone-only" style="margin-top:18px" data-reports>${vinRows().map(r => `<div class="rcard"><span class="th" style="width:72px;height:56px;${ph(photoOfVin(r.vin))}"></span><div style="flex:1 1 200px;min-width:0"><b>${esc(r.car)}</b><span class="sand small num">${esc(r.vin)} · ${esc(r.type)} · ${day(r.at)}</span></div>
        <div style="display:flex;gap:8px;align-items:center">${r.status === "Ready" ? `<span class="tag green">Ready</span><button class="btn ghost sm" data-act="viewreport" data-v="${r.id}">Download PDF</button>` : `<span class="tag dim">Processing</span>`}</div></div>`).join("") || `<p class="empty">${vinEmpty()}</p>`}</div></div>
    <form class="panel" data-form="vin" novalidate><h2>New VIN report</h2>
      <div class="field"><label for="nv-vin">VIN</label><div class="input"><input id="nv-vin" placeholder="Enter VIN" maxlength="17" autocomplete="off" style="letter-spacing:.06em" data-act-in="upper"></div></div>
      <button type="button" class="btn ghost" data-act="vinscan">${icon("scan", "s")}Scan disc</button>
      <div class="grid2">${field("Licence plate", "nv-pl", "", 'placeholder="e.g. CA 482-913" autocomplete="off"')}${field("Mileage (km)", "nv-km", "", 'inputmode="numeric" placeholder="e.g. 45 000" data-thousands')}</div>
      ${select("Make", "nv-mk", ["Choose a make", ...Object.keys(MAKES)], "Choose a make")}
      <div class="field"><span class="lab2 sand small">Report</span><div class="chips">${RTYPES.map(([t]) => `<button type="button" class="chip" aria-pressed="${ui.vinType === t}" data-act="vintype" data-v="${t}">${t}</button>`).join("")}</div><p class="hint" data-rdesc>${RTYPES.find(r => r[0] === ui.vinType)[1]}</p></div>
      <p class="hint err" role="alert" data-err hidden></p><button class="btn primary block" type="submit">Order report</button></form></div>`;
}
function reportSheet(id) {
  const r = S.reports.find(x => x.id === id);
  const lines = r.type === "Ownership report" ? [["Owners on record", "2"], ["Current finance interest", "None"], ["Microdot", "Registered"], ["Last change of ownership", "Mar 2023"]] : [["Insurance claims", "1 · minor, 2022"], ["Write-off status", "Not written off"], ["Stolen marker", "None"], ["Odometer check", "Consistent"]];
  sheet(`<h2 id="sheet-title">${esc(r.type)}</h2><p class="sand">${esc(r.car)} · <span class="num">${esc(r.vin)}</span></p><ul class="rows">${lines.map(([k, v]) => `<li><span class="sand">${k}</span><b>${v}</b></li>`).join("")}</ul>
    <p class="hint">Sample report for the prototype.</p><button class="btn primary block" data-act="printreport">Print or save as PDF</button><button class="btn ghost block" data-act="close">Close</button>`);
}

/* ================= rewards ================= */
function vRewards() {
  const earned = S.points.activity.reduce((s, a) => s + a.pts, 0), spent = S.points.redemptions.filter(r => r.status !== "Refunded").reduce((s, r) => s + r.pts, 0), refunded = S.points.redemptions.filter(r => r.status === "Refunded").reduce((s, r) => s + r.pts, 0), bal = balance();
  return `${head()}<div class="wrap page"><h1 class="h1">Rewards</h1>
    <p class="sand small" style="margin-top:10px">Your balance</p><p class="h2"><span class="num">${sp(bal)} pts</span></p>
    <p class="sand">${sp(earned)} earned · ${sp(spent)} spent${refunded ? ` · ${sp(refunded)} refunded` : ""}. You earn 50 points for each car you submit and 25 for each cover you give.</p>
    <div class="panel" style="margin-top:18px"><header><div><h2>Referral code</h2><p class="sand small"><b class="num" style="color:var(--white)">${esc(S.referral)}</b> · Dealers you've referred · ${S.referred}</p></div><button class="btn ghost sm" data-act="share">Share</button></header></div>
    <form class="panel" data-form="redeem" novalidate style="margin-top:18px"><h2>Redeem a voucher</h2>
      <ul class="rows">${VOUCHERS.map(([n, p]) => `<li><div><b class="nw">${esc(n)}</b><div class="sand small">${sp(p)} points${p > bal ? " · you need " + sp(p - bal) + " more" : ""}</div></div><button type="button" class="chip" aria-pressed="${ui.voucher === n}" data-act="voucher" data-v="${esc(n)}" ${p > bal ? 'aria-disabled="true" disabled' : ""}>${ui.voucher === n ? "Chosen" : "Choose"}</button></li>`).join("")}</ul>
      <div style="display:flex;gap:10px;flex-wrap:wrap"><div class="input" style="flex:1;min-width:220px"><input type="email" aria-label="Delivery email" placeholder="Delivery email" value="${esc(S.me.email)}" name="vemail"></div><button class="btn primary" type="submit" ${ui.voucher ? "" : "disabled"}>${ui.voucher ? `Redeem · ${sp((VOUCHERS.find(v => v[0] === ui.voucher) || [0, 0])[1])} pts` : "Choose a voucher"}</button></div>
      <p class="hint err" role="alert" data-err hidden></p></form>
    <div class="two even" style="margin-top:18px"><div class="panel"><h2>Points activity</h2><ul class="rows">${S.points.activity.map(a => `<li><div>${esc(a.what)}<div class="sand small">${day(a.at)}</div></div><b class="num">+${sp(a.pts)}</b></li>`).join("")}</ul></div>
      <div class="panel"><h2>Redemptions</h2><ul class="rows">${S.points.redemptions.map(r => `<li><div>${esc(r.what)}${r.code ? ` · <span class="num">${esc(r.code)}</span>` : ""}<div class="sand small">${day(r.at)} · ${esc(r.status)}</div></div><b class="num">−${sp(r.pts)}</b></li>`).join("") || `<li class="sand">No vouchers yet.</li>`}</ul></div></div></div>`;
}

/* ================= profile ================= */
const PSECS = [["contact", "Contact", [["first", "First name"], ["last", "Surname"], ["email", "Email"], ["phone", "Phone"], ["title", "Job title"]]],
  ["company", "Company invoice details", [["company", "Company"], ["vat", "VAT no."], ["contact", "Contact person"]]],
  ["address", "Business address", [["street", "Street"], ["suburb", "Suburb"], ["city", "City"], ["postcode", "Postcode"]]],
  ["banking", "Banking", [["holder", "Account holder"], ["acct", "Account no."], ["branch", "Branch code"]]]];
function vProfile() {
  const m = S.me, sec = ([k, t, fs]) => `<section class="panel" id="p-${k}"><header><h2>${t}</h2>${ui.edit === k ? "" : `<button class="link" data-act="edit" data-v="${k}">Edit</button>`}</header>
    ${ui.edit === k ? `<form data-form="profile" data-k="${k}" novalidate style="display:grid;gap:12px"><div class="grid2">${fs.map(([f, l]) => field(l, `pf-${f}`, m[f], `name="${f}"`)).join("")}</div><p class="hint err" role="alert" data-err hidden></p>
      <div style="display:flex;gap:10px"><button class="btn primary sm" type="submit">Save</button><button class="btn ghost sm" type="button" data-act="edit" data-v="">Cancel</button></div></form>`
    : `<dl class="kv">${fs.map(([f, l]) => `<div><dt>${l}</dt><dd class="${m[f] ? "" : "sand"}">${esc(m[f] || "Not set")}</dd></div>`).join("")}${k === "contact" ? `<div><dt>Role</dt><dd>${esc(m.role)}</dd></div>` : ""}</dl>`}</section>`;
  return `${head()}<div class="wrap page prof"><nav class="prof-nav" aria-label="Profile sections"><div style="display:flex;gap:12px;align-items:center;margin-bottom:14px"><span class="round" style="width:56px;height:56px;font-size:18px">${esc(m.first[0] + m.last[0])}</span><div><b>${esc(m.first)} ${esc(m.last)}</b><div class="sand small">${esc(m.dealership)}</div></div></div>
      ${[["p-contact", "Contact"], ["p-company", "Company invoice details"], ["p-banking", "Banking"], ["p-security", "Security"], ["p-notify", "Notifications"], ["p-look", "Appearance"], ["p-ref", "Your referral code"]].map(([a, l]) => `<a href="#profile" data-act="jump" data-v="${a}">${l}</a>`).join("")}
      <a href="#vin">VIN reports</a>${FEATURES.rewards ? `<a href="#rewards">Rewards</a>` : ""}<a href="#support">Support</a><a href="#privacy">Privacy policy</a><button class="btn ghost" style="margin-top:12px" data-act="signout">Sign out</button></nav>
    <div><h1 class="h1" style="margin-bottom:18px">${esc(m.first)} ${esc(m.last)}</h1><div class="prof-grid stack">${PSECS.map(sec).join("")}
      <section class="panel" id="p-security"><h2>Sign-in security</h2><ul class="rows"><li><span>Password</span><button class="btn ghost sm" data-act="pwsheet">Change</button></li>
        <li><div>Passkeys<div class="sand small">${S.passkeys.length ? S.passkeys.map(p => esc(p)).join(", ") : "No passkeys yet"}</div></div>${S.passkeys.length ? `<button class="btn ghost sm" data-act="passkeydel">Remove</button>` : `<button class="btn ghost sm" data-act="passkeyadd">Add passkey</button>`}</li>
        <li><div>Authenticator app<div class="sand small">${S.mfa ? "On · 6-digit code at sign-in" : "6-digit code at sign-in"}</div></div>${S.mfa ? `<button class="btn ghost sm" data-act="mfaoff">Turn off</button>` : `<button class="btn ghost sm" data-act="mfasheet">Set up</button>`}</li></ul></section>
      <section class="panel" id="p-notify"><h2>Notifications</h2><ul class="rows">${[["newCover", "New cover on my vehicles"], ["waiting", "Vehicles waiting for my cover"], ["closing", "My vehicle is about to leave the live feed"], ["weekly", "Weekly trading summary"]].map(([k, l]) => `<li><span id="nt-${k}">${l}</span><button class="toggle" role="switch" aria-checked="${S.notify[k]}" aria-labelledby="nt-${k}" data-act="notify" data-v="${k}"></button></li>`).join("")}</ul></section>
      <section class="panel" id="p-look"><h2>Appearance</h2><ul class="rows"><li><div><span id="th-l">Theme</span><div class="sand small">${isDay() ? "Day: light backgrounds, dark text." : "Night: dark backgrounds, light text."}</div></div><div class="chips" role="group" aria-labelledby="th-l">${[["dark", "Night"], ["light", "Day"]].map(([v, l]) => `<button type="button" class="chip" aria-pressed="${isDay() === (v === "light")}" data-act="theme" data-v="${v}">${l}</button>`).join("")}</div></li></ul></section>
      <section class="panel" id="p-ref"><header><div><h2>Your referral code</h2><p class="sand small">Share <b class="num" style="color:var(--white)">${esc(S.referral)}</b> with dealers you know.</p></div><button class="btn ghost sm" data-act="share">Share TradeApp</button></header></section>
      <section class="panel danger wide"><h2>Danger zone</h2><p class="sand">Deleting your account is permanent. You'll be asked for your password and a reason.</p><div style="display:flex;gap:10px;flex-wrap:wrap"><button class="btn danger sm" data-act="delete">Delete my account</button><button class="btn ghost sm" data-act="reset">Prototype: reset sample data</button></div></section>
      <button class="btn ghost block mob-only" data-act="signout">Sign out</button></div></div></div>`;
}

/* ================= support, more ================= */
function vSupport() {
  const q = ui.faqQ.trim().toLowerCase(), list = FAQ.map((f, i) => [f, i]).filter(([[a, b]]) => !q || `${a} ${b}`.toLowerCase().includes(q));
  return `${head()}<div class="wrap page sup"><div><h1 class="h1">Support</h1><div class="input search"><input placeholder="Search help" aria-label="Search help" value="${esc(ui.faqQ)}" data-act-in="faqq"></div>
      <div data-faq>${faqList(list)}</div></div>
    <div class="stack"><div class="panel"><h2>Talk to us</h2><p class="sand small">${esc(CONTACT.hours)}</p>
        <a class="btn primary block" href="https://wa.me/${CONTACT.whatsapp}" target="_blank" rel="noopener">${icon("chat")}WhatsApp support</a><a class="btn ghost block" href="tel:${CONTACT.phone.replace(/\s/g, "")}">${icon("phone")}Call ${esc(CONTACT.phone)}</a><a class="btn ghost block" href="mailto:${CONTACT.email}">${esc(CONTACT.email)}</a></div>
      <form class="panel" data-form="feedback" novalidate><h2>Send feedback</h2>${S.feedback ? `<div class="callout ok"><div><b>Thanks, we've got it.</b><p class="sand small">“${esc(S.feedback)}”</p></div></div><button type="button" class="link" data-act="feedagain">Send more</button>`
        : `<div class="input"><textarea aria-label="What can we improve?" placeholder="What can we improve?" name="fb"></textarea></div><p class="hint err" role="alert" data-err hidden></p><button class="btn ghost" type="submit">Send</button>`}</form>
      <a class="link" href="#privacy">Privacy policy</a><a class="link" href="#why">Why TradeAPP</a></div></div>`;
}
function faqList(list) { return list.length ? list.map(([[a, b], i]) => `<div class="acc"><button aria-expanded="${ui.faq === i}" aria-controls="faq-${i}" data-act="faq" data-v="${i}">${esc(a)}${icon("plus")}</button><p id="faq-${i}" ${ui.faq === i ? "" : "hidden"}>${esc(b)}</p></div>`).join("") : `<p class="empty">No answers match. WhatsApp or call us and we'll help.</p>`; }
function vMore() {
  return `${head()}<div class="wrap page"><h1 class="h1">More</h1><ul class="menu" style="margin-top:16px">${[["#scan", "scan", "Get cover"], ["#vin", "info", "VIN reports"], ...(FEATURES.rewards ? [["#rewards", "gift", "Rewards"]] : []), ["#profile", "user", "Profile"], ["#support", "help", "Support & FAQs"], ["#privacy", "list", "Privacy policy"], ["#why", "check", "Why TradeAPP"]].map(([h, i, l]) => `<li><a href="${h}">${icon(i)}<span>${l}</span>${icon("chev")}</a></li>`).join("")}
    <li><button data-act="reset">${icon("clock")}<span>Prototype: reset sample data</span></button></li><li><button data-act="signout">${icon("back")}<span>Sign out</span></button></li></ul>
    <p class="hint" style="margin-top:18px">Prototype of a new TradeAPP look. All cars, plates, people and amounts are sample data. Stock photos from Unsplash by ${[...new Set([...Object.values(PH).map(p => p[1]), ...Object.values(GAL).flat().map(g => g[2])])].join(", ")}; some show a different model from the car named.</p></div>`;
}
function notFound() { return `${head()}<div class="wrap page"><h1 class="h1">Page not found</h1><p class="sub">That page doesn't exist, or the car has moved.</p><div style="margin-top:20px;display:flex;gap:10px"><a class="btn primary" href="#home">Home</a><a class="btn ghost" href="#support">Help</a></div></div>`; }

/* ================= router ================= */
const R = {
  signin: { pub: 1, t: "Sign in", v: vSignin }, request: { pub: 1, t: "Request access", v: vRequest }, forgot: { pub: 1, t: "Reset password", v: vForgot }, why: { pub: 1, t: "Why TradeAPP", v: vWhy },
  privacy: { pub: 2, t: "Privacy policy", v: vPrivacy, nav: "more" }, home: { t: "Home", v: vHome, nav: "home" }, scan: { t: "Get cover", v: vScan, nav: "scan", cls: "cam-on" },
  submit: { t: "Submit vehicle", v: vSubmit, nav: "scan" }, submitted: { t: "Submitted", v: vSubmitted, nav: "scan" }, give: { t: "Give cover", v: vGive, nav: "give", cls: "full", after: afterGive },
  since: { t: "Since you last signed in", v: vSince, nav: "home" }, cover: { t: "Car detail", v: vCover, nav: "give", after: afterCover }, submissions: { t: "Submissions", v: vSubs, nav: "submissions" }, car: { t: "Your car", v: vCar, nav: "submissions", after: afterCover },
  history: { t: "History", v: vHistory, nav: "history" }, vin: { t: "VIN reports", v: vVin, nav: "vin" }, rewards: { t: "Rewards", v: () => FEATURES.rewards ? vRewards() : notFound(), nav: "rewards" },
  profile: { t: "Profile", v: vProfile, nav: "profile" }, support: { t: "Support", v: vSupport, nav: "support" }, more: { t: "More", v: vMore, nav: "more" },
};
function go(h) { if (location.hash.slice(1) === h) render(); else location.hash = h; }
function render(keepScroll) {
  stopCam();
  let [name, param] = location.hash.slice(1).split("/"); name = name || (S.session ? "home" : "signin");
  let r = R[name];
  if (!r) { r = { t: "Not found", v: notFound }; }
  if (!S.session && !r.pub) { location.replace("#signin"); return; }
  const pub = r.pub === 1 || (r.pub === 2 && !S.session);
  document.body.className = [pub ? "public" : "", r.cls || ""].join(" ");
  const y = scrollY;
  $("#view").innerHTML = r.v(param);
  $$("[data-nav]").forEach(a => a.dataset.nav.split(" ").includes(r.nav) ? a.setAttribute("aria-current", "page") : a.removeAttribute("aria-current"));
  document.title = `TradeAPP · ${r.t} (prototype)`;
  if (keepScroll === true) scrollTo(0, y); else scrollTo(0, 0);
  r.after && r.after();
  spinNeedles();
  $$('.topbar [data-nav=rewards]').forEach(a => a.hidden = !FEATURES.rewards);
}
addEventListener("keydown", e => { const t = e.target; if ((e.key === "Enter" || e.key === " ") && t.matches?.("rect[role=button][data-act]")) { e.preventDefault(); ACT[t.dataset.act](t); const back = $(`rect[data-v="${t.dataset.v}"]`); back && back.focus(); } });
addEventListener("keydown", e => { if (!location.hash.startsWith("#car/") || !isDesk() || e.target.closest("input,textarea,select") || $("[data-sheet].on")) return;
  if (e.key === "ArrowRight" || e.key === "ArrowLeft") { const b = $(`[data-act=galmove][data-v="${e.key === "ArrowRight" ? 1 : -1}"]`); if (b) { e.preventDefault(); b.click(); } } });
addEventListener("dragover", e => { const d = e.target.closest?.("[data-drop]"); if (d) { e.preventDefault(); d.classList.add("over"); } });
addEventListener("dragleave", e => e.target.closest?.("[data-drop]")?.classList.remove("over"));
addEventListener("drop", e => { const d = e.target.closest?.("[data-drop]"); if (!d) return; e.preventDefault(); d.classList.remove("over"); if (e.dataTransfer.files.length) decodeThen("Photo dropped. Reading the disc…"); });
addEventListener("hashchange", () => { closeSheet(); ui.edit = null; ui.gal = 0; if (!location.hash.startsWith("#car")) ui.carTab = "market"; render(); });

/* ================= actions ================= */
const ACT = {
  close: closeSheet,
  showpw: el => { const i = $("#pw"), s = i.type === "password"; i.type = s ? "text" : "password"; el.setAttribute("aria-label", s ? "Hide password" : "Show password"); },
  passkey: () => { S.session = true; save(); go("home"); toast("Signed in with your passkey"); },
  pubhelp: () => sheet(`<h2 id="sheet-title">Need help?</h2><p class="sand">${esc(CONTACT.hours)}</p><a class="btn primary block" href="https://wa.me/${CONTACT.whatsapp}" target="_blank" rel="noopener">${icon("chat")}WhatsApp support</a><a class="btn ghost block" href="tel:${CONTACT.phone.replace(/\s/g, "")}">Call ${esc(CONTACT.phone)}</a><a class="btn ghost block" href="mailto:${CONTACT.email}">${esc(CONTACT.email)}</a><button class="btn ghost block" data-act="close">Close</button>`),
  resend: () => toast("Reset link sent again"),
  jump: el => { document.getElementById(el.dataset.v)?.scrollIntoView({ behavior: "smooth", block: "start" }); },
  capture: () => decodeThen("Reading the disc…"),
  manual: () => { newDraft(false); go("submit/1"); },
  sendlink: () => { ui.link = true; render(true); toast(`Scan link sent to ${S.me.phone.replace(/\d{3} (\d{4})$/, "••• $1")}`); },
  simscan: () => { ui.link = false; newDraft(true); go("submit/1"); toast("Licence disc read on your phone"); },
  pick: el => { if (el.hasAttribute("data-rerender")) { setPath(S.draft, el.dataset.k, el.dataset.v); save(); render(true); return; } setPath(S.draft || {}, el.dataset.k, el.dataset.v); save(); $$(`[data-k="${el.dataset.k}"]`).forEach(b => b.setAttribute("aria-pressed", b === el)); const d = $(`[data-desc="${el.dataset.k}"]`); if (d) d.textContent = COND[el.dataset.v] || ""; refreshSummary(); },
  shot: el => { const i = +el.dataset.v; S.draft.shots[i] = S.draft.shots[i] ? 0 : 1; save(); render(true); },
  reconadd: () => { S.draft.recon.push(["Bodywork", "", ""]); save(); render(true); },
  recondel: el => { S.draft.recon.splice(+el.dataset.v, 1); if (!S.draft.recon.length) S.draft.recon.push(["Bodywork", "", ""]); save(); render(true); },
  stepback: () => { ui.back5 = false; go(`submit/${S.draft.step - 1}`); },
  stepnav: (el, e) => { const to = +el.dataset.v; if (to > S.draft.step) { for (let s = S.draft.step; s < to; s++) { const m = stepValid(s); if (m) { e.preventDefault(); err($("[data-form=step]"), m); return; } } } },
  savedraft: () => { save(); toast("Draft saved. Resume it from Get cover."); },
  resetdraft: () => confirmSheet("Reset this submission?", "Everything you've entered for this car is cleared.", "Reset", () => { newDraft(false); go("submit/1"); }, true),
  place: el => { const c = S.queue.find(x => x.id === el.dataset.v); if (c && !qLive(c)) return toast("This car is no longer in the live feed"); placeSheet(el.dataset.v); },
  savecar: el => { const c = S.queue.find(x => x.id === el.dataset.v); c.saved = !c.saved; save(); el.setAttribute("aria-pressed", c.saved); el.parentElement.querySelector(".lb").textContent = c.saved ? "Saved" : "Save"; toast(c.saved ? "Saved for later" : "Removed from saved"); },
  skip: el => goCard(+el.dataset.v + 1),
  submitanother: () => { S.draft = null; save(); go("scan"); },
  dtype: el => { const c = S.draft.cond, x = el.dataset.v; c.dtypes = (c.dtypes || []).includes(x) ? c.dtypes.filter(y => y !== x) : [...(c.dtypes || []), x]; save(); render(true); },
  gclear: () => { ui.go = {}; render(true); },
  gsave: () => { const o = ui.go || {}; if (!Object.values(o).some(Boolean) && !(ui.gq || "").trim()) return toast("Set a filter or search first");
    const name = [o.body, o.prov, o.band && `${o.band} mileage`, ui.gq && `“${ui.gq}”`].filter(Boolean).join(" · ");
    sheet(`<h2 id="sheet-title">Save this search</h2><p class="sand">${esc(name)} · ${giveRows().length} car${giveRows().length === 1 ? "" : "s"} now</p><form data-form="gsearch" novalidate>${field("Name", "gs-n", name)}
      <div class="field"><span class="lab2 sand small">Ping me by</span><div class="chips">${["Push", "Email", "WhatsApp"].map(c => `<button type="button" class="chip" aria-pressed="false" data-act="gch" data-v="${c}">${c}</button>`).join("")}</div><p class="hint">We'll ping you when a new one arrives. No alerts: pick how to be pinged, or save it without.</p></div>
      <button class="btn primary block" type="submit">Save this search</button><button class="btn ghost block" type="button" data-act="close">Cancel</button></form>`); },
  gch: el => el.setAttribute("aria-pressed", el.getAttribute("aria-pressed") !== "true"),
  guse: el => { const x = S.searches[+el.dataset.v]; ui.go = { ...x.f }; ui.gq = x.q; render(true); },
  todof: el => { ui.todoF = el.dataset.v; render(true); const ch = $(`.todo-f [data-act=todof][data-v="${ui.todoF}"]`); if (ch) ch.focus();
    const live = $("[data-live]"); if (live) live.textContent = `${$$("[data-todo] tbody tr").filter(r => !r.querySelector(".empty")).length} items shown`; },
  tomain: () => { const v = $("#view"); v.focus(); const first = v.querySelector("a,button,input,select,textarea"); if (first) first.focus(); },
  site: el => siteSheet(el.dataset.kind, el.dataset.id, el.dataset.v),
  photos: el => photosSheet(el.dataset.v),
  vinsheet: el => vinSheet(el.dataset.v),
  exgal: el => { const c = S.queue.find(x => x.id === ui.gopen), n = galOf(c?.p).length || 1; ui.exg = ((ui.exg || 0) + +el.dataset.v + n) % n; $("[data-gbody]").innerHTML = giveBody(); spinNeedles(); $(`[data-act=exgal][data-v="${el.dataset.v}"]`)?.focus(); },
  exgo: el => { ui.exg = +el.dataset.v; $("[data-gbody]").innerHTML = giveBody(); spinNeedles(); },
  extra: el => { const d = S.draft, x = el.dataset.v; d.extras = (d.extras || []).includes(x) ? d.extras.filter(y => y !== x) : [...(d.extras || []), x]; save(); render(true); },
  panel: el => { ui.panel = ui.panel === el.dataset.v ? null : el.dataset.v; render(true); },
  pstate: el => { const d = S.draft; d.damage = d.damage || {}; const e = d.damage[ui.panel] = d.damage[ui.panel] || { s: "", um: "" }; e.s = el.dataset.v; if (e.s === "No damage" && !e.um) delete d.damage[ui.panel]; save(); render(true); },
  redit: el => { ui.back5 = true; go(`submit/${el.dataset.v}`); },
  scanvin: el => { const i = $("#" + el.dataset.v), fld = i.closest(".field"); i.focus(); i.select();
    if (!$(".vinscan", fld)) fld.insertAdjacentHTML("beforeend", `<p class="hint vinscan">Scan the VIN barcode on the windscreen or door pillar now, or type it. <button type="button" class="link" data-act="simvin" data-v="${el.dataset.v}">Simulate a scan</button></p>`); },
  simvin: el => { const i = $("#" + el.dataset.v); i.value = "I" + (S.draft?.f.vin && i.id === "s-vin" ? S.draft.f.vin : DECODED.vin); i.dispatchEvent(new Event("input", { bubbles: true })); el.closest(".vinscan").remove(); toast("VIN read by the scanner"); },
  gm: el => { stopCam(); ui.gm = el.dataset.v; ui.camErr = null; render(true); const f = $("[data-autofocus]"); f && f.focus(); },
  camstart: () => camStart(),
  camstop: () => { stopCam(); render(true); },
  camcap: () => { stopCam(); $(".gc-stage")?.classList.remove("live"); decodeThen("Reading the disc…"); },
  simwedge: () => { const i = $("#wedge-in"); i.value = DISC_SAMPLE; i.form.requestSubmit(); },
  togive: el => { ui.gopen = ui.gsel = el.dataset.v; ui.gf = "all"; go("give"); },
  gopen: el => { ui.exg = 0; const id = el.dataset.v; ui.gsel = id; ui.gopen = ui.gopen === id ? null : id; render(true); },
  gsort: el => { const k = el.dataset.v, s = ui.gs || { k: "closes", d: 1 }; ui.gs = { k, d: s.k === k ? -s.d : 1 }; render(true); },
  gfilter: el => { ui.gf = el.dataset.v; ui.gopen = null; render(true); },
  savecar2: el => { const c = S.queue.find(x => x.id === el.dataset.v); c.saved = !c.saved; save(); render(true); toast(c.saved ? "Saved for later" : "Removed from saved"); },
  jumpcar: el => goCard(+el.dataset.v),
  bump: el => { const i = $("#amt"); const v = Math.max(0, (+digits(i.value) || 0) + +el.dataset.v); i.value = v ? sp(v) : ""; i.focus(); i.dispatchEvent(new Event("input", { bubbles: true })); },
  gal: el => { ui.gal = +el.dataset.v; render(true); },
  galmove: el => { const c = mine(location.hash.split("/")[1]), n = galOf(c?.p).length; if (!n) return; ui.gal = (ui.gal + +el.dataset.v + n) % n; render(true); $(`[data-act=galmove][data-v="${el.dataset.v}"]`)?.focus(); },
  recall: el => { el.disabled = true; el.textContent = "Checking…"; setTimeout(() => { $("[data-recall]").innerHTML = `<ul class="rows"><li><span>Open recalls for this model and year</span><b>None found</b></li><li><span>Last checked</span><b>${day(TODAY)}</b></li></ul><p class="hint">Sample result for the prototype.</p>`; el.textContent = "Checked"; }, 900); },
  decline: el => confirmSheet("Decline this car?", "It leaves your queue. You can undo this from the car.", "Decline", () => { S.queue.find(x => x.id === el.dataset.v).declined = true; save(); go("give"); toast("Car declined"); }),
  gtab: el => { ui.gtab = el.dataset.v; ui.gopen = null; render(true); },
  undecline: el => { S.queue.find(x => x.id === el.dataset.v).declined = false; save(); render(true); },
  withdraw: el => confirmSheet("Withdraw your cover?", "The dealer will no longer see your number.", "Withdraw", () => { const c = S.queue.find(x => x.id === el.dataset.v); c.my = null; c.covers -= 1; save(); render(true); toast("Cover withdrawn"); }, true),
  order: el => { const id = `R-${1050 + S.reports.length}`; S.reports.unshift({ id, car: el.dataset.car, vin: el.dataset.vin, type: el.dataset.v, at: TODAY.getTime(), status: "Preparing" }); save(); toast("Ordered. It appears in the list as Processing and we'll notify you when it's ready."); readyLater(id); render(true); },
  viewreport: el => reportSheet(el.dataset.v),
  printreport: () => window.print(),
  pdf: () => toast("Prototype: the valuation PDF isn't generated here"),
  subf: el => { ui.subF = el.dataset.v; render(true); },
  cartab: el => { ui.carTab = el.dataset.v; render(true); },
  simcovers: el => simCovers(el.dataset.v),
  sellto: el => outcomeSheet(mine(el.dataset.v), +el.dataset.k),
  declinecover: el => { const c = mine(el.dataset.v), x = c.covers[+el.dataset.ci]; confirmSheet("Decline this cover?", `${x.who} is told, and can give you another price while the car is in the live feed.`, "Decline", () => { x.declined = true; save(); render(true); toast(`Cover declined. ${x.who} will be told.`); }, true); },
  dealdone: el => outcomeSheet(mine(el.dataset.v), null),
  nodeal: el => { const c = mine(el.dataset.v); sheet(`<h2 id="sheet-title">No deal</h2><p class="sand">What happened with the ${esc(c.make)} ${esc(c.model)}?</p><form data-form="nodeal" data-id="${c.id}" novalidate>
      ${select("Reason", "nd-r", ["Customer kept the car", "Covers were too low", "Customer sold privately", "Other"], "Customer kept the car")}<button class="btn primary block" type="submit">Record no deal</button><button class="btn ghost block" type="button" data-act="close">Cancel</button></form>`); },
  tf: el => { ui.hist.tf = el.dataset.v; render(true); },
  hst: el => { ui.hist.st = el.dataset.v; render(true); },
  htab: el => { ui.hist.tab = el.dataset.v; history.replaceState(null, "", `#history/${el.dataset.v}`); render(true); },
  csv: exportCsv,
  vintype: el => { ui.vinType = el.dataset.v; $$("[data-act=vintype]").forEach(b => b.setAttribute("aria-pressed", b === el)); $("[data-rdesc]").textContent = RTYPES.find(r => r[0] === ui.vinType)[1]; },
  vinscan: el => { el.disabled = true; el.textContent = "Reading the disc…"; setTimeout(() => { $("#nv-vin").value = DECODED.vin; $("#nv-pl").value = DECODED.plate; $("#nv-mk").value = "Toyota"; el.disabled = false; el.innerHTML = `${icon("scan", "s")}Scan disc`; toast("Disc read"); }, 900); },
  voucher: el => { if (el.getAttribute("aria-disabled") === "true") { toast("Not enough points for that voucher yet"); return; } ui.voucher = el.dataset.v; render(true); },
  share: async () => { const text = `Join me on TradeAPP. Use my referral code ${S.referral} when you request access.`; try { if (navigator.share) await navigator.share({ text }); else { await navigator.clipboard.writeText(text); toast("Referral message copied"); } } catch (e) { toast("Referral code: " + S.referral); } },
  edit: el => { ui.edit = el.dataset.v || null; render(true); },
  theme: el => { setTheme(el.dataset.v); render(true); },
  notify: el => { const k = el.dataset.v; S.notify[k] = !S.notify[k]; save(); el.setAttribute("aria-checked", S.notify[k]); },
  pwsheet: () => sheet(`<h2 id="sheet-title">Change password</h2><form data-form="pw" novalidate>${field("Current password", "pw-c", "", 'type="password" autocomplete="off" data-1p-ignore data-lpignore="true"')}${field("New password", "pw-n", "", 'type="password" autocomplete="off" data-1p-ignore data-lpignore="true"')}${field("Confirm new password", "pw-2", "", 'type="password" autocomplete="off" data-1p-ignore data-lpignore="true"')}
    <p class="hint">At least 8 characters, with a number.</p><p class="hint err" role="alert" data-err hidden></p><button class="btn primary block" type="submit">Change password</button><button class="btn ghost block" type="button" data-act="close">Cancel</button></form>`),
  passkeyadd: () => { S.passkeys = [`This device · added ${day(TODAY)}`]; save(); render(true); toast("Passkey added. Use Face ID next time you sign in."); },
  passkeydel: () => confirmSheet("Remove your passkey?", "You'll sign in with your password until you add one again.", "Remove", () => { S.passkeys = []; save(); render(true); }, true),
  mfasheet: () => sheet(`<h2 id="sheet-title">Set up an authenticator app</h2><p class="sand">Add TradeAPP in your authenticator app with this key, then enter the 6-digit code it shows.</p><p class="big num" style="letter-spacing:.1em">JBSW Y3DP EHPK 3PXP</p>
    <form data-form="mfa" novalidate>${field("6-digit code", "mfa-c", "", 'inputmode="numeric" maxlength="6" autocomplete="one-time-code"')}<p class="hint err" role="alert" data-err hidden></p><button class="btn primary block" type="submit">Turn on</button><button class="btn ghost block" type="button" data-act="close">Cancel</button></form><p class="hint">Prototype: any 6 digits work.</p>`),
  mfaoff: () => confirmSheet("Turn off the authenticator?", "Signing in will only need your password or passkey.", "Turn off", () => { S.mfa = false; save(); render(true); }, true),
  delete: () => sheet(`<h2 id="sheet-title" class="red">Delete your account</h2><p class="sand">This removes your sign-in and your dealership's access. Type DELETE to confirm.</p><form data-form="del" novalidate>${field("Type DELETE", "del-c", "", 'autocomplete="off"')}<p class="hint err" role="alert" data-err hidden></p><button class="btn danger block" type="submit">Delete my account</button><button class="btn ghost block" type="button" data-act="close">Cancel</button></form>`),
  reset: () => confirmSheet("Reset the sample data?", "Everything you've done in the prototype is cleared and the sample cars come back.", "Reset", () => { S = seed(); S.session = true; save(); go("home"); toast("Sample data reset"); }),
  signout: () => { S.session = false; save(); go("signin"); },
  faq: el => { const i = +el.dataset.v; ui.faq = ui.faq === i ? -1 : i; $("[data-faq]").innerHTML = faqList(FAQ.map((f, k) => [f, k]).filter(([[a, b]]) => !ui.faqQ.trim() || `${a} ${b}`.toLowerCase().includes(ui.faqQ.trim().toLowerCase()))); $(`[data-act=faq][data-v="${i}"]`)?.focus(); },
  feedagain: () => { S.feedback = null; save(); render(true); },
};
function readyLater(id) { setTimeout(() => { const r = S.reports.find(x => x.id === id); if (r && r.status !== "Ready") { r.status = "Ready"; save(); toast(`${r.type} is ready`); const [n] = location.hash.slice(1).split("/"); if (["vin", "car"].includes(n)) render(true); } }, 4000); }
S.reports.filter(r => r.status === "Preparing").forEach(r => readyLater(r.id));
function refreshSummary() { const s = $(".wz-sum"); if (!s) return; const tmp = document.createElement("div"); tmp.innerHTML = vSubmit(S.draft.step); s.replaceWith($(".wz-sum", tmp)); }

/* ================= forms ================= */
const FORM = {
  signin: f => { const e = $("#em").value.trim(), p = $("#pw").value; if (!/^\S+@\S+\.\S+$/.test(e)) return err(f, "Enter the email you sign in with."); if (!p) return err(f, "Enter your password."); S.since = S.lastSeen || TODAY.getTime() - 10 * H; S.lastSeen = TODAY.getTime(); S.session = true; save(); go(sinceList().length ? "since" : "home"); },
  request: f => { const v = id => $(id).value.trim(); $$(".input", f).forEach(i => i.classList.remove("bad"));
    const miss = [["#rq-f", "your first name"], ["#rq-s", "your surname"], ["#rq-d", "the dealership name"]].find(([id]) => !v(id)); if (miss) { $(miss[0]).parentElement.classList.add("bad"); return err(f, `Enter ${miss[1]}.`); }
    if (!/^\S+@\S+\.\S+$/.test(v("#rq-e"))) { $("#rq-e").parentElement.classList.add("bad"); return err(f, "Enter a work email like you@example.com."); }
    if (digits(v("#rq-m")).length !== 10) { $("#rq-m").parentElement.classList.add("bad"); return err(f, "Enter a 10-digit mobile number, like 082 000 0000."); }
    ui.requested = v("#rq-f"); render(); },
  forgot: f => { const e = $("#fg-e").value.trim(); if (!/^\S+@\S+\.\S+$/.test(e)) return err(f, "Enter the email you sign in with."); ui.forgot = e; render(); },
  wedge: () => { const v = $("#wedge-in").value.trim(); if (!v.startsWith("%MVL")) { $("[data-form=wedge] [data-err]").textContent = "That isn't a licence disc barcode. Scan the square barcode on the disc, or type the details."; $("#wedge-in").select(); return; } decodeThen("Disc read by the scanner"); },
  enter: () => { newDraft(false, { plate: $("#reg").value.trim().toUpperCase(), vin: $("#vin").value.trim().toUpperCase() }); go("submit/1"); },
  step: f => { const s = S.draft.step, N = isDesk() ? DSTEPS.length : STEPS.length, m = stepValid(s); if (m) return err(f, m);
    if (s < N) { if (ui.back5 && N === 5) { ui.back5 = false; go("submit/5"); } else go(`submit/${s + 1}`); return; }
    if (N === 5) for (let i = 1; i <= 4; i++) { const e = stepValid(i); if (e) return err(f, `${DSTEPS[i - 1]}: ${e}`); }
    submitDraft(); },
  cover: f => { const a = +digits($("#amt", f).value), id = f.dataset.id, c = S.queue.find(x => x.id === id), h = $("[data-amthint]", f);
    if (a < 10000) { h.className = "hint err"; h.textContent = "Enter your cover in rand, for example 305 000."; $("#amt", f).focus(); return; }
    if (a > c.retail * 1.3) { h.className = "hint err"; h.textContent = `That's well above retail (${rand(c.retail)}). Check the amount.`; return; }
    const doIt = () => { placeCover(id, a); closeSheet(); toast(`Cover of ${rand(a)} placed on the ${short(c)}`); if (location.hash.startsWith("#give")) { render(); } else render(true); };
    if (f.closest("[data-sheet]")) return doIt();
    confirmSheet(`Give cover of ${rand(a)}?`, `On the ${esc(c.name)} · ${esc(c.plate)}. Blind: the submitting dealer sees your number and your name; other dealers never do. It stays open until the dealer records the outcome.`, `Give cover · ${rand(a)}`, doIt); },
  buyin: f => { const c = mine(f.dataset.id); if (c.status === "done" && c.buyin) return; c.buyin = +digits(f.buyin.value) || null; save(); if (c.status === "done" && c.buyin) { render(true); return toast(`Buy-in saved and locked: ${rand(c.buyin)}`); } toast(c.buyin ? `Buy-in saved: ${rand(c.buyin)}` : "Buy-in cleared"); },
  gsearch: f => { const ch = $$("[data-act=gch][aria-pressed=true]", f).map(b => b.dataset.v), name = $("#gs-n", f).value.trim() || "My search";
    if ((S.searches || []).some(x => JSON.stringify(x.f) === JSON.stringify(ui.go || {}) && x.q === (ui.gq || ""))) return err(f, "This search is already saved");
    S.searches = [...(S.searches || []), { name, f: { ...(ui.go || {}) }, q: ui.gq || "", ch }]; save(); closeSheet(); render(true);
    toast(ch.length ? `Search saved. We'll ping you by ${ch.join(" and ")} when a matching car arrives.` : "Search saved without alerts."); },
  outcome: f => { const c = mine(f.dataset.id), b = $("#oc-b", f).value, a = +digits($("#oc-a", f).value);
    if (b === PICK) return err(f, "Choose who bought it."); if (a < 10000) return err(f, "Enter the agreed price.");
    const y = c.covers.find(v => buyerOpt(v) === b); c.outcome = { kind: "sold", to: y ? y.who : "a buyer outside TradeAPP", amt: a, at: TODAY.getTime() }; c.status = "done"; save(); closeSheet(); render(true); toast(y ? `Sold to ${y.who}` : "Deal recorded"); },
  nodeal: f => { const c = mine(f.dataset.id); c.outcome = { kind: "nodeal", reason: $("#nd-r").value, at: TODAY.getTime() }; c.status = "nodeal"; save(); closeSheet(); render(true); toast("No deal recorded"); },
  vin: f => { const v = $("#nv-vin").value.trim().toUpperCase(), mk = $("#nv-mk").value; if (!vinOk(v)) return err(f, "The VIN must be 17 characters, without I, O or Q."); if (mk === "Choose a make") return err(f, "Choose the make.");
    const id = `R-${1050 + S.reports.length}`; S.reports.unshift({ id, car: `${mk} · ${$("#nv-pl").value.trim().toUpperCase() || "no plate"}`, vin: v, type: ui.vinType, at: TODAY.getTime(), status: "Preparing" }); save(); readyLater(id); render(true); toast(`${ui.vinType} ordered`); },
  redeem: f => { const [n, p] = VOUCHERS.find(x => x[0] === ui.voucher) || []; if (!n) return; if (!/^\S+@\S+\.\S+$/.test(f.vemail.value.trim())) return err(f, "Enter the email to send the voucher to."); if (p > balance()) return err(f, "Not enough points for that voucher.");
    confirmSheet(`Redeem ${esc(n)}?`, `${sp(p)} points come off your balance. We email the voucher to ${esc(f.vemail.value.trim())} within one working day.`, `Redeem for ${sp(p)} pts`, () => { S.points.redemptions.unshift({ what: n, code: "", pts: p, at: TODAY.getTime(), status: "Request received" }); ui.voucher = null; save(); render(true); toast("Voucher requested"); }); },
  profile: f => { const k = f.dataset.k, fs = PSECS.find(x => x[0] === k)[2]; const vals = Object.fromEntries(fs.map(([n]) => [n, f[n].value.trim()]));
    if (k === "contact") { if (!vals.first || !vals.last) return err(f, "Enter your first name and surname."); if (!/^\S+@\S+\.\S+$/.test(vals.email)) return err(f, "Enter a valid email."); if (digits(vals.phone).length !== 10) return err(f, "Enter a 10-digit phone number."); }
    Object.assign(S.me, vals); ui.edit = null; save(); render(true); toast("Saved"); },
  pw: f => { const c = $("#pw-c").value, n = $("#pw-n").value, n2 = $("#pw-2").value; if (!c) return err(f, "Enter your current password."); if (n.length < 8 || !/\d/.test(n)) return err(f, "The new password needs at least 8 characters, with a number."); if (n !== n2) return err(f, "The new passwords don't match."); closeSheet(); toast("Password changed"); },
  mfa: f => { if (!/^\d{6}$/.test($("#mfa-c").value.trim())) return err(f, "Enter the 6-digit code from your app."); S.mfa = true; save(); closeSheet(); render(true); toast("Authenticator app turned on"); },
  del: f => { if ($("#del-c").value.trim() !== "DELETE") return err(f, "Type DELETE in capitals to confirm."); S = seed(); save(); closeSheet(); go("signin"); toast("Account deleted (prototype: sample data reset)"); },
  feedback: f => { const t = f.fb.value.trim(); if (t.length < 5) return err(f, "Tell us a little more, a sentence is plenty."); S.feedback = t; save(); render(true); },
};

/* ================= wiring ================= */
document.addEventListener("click", e => { const c = e.target.closest('a[href^="tel:"], a[href^="mailto:"], a[href*="wa.me/"]'); if (c) { e.preventDefault(); const h = c.getAttribute("href"); toast(`Prototype: this would ${h.startsWith("tel:") ? `call ${h.slice(4)}` : h.startsWith("mailto:") ? `email ${h.slice(7)}` : "open WhatsApp"}`); } }, true);
document.addEventListener("click", e => { const a = e.target.closest("[data-act]"); if (a && ACT[a.dataset.act]) { if (a.tagName === "BUTTON" || a.getAttribute("href") === "#profile" || a.getAttribute("href") === "#privacy") { if (a.dataset.act !== "stepnav") e.preventDefault(); } ACT[a.dataset.act](a, e); } });
document.addEventListener("submit", e => { const f = e.target.closest("[data-form]"); if (f && FORM[f.dataset.form]) { e.preventDefault(); err(f, ""); FORM[f.dataset.form](f, e); } });
document.addEventListener("input", e => {
  const el = e.target;
  if (el.matches("#vin,#s-vin") && /^I[A-Z0-9]{17}$/i.test(el.value.trim())) el.value = el.value.trim().slice(1);
  if (el.matches("[data-thousands]")) { const d = digits(el.value); el.value = d ? sp(+d) : ""; }
  if (el.dataset.bind && S.draft) { setPath(S.draft, el.dataset.bind, el.dataset.thousands !== undefined ? digits(el.value) : el.value); if (el.dataset.bind === "f.vin") el.value = el.value.toUpperCase(); save();
    if (el.matches("[data-total]")) { const t = $("[data-recon]"); if (t) t.textContent = rand(reconTotal()); } refreshSummary(); }
  const k = el.dataset.actIn;
  if (k === "vincheck") { const vin = $("#vin"); vin.value = vin.value.toUpperCase().replace(/\s/g, ""); const v = vin.value, bad = /[IOQ]/.test(v), reg = $("#reg").value.trim(), ok = (!v && reg.length >= 5) || (v.length === 17 && !bad);
    const h = $("[data-vinhint]"); h.className = "hint" + (bad || v.length > 17 ? " err" : ""); h.textContent = bad ? "VINs never use I, O or Q. Check for 1 and 0." : v.length ? `${v.length} of 17 characters` : "";$("[data-vingo]").disabled = !ok; }
  if (k === "pum" && S.draft && ui.panel) { const d = S.draft; d.damage = d.damage || {}; const x = d.damage[ui.panel] = d.damage[ui.panel] || { s: "", um: "" }; x.um = digits(el.value); save(); }
  if (el.id === "amt") { const cb = el.closest("form")?.querySelector("[data-coverbtn]"); if (cb) cb.textContent = +digits(el.value) ? `Give cover · ${rand(+digits(el.value))}` : "Give cover"; }
  if (el.id === "amt") { const g = el.closest("form")?.querySelector("[data-gauge]"); if (g) { const v = +digits(el.value) || 0, [mn, mx, lo, hi] = ["min", "max", "lo", "hi"].map(k => +g.dataset[k]), t = Math.max(0, Math.min(1, (v - mn) / (mx - mn)));
    $("[data-needle]", g).classList.add("live"); $("[data-needle]", g).style.transform = `rotate(${-90 + 180 * t}deg)`; $("[data-gamt]", g).textContent = rand(v); $("[data-gcap]", g).textContent = gaugeCap(v, lo, hi); } }
  if (k === "ocb") { const f = el.form, c = mine(f.dataset.id), y = c.covers.find(v => buyerOpt(v) === el.value), a = $("#oc-a", f);
    $("[data-ocnote]", f).textContent = y ? `Their cover was ${rand(y.amt)}, placed ${ago(y.at)}.` : el.value === OUTSIDE ? "Enter what they paid." : "Pick the dealer, or someone outside TradeAPP.";
    if (y) a.value = sp(y.amt); $("[data-ocsave]", f).textContent = y ? `Save: sold to ${y.who}` : "Save: deal done"; }
  if (k === "unseen" && S.draft) { S.draft.unseen = el.checked; save(); refreshSummary(); }
  if (k === "gopt") { ui.go = { ...(ui.go || {}), [el.dataset.k]: el.value }; render(true); }
  if (k === "vinq") { ui.vinQ = el.value; const pos = el.selectionStart; render(true); const i = $("[data-act-in=vinq]"); if (i) { i.focus(); i.setSelectionRange(pos, pos); } }
  if (k === "subq") { ui.subQ = el.value; const pos = el.selectionStart; render(true); const i = $("[data-act-in=subq]"); if (i) { i.focus(); i.setSelectionRange(pos, pos); } }
  if (k === "upper") el.value = el.value.toUpperCase().replace(/\s/g, "");
  if (k === "gq") { ui.gq = el.value; $("[data-gbody]").innerHTML = giveBody(); }
  if (k === "hq") { ui.hist.q = el.value; const q = el.value.trim().toLowerCase(); const hr = histRows().filter(r => tfOk(r.submitted) && (ui.hist.st === "all" || r.status === ui.hist.st) && (!q || `${r.id} ${r.name}`.toLowerCase().includes(q))); $("[data-hlist]").innerHTML = histList(hr); const ht = $("[data-htable]"); if (ht) ht.innerHTML = histTable(hr); }
  if (k === "faqq") { ui.faqQ = el.value; const q = el.value.trim().toLowerCase(); $("[data-faq]").innerHTML = faqList(FAQ.map((f, i) => [f, i]).filter(([[a, b]]) => !q || `${a} ${b}`.toLowerCase().includes(q))); }
});
document.addEventListener("change", e => {
  const el = e.target;
  if (el.matches("[data-file]") && el.files?.length) decodeThen("Photo chosen. Reading the disc…");
  if (el.dataset.bind && el.tagName === "SELECT" && S.draft) { setPath(S.draft, el.dataset.bind, el.value); if (el.dataset.bind === "f.make") S.draft.f.model = ""; save(); if (el.hasAttribute("data-rerender")) { render(true); $("#s-md")?.focus(); } else refreshSummary(); }
});
$("[data-veil]").addEventListener("click", closeSheet);
addEventListener("keydown", e => { if (e.key === "Escape") closeSheet(); });
$$("img[data-logo]").forEach(i => i.src = LOGO());
render();
