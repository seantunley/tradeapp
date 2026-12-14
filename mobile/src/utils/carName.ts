/**
 * A car's name as people read it (#529). The catalogue's model names carry their production years ("RANGER 2007 -
 * 2022", "HILUX 2016 ON") and its derivatives repeat the model ("JIMNY 1.5 GLX"), so "year make model derivative"
 * read "2021 SUZUKI JIMNY JIMNY 1.5 GLX". The stored names stay as they are: lookups need them (backend
 * core/car_name.py does the same for PDFs and messages).
 */

// A year range or "ON" at the end of a model name, as the catalogue writes them: "2007 - 2022", "2007 -",
// "(2007 - )", "2016 ON", "2000 - ON", "- 2021 ON" (BT-50 - 2021 ON).
// Also a full range inside the name: "E CLASS 2002 - ON / CLS", "DAILY 1995 - CURRENT".
const YEAR_RANGE = /\s*\(?\s*(?:-\s*)?\b(?:19|20)\d{2}\s*(?:-\s*(?:(?:19|20)\d{2}|ON\b)?|ON\b)\s*\)?\s*$/i;
const INNER_RANGE = /\s*\b(?:19|20)\d{2}\s*-\s*(?:(?:19|20)\d{2}|ON|CURRENT)\b/gi;
// A code in brackets in a model name, such as a generation: "X1 (F48)", "3 SERIES (G20)" (#705).
const CODE = /\([^()]*\)/g;
// A generation as the catalogue lists them: "4", "E90", "5E", "II"; "GT" only on its own ("5 SERIES E60 / GT"), as it
// ends a model's name too ("AMG GT").
const GEN = "(?:[A-Z]?\\d{1,4}[A-Z]?|I{1,3}|IV|VI{0,3})";
const GEN_END = new RegExp(`(?:\\s+${GEN})+$`, "i");
const GEN_ONLY = new RegExp(`^(?:GT|${GEN}(?:\\s+${GEN})*)$`, "i");
const ROMAN = /^(?:I{1,3}|IV|VI{1,3})$/i; // on its own in a list, the generation of the model before it
const BODY = ["CAB", "COUPE", "DOUBLE", "MINIBUS", "SEDAN", "SINGLE", "SUV"]; // in a list of models, but no model's name
const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** The model appears in the text as whole words (ASCII word edges, the same as core/car_name.py; any run of spaces). */
const namesInside = (text: string, model: string) => new RegExp(
  `(?:^|[^A-Za-z0-9_-])${model.split(/\s+/).map(escape).join("\\s+")}(?=$|[^A-Za-z0-9_-])`, "i",
).test(text);

const startsWithWord = (text: string, word: string) =>
  !!word && (text.toUpperCase() === word.toUpperCase() || text.toUpperCase().startsWith(`${word.toUpperCase()} `));

/** The model without the catalogue's production years. A model naming two ("POLO PLAYA / POLO", "500/695") is the
 *  one the derivative names ("POLO 2.0 GTI" -> "POLO", the longest when several do; a leading make on the derivative
 *  is read past); with no derivative, or one that names neither, both stay: ambiguous, kept whole (#662, #663 review). The same rules as the backend (core/car_name.py), checked on the same cases
 *  (backend/tests_docstore/fixtures/car_names.json). */
export function modelLabel(model?: string | null, derivative?: string | null, make?: string | null): string {
  const m = (model ?? "").replace(YEAR_RANGE, "").replace(INNER_RANGE, "").replace(/\s{2,}/g, " ").trim();
  let d = (derivative ?? "").trim();
  const mk = (make ?? "").trim();
  if (mk && startsWithWord(d, mk)) d = d.slice(mk.length).trim(); // "ABARTH 595 1.4T" under Abarth: "595 1.4T"
  if (m.includes("/") && d) {
    const named = m.split("/").map((p) => p.trim()).filter((p) => p && startsWithWord(d, p));
    if (named.length) return named.sort((a, b) => b.length - a.length)[0];
  }
  return m;
}

/** The text says this model name, or at least its first word ("A3 35 TFSI" for "A3 SPORTBACK"): enough not to say it again
 *  in the full name, not enough to say which model it is (saidAt). For one of several listed, a first word counts only with
 *  a number in it, or when the text has the other words too ("TAZZ 130 CARRI" for "TAZZ CARRI"): the M of "M40i" is no
 *  M COUPE, and the AMG of "AMG 63" no AMG GT (#1022 review). Letters and the number after them are read as one, however
 *  written ("MX-5" and "MX5"). */
function says(text: string, name: string, listed = false): boolean {
  const t = text.toUpperCase().replace(/([A-Z])[\s-]+([0-9])/g, "$1$2");
  const first = name.split(/\s+/)[0];
  const has = text.toUpperCase().split(/\s+/);
  const every = name.toUpperCase().split(/\s+/).every((w) => has.includes(w));
  return (!listed || every || /[0-9]/.test(first) ? [name, first] : [name]).map((w) => w.toUpperCase().replace(/[\s-]/g, "")).some((n) => {
    if (BODY.includes(n) || !/[A-Z]/.test(n)) return false;
    const after = n.length === 1 ? "[0-9]" : /[0-9]$/.test(n) ? "(?![A-Z0-9])" : "(?![A-Z])";
    return new RegExp(`(?:^|[^A-Z0-9])${escape(n)}${after}`).test(t);
  });
}

/** Where the text says this model's whole name, or -1. Spaces and hyphens don't matter ("MX-5" and "MX5", "LAND CRUISER"
 *  and "LANDCRUISER"). A class is also said by its letters and a number ("E 200" for E CLASS), and so is a model of one
 *  letter ("M30d" for M). Letters with one figure on them are another model: "iX3" is no iX (#1022 review). */
function saidAt(text: string, name: string): number {
  const found: number[] = [];
  for (const n of [name, name.replace(/\s+(?:CLASS|SERIES)$/i, "")]) {
    const words = n.toUpperCase().match(/[0-9]+|[^\s0-9-]+/g) ?? [];
    if (!/[A-Z]/.test(words.join("")) || words.every((w) => BODY.includes(w))) continue;
    const after = words.join("").length === 1 ? "[\\s-]*[0-9]" : /[0-9]$/.test(words[words.length - 1]) ? "(?![A-Z0-9])"
      : "(?![A-Z]|[0-9](?![0-9]))";
    const hit = new RegExp(`(^|[^A-Z0-9])${words.map(escape).join("[\\s-]*")}${after}`).exec(text.toUpperCase());
    if (hit) found.push(hit.index + hit[1].length);
  }
  return found.length ? Math.min(...found) : -1;
}

/** For a model that lists several (#1020), the same as core/car_name.py _pick: the model this car is, and whether the
 *  derivative says it itself. A list of one model's generations is that model ("GOLF 4 / 5 / 6": "GOLF"); of several, the
 *  one the derivative starts with ("500/695" and "695 1.4T": "695") or whose whole name it says first ("Z4 M40i": "Z4",
 *  never "M COUPE"). Otherwise the whole list, never guessed. */
function pick(m: string, d: string): { name: string; said: boolean } {
  const parts: string[] = [];
  for (const p of m.replace(CODE, " ").split(/\/|\bAND\b/i).map((x) => x.trim())) {
    // A generation of the model before it ("5" in "GOLF 4 / 5") is no model, even when the derivative starts with it.
    if (p && !ROMAN.test(p) && !(parts.length && GEN_ONLY.test(p) && GEN_END.test(parts[parts.length - 1]))) parts.push(p);
  }
  if (!parts.length) return { name: m, said: false };
  const starts = parts.filter((p) => startsWithWord(d, p)).sort((a, b) => b.length - a.length);
  if (starts.length) return { name: starts[0], said: true };
  const names = parts.map((p) => p.replace(GEN_END, ""));
  if (parts.length === 1) return { name: names[0], said: says(d, names[0]) };
  const said = [...parts, ...names].map((name) => ({ name, at: saidAt(d, name) })).filter((x) => x.at >= 0)
    .sort((a, b) => a.at - b.at || b.name.length - a.name.length); // the first said, the longest of those
  return said.length ? { name: said[0].name, said: true } : { name: m, said: names.some((n) => says(d, n, true)) };
}

/** The model on its own (a "Model" row, a heading), as carName says it: "GOLF" for "GOLF 4 / 5 / 6" (#1020). modelLabel
 *  stays as it is for the searches that use it. */
export function modelName(model?: string | null, derivative?: string | null, make?: string | null): string {
  const m = modelLabel(model);
  const mk = (make ?? "").trim();
  let d = (derivative ?? "").trim();
  if (mk && startsWithWord(d, mk)) d = d.slice(mk.length).trim();
  return m.includes("/") && d ? pick(m, d).name : m;
}

/** Year, make, model and derivative, with the model left out when the derivative already starts with it (and the
 *  make left off the derivative when it repeats it too: "ABARTH 124 1.4T SPIDER" under Abarth 124). */
export function carNameParts(year?: unknown, make?: string | null, model?: string | null, derivative?: string | null) {
  // Each said once (#529, #662: general rules, measured on every catalogue car; the same as core/car_name.py):
  // the make never repeated; a model naming two is the one the derivative names, a list of generations left out
  // (#1020; neither: kept whole, ambiguous);
  // the model left out when the derivative starts with it, and only its end not said twice when it starts with that.
  const mk = (make ?? "").trim();
  let d = (derivative ?? "").trim();
  let m = modelLabel(model);
  if (mk) {
    m = m.toUpperCase() === mk.toUpperCase() ? "" : startsWithWord(m, mk) ? m.slice(mk.length).trim() : m;
    if (startsWithWord(d, mk) && d.toUpperCase() !== mk.toUpperCase()) d = d.slice(mk.length).trim();
  }
  if (m.includes("/") && d) { // said once: a class or series stays ("E CLASS E 200"), as it does for any other car
    const { name, said } = pick(m, d);
    m = said && !/\b(?:CLASS|SERIES)$/i.test(name) ? "" : name;
  }
  const base = m.replace(CODE, " ").replace(/\s{2,}/g, " ").trim(); // the model without a code in brackets: "X1 (F48)" -> "X1"
  if (m && d) {
    if (startsWithWord(d, m)) m = "";
    else if (base !== m && startsWithWord(d, base)) { // a derivative that is only the model goes: "C-CLASS (W205)"
      d = d.slice(base.length).trim(); // "X1 (F48)" and "X1 SDRIVE18I": the model keeps its code, said once (#705)
    } else if (base === m && !m.includes("/") && m.length >= 2 && namesInside(d, m)) {
      // the derivative names the model inside it: "Q3" and "RS Q3 2.5 TFSI" -> "RS Q3 2.5 TFSI" (#705). Only a plain
      // model: one with a code in brackets ("Q3 (F3)") or two alternatives is kept whole, so nothing is lost (#706 review).
      m = "";
    } else if (!m.includes("/")) { // the end of a list is only its last model: nothing is left off the derivative for it
      const words = m.split(/\s+/);
      for (let k = words.length - 1; k >= 1; k--) {
        const end = words.slice(-k).join(" ");
        if (startsWithWord(d, end) && d.toUpperCase() !== end.toUpperCase()) { d = d.slice(end.length).trim(); break; }
      }
    }
  }
  if (mk && !m && d) { // nothing between them: the make's end isn't said twice ("Brandt BRV" and "BRV S 89", #705)
    const words = mk.split(/\s+/);
    for (let k = words.length - 1; k >= 1; k--) {
      const end = words.slice(-k).join(" ");
      if (startsWithWord(d, end) && d.toUpperCase() !== end.toUpperCase()) { d = d.slice(end.length).trim(); break; }
    }
  }
  return { yearAndMake: [year, mk].filter(Boolean).join(" "), modelAndDerivative: [m, d].filter(Boolean).join(" ") };
}

export function carName(year?: unknown, make?: string | null, model?: string | null, derivative?: string | null): string {
  const { yearAndMake, modelAndDerivative } = carNameParts(year, make, model, derivative);
  return [yearAndMake, modelAndDerivative].filter(Boolean).join(" ");
}
