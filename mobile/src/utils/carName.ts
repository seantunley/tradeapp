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

/** The model appears in the text as whole words (ASCII word edges, the same as core/car_name.py; any run of spaces). */
const namesInside = (text: string, model: string) => new RegExp(
  `(?:^|[^A-Za-z0-9_-])${model.split(/\s+/).map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("\\s+")}(?=$|[^A-Za-z0-9_-])`, "i",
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

/** Year, make, model and derivative, with the model left out when the derivative already starts with it (and the
 *  make left off the derivative when it repeats it too: "ABARTH 124 1.4T SPIDER" under Abarth 124). */
export function carNameParts(year?: unknown, make?: string | null, model?: string | null, derivative?: string | null) {
  // Each said once (#529, #662: general rules, measured on every catalogue car; the same as core/car_name.py):
  // the make never repeated; a model naming two is the one the derivative names (neither: kept whole, ambiguous);
  // the model left out when the derivative starts with it, and only its end not said twice when it starts with that.
  const mk = (make ?? "").trim();
  let d = (derivative ?? "").trim();
  let m = modelLabel(model);
  if (mk) {
    m = m.toUpperCase() === mk.toUpperCase() ? "" : startsWithWord(m, mk) ? m.slice(mk.length).trim() : m;
    if (startsWithWord(d, mk) && d.toUpperCase() !== mk.toUpperCase()) d = d.slice(mk.length).trim();
  }
  if (m.includes("/") && d) m = modelLabel(m, d);
  const base = m.replace(CODE, " ").replace(/\s{2,}/g, " ").trim(); // the model without a code in brackets: "X1 (F48)" -> "X1"
  if (m && d) {
    if (startsWithWord(d, m)) m = "";
    else if (base !== m && startsWithWord(d, base)) { // a derivative that is only the model goes: "C-CLASS (W205)"
      d = d.slice(base.length).trim(); // "X1 (F48)" and "X1 SDRIVE18I": the model keeps its code, said once (#705)
    } else if (base === m && !m.includes("/") && m.length >= 2 && namesInside(d, m)) {
      // the derivative names the model inside it: "Q3" and "RS Q3 2.5 TFSI" -> "RS Q3 2.5 TFSI" (#705). Only a plain
      // model: one with a code in brackets ("Q3 (F3)") or two alternatives is kept whole, so nothing is lost (#706 review).
      m = "";
    } else {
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
