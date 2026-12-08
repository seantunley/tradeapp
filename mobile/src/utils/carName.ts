/**
 * A car's name as people read it (#529). The catalogue's model names carry their production years ("RANGER 2007 -
 * 2022", "HILUX 2016 ON") and its derivatives repeat the model ("JIMNY 1.5 GLX"), so "year make model derivative"
 * read "2021 SUZUKI JIMNY JIMNY 1.5 GLX". The stored names stay as they are: lookups need them (backend
 * core/car_name.py does the same for PDFs and messages).
 */

// A year range or "ON" at the end of a model name: "2007 - 2022", "2007 -", "(2007 - )", "2016 ON".
const YEAR_RANGE = /\s*\(?\s*\b(?:19|20)\d{2}\s*(?:-\s*(?:(?:19|20)\d{2})?|ON)\s*\)?\s*$/i;

/** The model without the catalogue's production years. */
export function modelLabel(model?: string | null): string {
  return (model ?? "").replace(YEAR_RANGE, "").trim();
}

/** Year, make, model and derivative, with the model left out when the derivative already starts with it. */
export function carName(year?: unknown, make?: string | null, model?: string | null, derivative?: string | null): string {
  const m = modelLabel(model);
  const d = (derivative ?? "").trim();
  const repeated = !!m && !!d && (d.toUpperCase() === m.toUpperCase() || d.toUpperCase().startsWith(`${m.toUpperCase()} `));
  return [year, make, repeated ? "" : m, d].filter(Boolean).join(" ");
}
