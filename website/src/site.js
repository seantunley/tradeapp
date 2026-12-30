// The walk-through and Ava on the home page, plus small helpers. Nothing here sends or stores anything.
const $ = (selector, root = document) => root.querySelector(selector);
const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];
const rand = amount => "R\u00a0" + String(Math.round(amount)).replace(/\B(?=(\d{3})+$)/g, "\u00a0");

// The bar is clear over the hero and solid once you scroll.
const bar = $("#bar");
if (document.documentElement.classList.contains("home")) {
  const place = () => bar.classList.toggle("top", scrollY < 24);
  place();
  addEventListener("scroll", place, { passive: true });
}
$$("#menu a").forEach(a => a.addEventListener("click", () => $("#menu").hidePopover()));

// The walk-through: TradeApp's own screens, moved on by tapping the same buttons a dealer would.
const tour = $("#tour");
if (tour) {
  const spot = (to, label, left, top, width, height) => ({ to, label, box: { left, top, width, height } });
  const buyers = [["Annelie van Wyk", 32.38], ["Lerato Dlamini", 40.55], ["Kagiso Molefe", 48.73], ["Sipho Ndlovu", 56.91]];
  const choose = buyers.map(([name, top], i) => spot(`get-5-${i}`, `Choose ${name}`, 5.64, top, 88.72, 7.23));
  const chosen = i => [spot(`get-6-${i}`, `Save: sold to ${buyers[i][0]}`, 5.64, 83.41, 88.72, 6.16), ...choose.filter((_, n) => n !== i)];
  const sheet = i => `Close the trade, with ${buyers[i][0]} chosen as the buyer`, sold = i => `Deal done. Sold to ${buyers[i][0]}, and the other three covers are closed`;
  // name: [step, file, what it shows, ...the places to tap]
  const screens = {
    "get-1": [0, "/assets/get-1.webp", "The Get cover page, with a button to scan the licence disc", spot("get-2", "Scan licence disc", 7.95, 14.81, 84.1, 6.4)],
    "get-2": [1, "/assets/get-2.webp", "Licence disc read. The registration, VIN, engine number and expiry are filled in", { to: "get-3", label: "Go to the end of the form" }],
    "get-3": [2, "/assets/get-3.webp", "Open for covers for 14 days, and a button to submit the car", spot("get-4", "Submit for cover", 51.47, 84.12, 44.42, 6.16)],
    "get-4": [3, "/assets/get-4.webp", "Four covers received: R 467 000, R 459 500, R 452 000 and R 448 000", spot("get-5", "Deal done", 25, 91.59, 25, 8.41)],
    "get-5": [4, "/assets/get-5.webp", "Close the trade. Who bought it?", ...choose],
    "get-5-0": [4, "/assets/get-5-0.webp", sheet(0), ...chosen(0)],
    "get-5-1": [4, "/assets/get-5-1.webp", sheet(1), ...chosen(1)],
    "get-5-2": [4, "/assets/get-5-2.webp", sheet(2), ...chosen(2)],
    "get-5-3": [4, "/assets/get-5-3.webp", sheet(3), ...chosen(3)],
    "get-6-0": [5, "/assets/get-6-0.webp", sold(0)],
    "get-6-1": [5, "/assets/get-6-1.webp", sold(1)],
    "get-6-2": [5, "/assets/get-6-2.webp", sold(2)],
    "get-6-3": [5, "/assets/get-6-3.webp", sold(3)],
    "give-1": [0, "/assets/give-1.webp", "A Suzuki Swift waiting for cover, trade R 164 000", spot("give-2", "Place cover", 45.32, 79.17, 50.57, 5.69)],
    "give-2": [1, "/assets/give-2.webp", "Your cover, R 168 000. That is R 4 000 above trade", spot("give-3", "Review cover", 7.95, 84.36, 84.1, 5.69)],
    "give-3": [2, "/assets/give-3.webp", "Review your cover of R 168 000", spot("give-4", "Confirm cover", 5.64, 91, 88.72, 6.16)],
    "give-4": [3, "/assets/give-4.webp", "Cover given. You covered R 168 000"],
  };
  const stage = $(".screen", tour), lists = $$(".steps", tour), flows = $$("[data-flow]", tour), where = $("[data-where]", tour), back = $("[data-back]", tour), on = $("[data-on]", tour);
  const flowOf = name => name.split("-")[0];
  let at = "", buyer = 1;
  const firstOf = (flow, step) => `${flow}-${step + 1}` + (flow === "get" && step === 5 ? `-${buyer}` : "");
  const show = async name => {
    const from = at, [step, file, alt, ...spots] = screens[name], flow = flowOf(name);
    if (name === from) return;
    at = name;
    if (/^get-5-/.test(name)) buyer = Number(name.slice(-1));
    const list = lists.find(item => item.dataset.steps === flow), last = step === list.children.length - 1;
    lists.forEach(item => { item.hidden = item !== list; });
    flows.forEach(button => button.setAttribute("aria-pressed", button.dataset.flow === flow));
    [...list.children].forEach((item, i) => {
      item.classList.toggle("now", i === step);
      if (i === step) item.setAttribute("aria-current", "step"); else item.removeAttribute("aria-current");
    });
    where.textContent = `${step + 1} of ${list.children.length}`;
    back.disabled = step === 0;
    on.disabled = name === "get-5";
    on.textContent = name === "get-5" ? "Pick a dealer" : !last ? "Next" : flow === "get" ? "Now give cover" : "Start again";
    const held = stage.contains(document.activeElement);
    const picture = Object.assign(new Image(720, 1558), { src: file, alt });
    await picture.decode().catch(() => {});
    if (at !== name) return; // tapped on again while it loaded
    const before = from && screens[from];
    if (before && flow === flowOf(from) && step !== before[0]) picture.className = step > before[0] && !/^(get-5|give-3)/.test(name) ? "push" : "fade";
    const under = $("img:last-of-type", stage);
    under.className = "";
    under.alt = "";
    stage.replaceChildren(under, picture, ...spots.map(({ to, label, box }, i) => {
      const button = Object.assign(document.createElement("button"), { type: "button", className: "spot" + (!box ? " whole" : name === "get-5" ? " pick" : i ? " also" : "") });
      button.setAttribute("aria-label", label);
      for (const side in box) button.style[side] = `${box[side]}%`;
      button.addEventListener("click", () => show(to));
      return button;
    }));
    if (held) ($(".spot", stage) ?? on).focus({ preventScroll: true });
    if (from && spots[0]) new Image().src = screens[spots[0].to][1]; // the next one is ready before it's asked for
  };
  tour.classList.add("live");
  for (const part of [$(".flows", tour), $(".pager", tour)]) part.hidden = false;
  for (const list of lists) [...list.children].forEach((item, i) => {
    const title = $("strong", item), button = Object.assign(document.createElement("button"), { type: "button" });
    title.replaceWith(button);
    button.append(title);
    button.addEventListener("click", () => show(firstOf(list.dataset.steps, i)));
  });
  flows.forEach(button => button.addEventListener("click", () => show(firstOf(button.dataset.flow, 0))));
  back.addEventListener("click", () => show(firstOf(flowOf(at), screens[at][0] - 1)));
  on.addEventListener("click", () => show(screens[at][3]?.to ?? (flowOf(at) === "get" ? "give-1" : "get-1")));
  // The links to Get cover and Give cover open that half.
  addEventListener("click", event => {
    const half = event.target.closest?.("a")?.hash.match(/^#(get|give)-cover$/)?.[1];
    if (half) show(firstOf(half, 0));
  });
  show(location.hash === "#give-cover" ? "give-1" : "get-1");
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
