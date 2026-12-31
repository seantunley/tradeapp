// Practice dictation stays separate from the opt-in preview call. Only an explicit call sends live audio.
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

const still = matchMedia("(prefers-reduced-motion: reduce)");
// Runs once, when this comes into view.
const once = (target, share, run) => new IntersectionObserver((seen, eye) => {
  if (!seen.some(({ isIntersecting }) => isIntersecting)) return;
  eye.disconnect();
  run();
}, { threshold: share }).observe(target);
// Writes a price on a windscreen, left to right, like a marker.
const write = glass => still.matches || glass.animate({ clipPath: ["inset(-20% 100% -20% 0)", "inset(-20% 0 -20% 0)"] }, { duration: 700, easing: "cubic-bezier(.3, 0, .4, 1)" });
$$(".glass").forEach(glass => once(glass, .8, () => write(glass)));

// A slider, the amount above it, and the price written on the car's windscreen.
const dial = (id, says, glass) => {
  const input = $(id), output = $("output", input.parentElement);
  input.addEventListener("input", () => {
    output.textContent = says(Number(input.value));
    input.setAttribute("aria-valuetext", output.textContent);
    if (glass) glass.textContent = output.textContent.replace("\u00a0", "");
  });
  if (glass) input.addEventListener("change", () => write(glass));
  return input;
};

// The home page is one made-up trade, told down the page. It reads the same without any of this.
const why = $("#why");
if (why) {
  // The Hilux goes dark once the chats are over it.
  new IntersectionObserver(seen => why.parentElement.classList.toggle("dim", seen.at(-1).isIntersecting), { rootMargin: "0px 0px -50% 0px" }).observe(why);

  const offer = dial("#offer-range", rand, $(".hilux .glass"));
  const clock = $("[data-clock]"), down = $("[data-down]"), best = $("[data-best]"), covers = $(".covers");
  const messages = $$(".chat > p, .boss", why);
  const time = message => $("time", message)?.textContent ?? "";
  messages.sort((a, b) => (time(a) || "24:00").localeCompare(time(b) || "24:00"));
  const highest = Math.max(...messages.map(message => Number(message.dataset.price || 0)));
  const monthly = Number($("#price").dataset.monthly);
  const compare = () => {
    const paid = Number(offer.value), gap = paid - highest;
    $("[data-paid]").textContent = rand(paid);
    down.textContent = gap ? rand(Math.abs(gap)) + (gap > 0 ? " down" : " up") : "Break even";
    down.classList.toggle("positive", gap <= 0);
    $("[data-gap]").textContent = gap ? rand(Math.abs(gap)) + (gap > 0 ? " over" : " under") + " the best cover." : "Your offer matches the best cover.";
    const months = Math.floor(gap / monthly);
    $("[data-months]").textContent = months > 0
      ? "That difference covers " + months + (months === 1 ? " month" : " months") + " of TradeApp."
      : "Compare your offer with the covers before you commit.";
  };
  offer.addEventListener("input", compare);
  compare();

  // Keep the result readable even if someone scrolls straight past the messages.
  const replay = $("[data-play-chats]");
  let timer;
  const finish = () => {
    clearInterval(timer);
    timer = null;
    why.classList.remove("live");
    clock.textContent = "16:20";
    best.textContent = "The best price was " + rand(highest) + ", in a voice note";
    replay.textContent = "Replay messages";
  };
  const play = () => {
    if (still.matches || timer) return;
    why.classList.add("live");
    replay.textContent = "Show all messages";
    messages.forEach(message => message.classList.remove("in"));
    const visible = messages.filter(message => message.getClientRects().length);
    if (!visible.length) return finish();
    clock.textContent = "09:12";
    best.textContent = "Checking the dealer replies…";
    let i = 0;
    timer = setInterval(() => {
      const message = visible[i++];
      message.classList.add("in");
      clock.textContent = time(message) || clock.textContent;
      if (i === visible.length) finish();
    }, 3400 / visible.length);
  };
  replay.hidden = still.matches;
  replay.addEventListener("click", () => {
    if (timer) return finish();
    $(".chats").scrollIntoView({ block: "center" });
    play();
  });
  still.addEventListener("change", () => { finish(); replay.hidden = still.matches; });
  once($(".chats"), .25, play);
  // The same four prices come into the app, one after the other.
  if (!still.matches) {
    covers.classList.add("wait");
    once(covers, .5, () => covers.classList.remove("wait"));
  }

  // What guessing costs in a month, next to what TradeApp costs.
  const cars = dial("#cars-range", String), loss = dial("#loss-range", rand);
  const sums = () => {
    const guess = cars.value * loss.value, more = guess - monthly, bars = $$(".bars i");
    $("[data-guess]").textContent = `${rand(guess)} a month`;
    [guess, monthly].forEach((cost, i) => { bars[i].style.width = `${100 * cost / Math.max(guess, monthly)}%`; });
    $("[data-sum]").textContent = more ? "That’s " + rand(Math.abs(more)) + (more > 0 ? " more" : " less") + " than the subscription." : "That matches the subscription.";
  };
  [cars, loss].forEach(input => input.addEventListener("input", sums));
  sums();

  // Give cover: what your price leaves you with.
  const TRADE = 164000, RETAIL = 199900, give = dial("#give-range", rand, $(".swift .glass"));
  give.addEventListener("input", () => {
    const over = give.value - TRADE, left = RETAIL - give.value;
    $("[data-give]").textContent = left > 0 ? `That’s ${over ? `${rand(Math.abs(over))} ${over > 0 ? "above" : "below"}` : "exactly"} TransUnion trade, and it leaves you ${rand(left)} under retail to fix it up, sell it and make your money.`
      : "That’s more than it retails for. TradeApp shows you before you send it.";
  });
}

// A visitor can progress each example independently. No offers leave this page.
const board = $(".board");
if (board) {
  const dealers = ["Jacaranda Auto", "Highveld Auto", "Bushveld Auto", "Coastline Auto"];
  const cars = [
    ["2023 Toyota Hilux Raider", [448000, 452000, 459500, 467000]],
    ["2023 Suzuki Swift 1.2 GL", [163000, 168000, 165500, 167000]],
    ["2021 Volkswagen Polo", [201000, 197500, 206000, 202000]],
  ].map(([name, bids]) => ({ name, bids, count: 2, sold: false }));
  const buttons = $$(".stock button", board);
  const next = $("[data-next]", board);
  let active = 0;
  const render = () => {
    const car = cars[active];
    const offers = car.bids.map((amount, i) => ({ amount: i < car.count ? amount : 0, dealer: dealers[i] }));
    offers.sort((a, b) => b.amount - a.amount);
    $("h4", board).textContent = car.name;
    $("ol", board).replaceChildren(...offers.map(({ amount, dealer }) => {
      const row = document.createElement("li");
      if (!amount) row.className = "pending";
      if (car.sold === dealer) row.className = "chosen";
      const price = amount ? rand(amount) : car.sold ? "Closed" : "Awaiting price";
      row.append(Object.assign(document.createElement("span"), { textContent: dealer }),
        Object.assign(document.createElement("b"), { textContent: price }));
      if (amount && !car.sold) {
        const sell = document.createElement("button");
        sell.type = "button";
        sell.textContent = "Sell to";
        sell.setAttribute("aria-label", "Sell to " + dealer + " for " + price);
        sell.addEventListener("click", () => {
          car.sold = dealer;
          render();
          next.focus();
        });
        row.append(sell);
      }
      return row;
    }));
    $("[data-status]", board).textContent = car.sold ? `Sold to ${car.sold}.` : `Highest cover from ${offers[0].dealer}.`;
    buttons.forEach((button, i) => button.setAttribute("aria-pressed", i === active));
    $("small", buttons[active]).textContent = car.sold ? "Sold" : "Open";
    next.textContent = car.sold || car.count === car.bids.length ? "Start again" : "Next cover";
  };
  buttons.forEach((button, i) => button.addEventListener("click", () => { active = i; render(); }));
  next.addEventListener("click", () => {
    const car = cars[active];
    car.count = car.sold || car.count === car.bids.length ? 1 : car.count + 1;
    car.sold = false;
    render();
  });
  $(".stock", board).hidden = $(".actions", board).hidden = false;
  render();
}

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
  show("get-1");
}

// Ava: hear a line of an inspection, or mark the panels yourself.
const inspect = $("#inspect");
if (inspect) {
  const list = $(".recon ul", inspect), total = $("[data-total]", inspect), pick = $("[data-panel-pick]", inspect), states = $$("[data-state]", $(".states", inspect));
  const cost = Object.fromEntries(states.map(button => [button.dataset.state, Number(button.dataset.cost)]));
  const marks = new Map([["front_bumper", ["Resprayed", 1450]], ["right_rear_quarter", ["Dents", 2100]]]);
  const name = panel => $(`option[value="${panel}"]`, pick).textContent;
  const draw = fresh => {
    for (const path of $$("[data-panel]", inspect)) {
      const state = marks.get(path.dataset.panel)?.[0];
      if (state) path.dataset.state = state; else delete path.dataset.state;
      path.classList.toggle("picked", path.dataset.panel === pick.value);
    }
    states.forEach(button => button.setAttribute("aria-pressed", (marks.get(pick.value)?.[0] ?? "") === button.dataset.state));
    list.replaceChildren(...[...marks].map(([panel, [state, price]]) => {
      const row = document.createElement("li");
      row.append(...[["span", name(panel)], ["i", state], ["b", rand(price)]]
        .map(([tag, textContent]) => Object.assign(document.createElement(tag), { textContent })));
      if (panel === fresh) row.className = "new";
      return row;
    }));
    const repairs = [...marks.values()].reduce((sum, [, price]) => sum + price, 0);
    total.textContent = rand(repairs);
    $("[data-net]", inspect).textContent = repairs > 467000 ? "Over budget" : rand(467000 - repairs);
  };
  const mark = (panel, state, price = cost[state]) => {
    pick.value = panel;
    if (state) marks.set(panel, [state, price]); else marks.delete(panel);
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

  // Tell her in a sentence. This page only knows a few words of English, Afrikaans and isiZulu.
  const tell = $(".tell", inspect), told = $("input", tell), reply = $(".reply", tell), mic = $(".mic", tell);
  // <words> check.mjs runs this part by itself.
  const SIDES = [["left", /left|link/], ["right", /right|regt|regs/]], ENDS = [["front", /front|voor/], ["rear", /rear|back|agter|emuva/]];
  const WRONG = [["Needs replacing", /replac|brok|crack|smash|phuk|gebreek|stukkend/], ["Dents", /dent|duik|\bding/], ["Scratches", /scratch|scrap|scuff|chip|klip|krap/], ["Resprayed", /spray|paint|spuit|verf/], ["", /none|nothing|niks|perfect/]];
  const match = (list, words) => list.find(([, sign]) => sign.test(words))?.[0];
  const panelIn = words => {
    const side = match(SIDES, words), end = match(ENDS, words);
    if (/bonnet|enjinkap/.test(words)) return "bonnet";
    if (/roof|\bdak/.test(words)) return "roof";
    if (/\bboot|\bbak\b|tailgate/.test(words)) return "boot";
    if (/bumper|buffer|bhampa/.test(words)) return end ? `${end}_bumper` : "Front or rear bumper?";
    if (/quarter|fender|wing|modder/.test(words)) return !side ? "Left or right?" : /quarter/.test(words) || end === "rear" ? `${side}_rear_quarter` : `${side}_front_fender`;
    if (/door|deur/.test(words)) return side && end ? `${side}_${end}_door` : "Which door? Left or right, front or rear?";
    return "";
  };
  // "No dents" is no damage, and "no scratches but a dent" is a dent.
  const undo = words => words.replace(/(?:\b(?:no|not|nothing|without|geen|nie|niks)|n[’']t)\b(.*?)(?=\b(?:but|just|only|maar|net)\b|$)/g,
    (all, rest) => match(WRONG, rest) || /damage|skade|issue|problem|fout/.test(rest) ? "none " : all);
  // The price is the first number of 100 or more, so "2 dents, 4.5k" is R 4 500.
  const priceIn = words => {
    for (const [, digits, k] of words.matchAll(/(\d[\d\s,]*(?:\.\d+)?) ?(k\b|thousand|duisend)?/g)) {
      const price = digits.trim().replace(/,(?=\d\d?$)/, ".").replace(/[\s,]/g, "") * (k ? 1000 : 1);
      if (price >= 100) return Math.round(price);
    }
  };
  const understand = words => {
    let panel = "", state, price, ask = "Which panel, and what’s wrong with it?";
    const found = new Map(), said = words.toLowerCase().replace(/\b(no|without|geen)( \S+) (?:and|en)(?= (?:dents|scratches|cracks|chips|damage|duike|krapmerke)\b)/g, "$1$2 or");
    for (const bit of said.split(/[.;]\s|,\s|\s(?:and|en|then)\s/)) {
      const at = panelIn(bit), wrong = match(WRONG, undo(bit));
      if (at.endsWith("?")) { panel = ""; ask = at; continue; }
      if (at && at !== panel) { panel = at; state = price = undefined; }
      state = wrong || (state ?? wrong); // "dented, not broken" stays dented
      price = priceIn(bit) ?? price;
      if (!panel) continue;
      if (state === undefined) ask = `What’s wrong with the ${name(panel).toLowerCase()}?`;
      else found.set(panel, [state, price]);
    }
    return { found, ask };
  };
  // </words>
  const hear = words => {
    const { found, ask } = understand(words);
    for (const [panel, [state, price]] of found) mark(panel, state, price);
    reply.textContent = found.size ? `Got it. ${[...found].map(([panel, [state]]) => `${name(panel)}. ${state ? `${state}. ${rand(marks.get(panel)[1])}.` : "No damage."}`).join(" ")}` : ask;
  };
  tell.addEventListener("submit", event => {
    event.preventDefault();
    hear(told.value);
    told.select();
  });
  $(".say", tell).addEventListener("click", event => {
    const line = event.target.closest("button")?.textContent;
    if (line) hear(told.value = line);
  });
  const Listen = window.SpeechRecognition ?? window.webkitSpeechRecognition;
  mic.hidden = !Listen;
  const LISTENING = "I’m listening. Which panel, and what’s wrong with it?", SILENCE = "I didn’t hear anything. Try again, or type it.";
  const TROUBLE = { "no-speech": SILENCE, "not-allowed": "The microphone is blocked. Allow it for this site in your browser, or type it instead.", "audio-capture": "I can’t find a microphone. Type it instead." };
  let ear = null;
  mic.addEventListener("click", () => {
    if (ear) return ear.stop();
    stop();
    let heard = false;
    ear = Object.assign(new Listen(), { lang: "en-ZA", interimResults: true });
    ear.onresult = ({ results }) => {
      heard = true;
      told.value = [...results].map(([best]) => best.transcript).join("");
      if (results[results.length - 1].isFinal) hear(told.value);
    };
    ear.onerror = ({ error }) => { reply.textContent = TROUBLE[error] ?? "I can’t listen in this browser. Type it instead."; };
    ear.onend = () => {
      ear = null;
      mic.setAttribute("aria-pressed", false);
      if (reply.textContent !== LISTENING) return;
      if (heard) hear(told.value); else reply.textContent = SILENCE;
    };
    mic.setAttribute("aria-pressed", true);
    reply.textContent = LISTENING;
    ear.start();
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
    label.textContent = "Hear a sample";
  };
  const live = $("#ava-live");
  let closeVoice;
  const releaseVoice = () => {
    closeVoice?.();
    closeVoice = null;
    $("[data-controls]", live).replaceChildren();
  };
  if (live) {
    const trigger = $("[data-live-ava]");
    const controls = $("[data-controls]", live);
    trigger.addEventListener("click", async () => {
      stop();
      ear?.abort();
      releaseVoice();
      const panel = $("template", live).content.cloneNode(true);
      const status = $("[role=status]", panel);
      controls.replaceChildren(panel);
      live.showModal();
      live.scrollTop = 0;
      try {
        const { mountAva } = await import(live.dataset.client);
        if (live.open && controls.contains(status)) closeVoice = mountAva(live, live.dataset.service);
      } catch {
        status.textContent = "Ava couldn’t connect. Close this panel and try the sample.";
      }
    });
    $("[data-dismiss]", live).addEventListener("click", () => { releaseVoice(); live.close(); });
    live.addEventListener("cancel", releaseVoice);
    live.addEventListener("close", () => {
      if (live.open) return;
      releaseVoice();
      trigger.focus({ preventScroll: true });
    });
  }
  window.addEventListener("pagehide", () => {
    stop();
    ear?.abort();
    if (live?.open) { releaseVoice(); live.close(); }
  });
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
