// The examples on the home page, plus small helpers. Nothing here sends or stores anything.
const $ = (selector, root = document) => root.querySelector(selector);
const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];
const rand = amount => "R\u00a0" + String(Math.round(amount)).replace(/\B(?=(\d{3})+$)/g, "\u00a0");
const still = matchMedia("(prefers-reduced-motion: reduce)").matches;
const wait = ms => new Promise(done => setTimeout(done, still ? 0 : ms));

// The bar is clear over the hero and solid once you scroll.
const bar = $("#bar");
if (document.documentElement.classList.contains("home")) {
  const place = () => bar.classList.toggle("top", scrollY < 24);
  place();
  addEventListener("scroll", place, { passive: true });
}
$$("#menu a").forEach(a => a.addEventListener("click", () => $("#menu").hidePopover()));

// Covers arrive on the Hilux, and any of them can be the buyer.
const covers = $("#covers");
if (covers) {
  const rows = $$("li", covers), count = $("[data-count]", covers), outcome = $("[data-outcome]", covers), reset = $("[data-reset]", covers);
  const asked = outcome.textContent;
  let finished = false;
  const finish = () => { finished = true; rows.forEach(row => row.classList.remove("wait")); count.textContent = rows.length; };
  if (!still) (async () => {
    rows.forEach(row => row.classList.add("wait"));
    count.textContent = 0;
    await wait(900);
    for (const [i, row] of rows.entries()) {
      if (finished) return;
      row.classList.remove("wait");
      count.textContent = i + 1;
      await wait(850);
    }
  })();
  covers.addEventListener("click", event => {
    const button = event.target.closest("li .btn");
    if (button) {
      finish();
      const sold = button.closest("li");
      rows.forEach(row => { row.classList.toggle("sold", row === sold); row.classList.toggle("closed", row !== sold); });
      covers.classList.add("done");
      outcome.textContent = `Deal done. Sold to ${$("strong", sold).textContent} for ${$(":scope > b", sold).textContent}. The other covers are closed.`;
      reset.hidden = false;
      reset.focus();
    } else if (event.target === reset) {
      rows.forEach(row => row.classList.remove("sold", "closed"));
      covers.classList.remove("done");
      outcome.textContent = asked;
      reset.hidden = true;
      $("li .btn", covers).focus();
    }
  });
}

// Scan the licence disc: the fields fill in. Then choose the days.
const loader = $("#loader");
if (loader) {
  const fields = $$("dl > div", loader), scan = $("[data-scan]", loader), until = $("[data-until]", loader), other = $(".other", loader);
  fields.forEach(field => field.classList.add("blank"));
  scan.addEventListener("click", async () => {
    scan.disabled = true;
    fields.forEach(field => field.classList.add("blank"));
    loader.classList.add("scanning");
    await wait(1000);
    for (const field of fields) { field.classList.remove("blank"); await wait(150); }
    loader.classList.remove("scanning");
    scan.disabled = false;
    scan.textContent = "Scan it again";
  });
  const date = new Intl.DateTimeFormat("en-ZA", { day: "numeric", month: "long", year: "numeric", timeZone: "Africa/Johannesburg" });
  const show = () => {
    const picked = $("[name=days]:checked", loader).value;
    other.hidden = picked !== "other";
    const days = Number(picked === "other" ? $("[data-other]", loader).value : picked);
    until.textContent = Number.isInteger(days) && days >= 1 && days <= 30
      ? `Open for covers until ${date.format(Date.now() + days * 86_400_000)}. The covers you get stay good after that.`
      : "Choose a whole number of days, from 1 to 30.";
  };
  $("fieldset", loader).addEventListener("input", show);
  show();
}

// Give cover: name a price against trade, place it or pass, and see the next car.
const bid = $("#bid");
if (bid) {
  const cars = $$("#deck figure"), amount = $("#amount"), slide = $("[data-slide]", bid), against = $("[data-against]", bid);
  const place = $("[data-place]", bid), pass = $("[data-pass]", bid), given = $(".given", bid);
  let at = 0, placed = false;
  const typed = () => Number(amount.value.replace(/\D/g, ""));
  const trade = () => Number(cars[at].dataset.trade);
  const measure = () => {
    const value = typed(), off = (value - trade()) / trade() * 100;
    against.className = !value ? "" : off < -5 ? "low" : off > 5 ? "high" : "near";
    against.textContent = !value ? "Type an amount, or slide."
      : value === trade() ? "The same as trade"
        : `${rand(Math.abs(value - trade()))} ${off < 0 ? "below" : "above"} trade (${Math.abs(off).toFixed(1)}%)`;
  };
  const put = value => { amount.value = value ? rand(value).slice(2) : ""; };
  const next = () => {
    cars[at].hidden = true;
    cars[at].classList.remove("in");
    at = (at + 1) % cars.length;
    cars[at].hidden = false;
    cars[at].classList.add("in");
    placed = false;
    amount.readOnly = slide.disabled = false;
    put(0);
    slide.value = 100;
    place.textContent = "Place cover";
    pass.hidden = false;
    measure();
  };
  amount.addEventListener("input", () => {
    put(typed());
    slide.value = typed() / trade() * 100;
    measure();
  });
  slide.addEventListener("input", () => { put(Math.round(trade() * slide.value / 100 / 500) * 500); measure(); });
  bid.addEventListener("submit", event => {
    event.preventDefault();
    if (placed) return next();
    if (!typed()) { against.className = "low"; against.textContent = "Enter your cover first."; amount.focus(); return; }
    placed = true;
    const line = document.createElement("li");
    line.append(cars[at].dataset.name, Object.assign(document.createElement("b"), { textContent: rand(typed()) }));
    $("ul", given).prepend(line);
    given.hidden = false;
    amount.readOnly = slide.disabled = true;
    pass.hidden = true;
    place.textContent = "Next car";
    against.className = "near";
    against.textContent = "Cover placed. The seller can now call or WhatsApp you.";
  });
  pass.addEventListener("click", next);
}

// Ava: hear a line of an inspection, or mark the panels yourself.
const inspect = $("#inspect");
if (inspect) {
  const list = $(".recon ul", inspect), total = $("[data-total]", inspect), pick = $("[data-panel-pick]", inspect), states = $$("[data-state]", $(".states", inspect));
  const cost = Object.fromEntries(states.map(button => [button.dataset.state, Number(button.dataset.cost)]));
  const marks = new Map([["front_bumper", "Resprayed"], ["right_rear_quarter", "Dents"]]);
  const draw = fresh => {
    for (const path of $$("[data-panel]", inspect)) {
      const state = marks.get(path.dataset.panel);
      if (state) path.dataset.state = state; else delete path.dataset.state;
      path.classList.toggle("picked", path.dataset.panel === pick.value);
    }
    states.forEach(button => button.setAttribute("aria-pressed", (marks.get(pick.value) ?? "") === button.dataset.state));
    list.replaceChildren(...[...marks].map(([panel, state]) => {
      const row = document.createElement("li");
      row.append(...[["span", $(`option[value="${panel}"]`, pick).textContent], ["i", state], ["b", rand(cost[state])]]
        .map(([tag, textContent]) => Object.assign(document.createElement(tag), { textContent })));
      if (panel === fresh) row.className = "new";
      return row;
    }));
    total.textContent = rand([...marks.values()].reduce((sum, state) => sum + cost[state], 0));
  };
  const mark = (panel, state) => {
    pick.value = panel;
    if (state) marks.set(panel, state); else marks.delete(panel);
    draw(state && panel);
  };
  $(".car", inspect).addEventListener("click", event => {
    const path = event.target.closest("[data-panel]");
    if (path) { pick.value = path.dataset.panel; draw(); }
  });
  pick.addEventListener("change", () => draw());
  $(".states", inspect).addEventListener("click", event => {
    const button = event.target.closest("[data-state]");
    if (button) mark(pick.value, button.dataset.state);
  });
  pick.value = "left_front_door";
  draw();

  const play = $("[data-play]"), label = $("span", play), talk = $(".talk"), lines = $$("li", talk);
  let sound = null;
  const stop = () => {
    sound?.pause();
    sound = null;
    talk.classList.remove("live");
    lines.forEach(line => line.classList.remove("now"));
    label.textContent = "Hear Ava work";
  };
  const speak = audio => new Promise(done => {
    audio.onended = audio.onpause = () => done();
    audio.onerror = () => setTimeout(done, 2000); // no sound: leave time to read the line
    audio.play().catch(() => setTimeout(done, 2000));
  });
  play.addEventListener("click", async () => {
    if (sound) return stop();
    mark("left_front_door", "");
    label.textContent = "Stop";
    talk.classList.add("live");
    for (const [i, file] of play.dataset.play.split(" ").entries()) {
      const audio = sound = new Audio(file);
      lines.forEach((line, n) => line.classList.toggle("now", n === i));
      if (i === 2) setTimeout(() => sound === audio && mark("left_front_door", "Scratches"), 900);
      await speak(audio);
      if (sound !== audio) return; // stopped
    }
    stop();
  });
}

// Where the car fits: the place on the list where the mileages around it disagree least.
const adverts = $("#adverts");
if (adverts) {
  const mine = $(".mine", adverts), others = $$("[data-km]", adverts), slide = $("[data-mileage]"), shown = $("[data-km]", slide.parentElement);
  const place = () => {
    const km = Number(slide.value);
    shown.textContent = rand(km).slice(2) + "\u00a0km";
    const wrong = at => others.filter((advert, i) => i < at ? advert.dataset.km < km : advert.dataset.km > km).length;
    let best = 0;
    for (let at = 1; at <= others.length; at++) if (wrong(at) < wrong(best)) best = at;
    const height = mine.offsetHeight, home = [...adverts.children].indexOf(mine);
    mine.style.transform = `translateY(${(best - home) * height}px)`;
    others.forEach((advert, i) => { advert.style.transform = `translateY(${(i + (i >= best) - i - (i >= home)) * height}px)`; });
  };
  slide.addEventListener("input", place);
  place();
}

// Trading desk: each dot is a cover against trade. "Show updates" brings in the new ones and puts the latest first.
const board = $("#board");
if (board) {
  const tone = off => off < -5 ? "low" : off > 5 ? "high" : "near";
  const list = $("ol", board), rows = $$("li[data-trade]", board), button = $("[data-updates]", board);
  const numbers = text => text.split(" ").filter(Boolean).map(Number);
  const fill = (row, fresh = []) => {
    const all = numbers(row.dataset.covers);
    const strip = Object.assign(document.createElement("span"), { className: "strip" });
    strip.setAttribute("role", "img");
    strip.setAttribute("aria-label", all.map(off => `${Math.abs(off)}% ${off < 0 ? "below" : "above"} trade`).join(", "));
    for (const off of all) {
      const dot = Object.assign(document.createElement("i"), { className: tone(off) + (fresh.includes(off) ? " new" : "") });
      dot.style.left = `${50 + off * 5}%`;
      strip.append(dot);
    }
    const cell = (className, textContent) => Object.assign(document.createElement("span"), { className, textContent });
    const top = Math.round(row.dataset.trade * (1 + Math.max(...all) / 100) / 500) * 500;
    const n = cell("n", all.length);
    n.dataset.word = all.length === 1 ? " cover" : " covers";
    row.replaceChildren($("strong", row), strip, n, cell("top", rand(top)), cell("when", row.dataset.was));
  };
  rows.forEach(row => fill(row));
  button.addEventListener("click", () => {
    for (const row of [...rows].reverse()) {
      const fresh = numbers(row.dataset.next);
      if (!fresh.length) continue;
      row.dataset.covers += " " + row.dataset.next;
      row.dataset.next = "";
      row.dataset.was = "just now";
      fill(row, fresh);
      row.classList.add("moved");
      list.append(row);
    }
    rows.filter(row => !row.classList.contains("moved")).forEach(row => list.append(row));
    button.textContent = "Up to date";
    button.disabled = true;
  });
}

// Support: search the guides and questions.
const find = $("[data-find]");
find?.addEventListener("input", () => {
  const words = find.value.toLowerCase().split(/\s+/).filter(Boolean);
  for (const topic of $$(".topic")) {
    for (const entry of $$("details", topic)) entry.hidden = !words.every(word => entry.textContent.toLowerCase().includes(word));
    topic.hidden = !$$("details", topic).some(entry => !entry.hidden);
  }
  $("[data-none]").hidden = $$(".topic").some(topic => !topic.hidden);
});

// Long pages: a list of their headings.
const contents = $("[data-contents]");
if (contents) for (const [i, heading] of $$(".text h2").entries()) {
  heading.id ||= `part-${i + 1}`;
  contents.append(Object.assign(document.createElement("a"), { href: `#${heading.id}`, textContent: heading.textContent }));
}
