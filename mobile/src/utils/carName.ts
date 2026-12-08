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

/** The model without the catalogue's production years. */
export function modelLabel(model?: string | null): string {
  return (model ?? "").replace(YEAR_RANGE, "").replace(INNER_RANGE, "").replace(/\s{2,}/g, " ").trim();
}

const startsWithWord = (text: string, word: string) =>
  !!word && (text.toUpperCase() === word.toUpperCase() || text.toUpperCase().startsWith(`${word.toUpperCase()} `));

/** Year, make, model and derivative, with the model left out when the derivative already starts with it (and the
 *  make left off the derivative when it repeats it too: "ABARTH 124 1.4T SPIDER" under Abarth 124). */
export function carName(year?: unknown, make?: string | null, model?: string | null, derivative?: string | null): string {
  const m = modelLabel(model);
  let d = (derivative ?? "").trim();
  if (make && startsWithWord(d, make) && startsWithWord(d.slice(make.length).trim(), m)) d = d.slice(make.length).trim();
  const repeated = !!m && !!d && (d.toUpperCase() === m.toUpperCase() || d.toUpperCase().startsWith(`${m.toUpperCase()} `));
  return [year, make, repeated ? "" : m, d].filter(Boolean).join(" ");
}

// probe (#667): an app-only change; never merged
