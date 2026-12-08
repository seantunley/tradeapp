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

const startsWithWord = (text: string, word: string) =>
  !!word && (text.toUpperCase() === word.toUpperCase() || text.toUpperCase().startsWith(`${word.toUpperCase()} `));

/** The model without the catalogue's production years. A model naming two ("POLO PLAYA / POLO", "E CLASS / CLS") is
 *  the one the derivative names ("POLO 2.0 GTI" -> "POLO", the longest when several do); with no derivative, or one
 *  that names neither, both stay (#662). The same rules as the backend (core/car_name.py), checked on the same cases
 *  (backend/tests_docstore/fixtures/car_names.json). */
export function modelLabel(model?: string | null, derivative?: string | null): string {
  const m = (model ?? "").replace(YEAR_RANGE, "").replace(INNER_RANGE, "").replace(/\s{2,}/g, " ").trim();
  const d = (derivative ?? "").trim();
  if (m.includes("/") && d) {
    const named = m.split("/").map((p) => p.trim()).filter((p) => p && startsWithWord(d, p));
    if (named.length) return named.sort((a, b) => b.length - a.length)[0];
  }
  return m;
}

/** Year, make, model and derivative, with the model left out when the derivative already starts with it (and the
 *  make left off the derivative when it repeats it too: "ABARTH 124 1.4T SPIDER" under Abarth 124). */
export function carName(year?: unknown, make?: string | null, model?: string | null, derivative?: string | null): string {
  // Each said once (#529, #662: general rules, measured on every catalogue car; the same as core/car_name.py):
  // the make never repeated; a model naming two is the one the derivative names (neither: the derivative names the car);
  // the model left out when the derivative starts with it, and only its end not said twice when it starts with that.
  const mk = (make ?? "").trim();
  let d = (derivative ?? "").trim();
  let m = modelLabel(model);
  if (mk) {
    m = m.toUpperCase() === mk.toUpperCase() ? "" : startsWithWord(m, mk) ? m.slice(mk.length).trim() : m;
    if (startsWithWord(d, mk) && d.toUpperCase() !== mk.toUpperCase()) d = d.slice(mk.length).trim();
  }
  if (m.includes("/") && d) {
    const named = m.split("/").map((p) => p.trim()).filter((p) => p && startsWithWord(d, p));
    m = named.length ? named.sort((a, b) => b.length - a.length)[0] : "";
  }
  if (m && d) {
    if (startsWithWord(d, m)) m = "";
    else {
      const words = m.split(/\s+/);
      for (let k = words.length - 1; k >= 1; k--) {
        const end = words.slice(-k).join(" ");
        if (startsWithWord(d, end) && d.toUpperCase() !== end.toUpperCase()) { d = d.slice(end.length).trim(); break; }
      }
    }
  }
  return [year, mk, m, d].filter(Boolean).join(" ");
}
