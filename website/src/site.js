// The made-up trade and Ava on the home page, the walk-through on Features, and small helpers. Nothing here sends or stores anything.
// If you talk to Ava, your browser turns the sound into text and this page only sees the text.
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
// Writes a price on a windscreen, left to right, like a marker.
const write = glass => still.matches || glass.animate({ clipPath: ["inset(-20% 100% -20% 0)", "inset(-20% 0 -20% 0)"] }, { duration: 700, easing: "cubic-bezier(.3, 0, .4, 1)" });
const arriving = new IntersectionObserver(seen => seen.forEach(({ isIntersecting, target }) => {
  if (!isIntersecting) return;
  arriving.unobserve(target);
  write(target);
}), { threshold: .8 });
$$(".glass").forEach(glass => arriving.observe(glass));

// A slider, the amount above it, and the price written on the car's windscreen.
const dial = (id, says, glass) => {
  const input = $(id), output = $("output", input.parentElement);
  const tell = () => {
    output.textContent = says(Number(input.value));
    input.setAttribute("aria-valuetext", output.textContent);
    if (glass) glass.textContent = output.textContent.replace("\u00a0", "");
  };
  input.addEventListener("input", tell);
  if (glass) input.addEventListener("change", () => write(glass));
  return Object.assign(input, { tell });
};

// The home page is one made-up trade on one screen: price the Hilux, look for a buyer, then see it all in one place.
// Scrolling moves it on, and so do its buttons, which are links to the same places.
const story = $(".story");
if (story) {
  const BEST = 467000, RIVAL = 450000; // Annelie's price, and what the dealer across the road offered
  const monthly = Number($("#price").dataset.monthly);
  const stage = $(".stage", story), beats = $$(".beat", story), marks = $$(".mark-at", story);
  const says = $("[data-says]"), question = says.textContent, offer = dial("#offer-range", rand, $(".hilux .glass"));
  const clock = $("[data-clock]"), down = $("[data-down]"), best = $("[data-best]"), hint = $("[data-hint]"), heard = $(".heard");
  const cars = dial("#cars-range", String), loss = dial("#loss-range", rand);
  const messages = $$(".chat > :not(h3):not(.heard), .boss"), prices = $$("[data-price]"), rows = $$(".covers i");
  const say = (name, first, rest) => { $("strong", $(name)).textContent = first; $("span", $(name)).textContent = rest; };
  let paid = Number(offer.value), highest = 0, now = 0, arrived = false;

  // What guessing costs in a month, next to what TradeApp costs.
  const sums = () => {
    const guess = cars.value * loss.value, more = guess - monthly, bars = $$(".bars i");
    $("[data-guess]").textContent = `${rand(guess)} a month`;
    [guess, monthly].forEach((cost, i) => { bars[i].style.width = `${100 * cost / Math.max(guess, monthly)}%`; });
    $("[data-sum]").textContent = more > 0 ? `On those numbers, every month without TradeApp costs you ${rand(more)}. That’s ${rand(more * 12)} a year.` : "On those numbers, TradeApp costs more than you’re losing. You’re good at this.";
  };
  [cars, loss].forEach(input => input.addEventListener("input", sums));
  sums();

  const standing = () => {
    const lost = paid - highest;
    down.textContent = !highest ? "No price yet" : lost > 0 ? `${rand(lost)} down` : lost ? `${rand(-lost)} up` : "Breaking even";
    best.textContent = highest ? `Best so far: ${rand(highest)}` : "Only questions";
  };
  const hear = price => { highest = Math.max(highest, price); standing(); };

  // The car is bought at this price, and the rest of the page follows from it.
  const sign = () => {
    paid = Math.max(offer.value, RIVAL);
    const lost = paid - BEST, months = Math.floor(lost / monthly);
    standing();
    say("[data-toll]", lost > 0 ? `That Hilux cost you ${rand(lost)} and seven hours.` : lost ? `You’re ${rand(-lost)} up, and seven hours down.` : "You broke even, and lost seven hours.",
      `You paid ${rand(paid)}. The best price was ${rand(BEST)}.`);
    say("[data-pays]", `TradeApp is ${rand(monthly)} a month.`, months < 1 ? "And you know the number before you sign." : `What you lost on that one car would’ve paid for ${months === 1 ? "a month" : `${months} months`}.`);
    if (lost > 0) { loss.value = lost; loss.tell(); sums(); }
  };
  offer.addEventListener("input", () => { says.textContent = question; });
  offer.addEventListener("change", sign);
  $(".strip a", beats[0]).addEventListener("click", event => {
    sign();
    if (offer.value >= RIVAL) return;
    event.preventDefault();
    says.textContent = `Too low. The dealer across the road offered ${rand(RIVAL)}, and your customer’s gone.`;
  });

  // The chats arrive in the order they were sent, and the clock runs with them.
  const time = message => $("time", message).textContent;
  messages.sort((a, b) => time(a).localeCompare(time(b)));
  const arrive = () => {
    if (arrived) return;
    arrived = true;
    messages.forEach((message, i) => setTimeout(() => {
      message.classList.add("in");
      clock.textContent = time(message);
      if (message.dataset.price && message.dataset.price != BEST) hear(Number(message.dataset.price));
    }, still.matches ? 0 : 250 + i * 230));
  };
  prices.forEach(price => price.addEventListener("click", () => {
    prices.forEach(other => other.classList.toggle("picked", other === price));
    if (price.dataset.price == BEST) {
      heard.hidden = false;
      hear(BEST);
      hint.textContent = `There it is: ${rand(BEST)}, sitting in a voice note.`;
    } else hint.textContent = `${rand(price.dataset.price)}? There’s a better one.`;
  }));

  // Every price flies out of its chat to its place in the app.
  const tidy = () => {
    const home = stage.getBoundingClientRect();
    prices.forEach((price, i) => {
      const row = rows[price.dataset.row], from = price.getBoundingClientRect(), to = row.getBoundingClientRect();
      if (still.matches || !to.width) return row.classList.add("in");
      const chip = Object.assign(document.createElement("b"), { className: "chip", textContent: rand(price.dataset.price) });
      stage.append(chip);
      const at = (box, x) => `translate(${box.left - home.left + x}px, ${box.top - home.top + box.height / 2 - chip.offsetHeight / 2}px)`;
      chip.animate([{ transform: at(from, 0) }, { transform: at(to, to.width - chip.offsetWidth) }], { duration: 900, delay: 100 + i * 130, easing: "cubic-bezier(.6, 0, .2, 1)", fill: "both" })
        .finished.then(() => { row.classList.toggle("in", now === 2); chip.remove(); });
    });
  };

  const show = beat => {
    if (beat === now) return;
    if (beat) { sign(); arrive(); }
    if (beat === 2) tidy(); else rows.forEach(row => row.classList.remove("in"));
    now = beat;
    beats.forEach((item, i) => item.classList.toggle("on", i === beat));
    stage.dataset.beat = beat;
  };
  const follow = () => {
    if (!story.classList.contains("live")) return;
    const at = scrollY / stage.offsetHeight;
    show(at < .55 ? 0 : at < 1.75 ? 1 : 2);
  };
  // It needs some height. On a phone held sideways, the three parts simply follow each other down the page.
  const tall = matchMedia("(min-height: 600px)");
  const place = () => {
    story.classList.toggle("live", tall.matches);
    if (tall.matches) story.append(...marks); else marks.forEach((mark, i) => beats[i + 1].prepend(mark));
    now = -1;
    follow();
    if (!tall.matches) [...messages, ...rows].forEach(item => item.classList.add("in"));
  };
  place();
  tall.addEventListener("change", place);
  addEventListener("scroll", follow, { passive: true });
  if (/^#(asking|get-cover)$/.test(location.hash)) $(location.hash).scrollIntoView({ behavior: "instant" });
  // Tabbing into a part that isn't showing brings it on.
  beats.forEach((item, i) => item.addEventListener("focusin", event => {
    if (i !== now && event.target.matches(":focus-visible")) scrollTo({ top: i && marks[i - 1].offsetTop - bar.offsetHeight });
  }));

  // Give cover: what your price leaves you with.
  const TRADE = 164000, RETAIL = 199900, give = dial("#give-range", rand, $(".swift .glass"));
  give.addEventListener("input", () => {
    const over = give.value - TRADE, left = RETAIL - give.value;
    $("[data-give]").textContent = left > 0 ? `That’s ${over ? `${rand(Math.abs(over))} ${over > 0 ? "above" : "below"}` : "exactly"} TransUnion trade, and it leaves you ${rand(left)} under retail to fix it up, sell it and make your money.`
      : "That’s more than it retails for. TradeApp shows you before you send it.";
  });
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
    total.textContent = rand([...marks.values()].reduce((sum, [, price]) => sum + price, 0));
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
  const SIDES = [["left", /left|link/], ["right", /right|regt|regs/]], ENDS = [["front", /front|voor/], ["rear", /rear|back|agter|emuva/]];
  const WRONG = [["Needs replacing", /replac|brok|crack|smash|phuk|gebreek|stukkend/], ["Dents", /dent|duik|\bding/], ["Scratches", /scratch|scrap|scuff|chip|klip|krap/], ["Resprayed", /spray|paint|spuit|verf/], ["", /no damage|nothing|perfect/]];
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
  const hear = words => {
    let panel = "", state, answers = [], ask = "Which panel, and what’s wrong with it?";
    for (const bit of words.toLowerCase().split(/[.;]\s|,\s|\s(?:and|en|then)\s/)) {
      const found = panelIn(bit), amount = Number(bit.match(/\d[\d ,]*/)?.[0].replace(/\D/g, ""));
      if (found.endsWith("?")) { panel = ""; ask = found; continue; }
      if (found && found !== panel) { panel = found; state = undefined; }
      state = match(WRONG, bit) ?? state;
      if (!panel) continue;
      if (state === undefined) { ask = `What’s wrong with the ${name(panel).toLowerCase()}?`; continue; }
      mark(panel, state, amount || undefined);
      answers = answers.filter(([done]) => done !== panel).concat([[panel, `${name(panel)}. ${state ? `${state}. ${rand(marks.get(panel)[1])}.` : "No damage."}`]]);
    }
    reply.textContent = answers.length ? `Got it. ${answers.map(([, answer]) => answer).join(" ")}` : ask;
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
  let ear = null;
  mic.addEventListener("click", () => {
    if (ear) return ear.stop();
    stop();
    ear = Object.assign(new Listen(), { lang: "en-ZA", interimResults: true });
    ear.onresult = ({ results }) => {
      told.value = [...results].map(([best]) => best.transcript).join("");
      if (results[results.length - 1].isFinal) hear(told.value);
    };
    ear.onerror = ({ error }) => { reply.textContent = error === "no-speech" ? "I didn’t hear anything. Try again, or type it." : "I can’t listen in this browser. Type it instead."; };
    ear.onend = () => { ear = null; mic.setAttribute("aria-pressed", false); };
    mic.setAttribute("aria-pressed", true);
    reply.textContent = "I’m listening. Which panel, and what’s wrong with it?";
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
