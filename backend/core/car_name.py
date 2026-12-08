"""A car's name as people read it (#529). The catalogue's model names carry their production years ("RANGER 2007 -
2022", "HILUX 2016 ON") and its derivatives repeat the model ("JIMNY 1.5 GLX"), so "year make model derivative" read
"2021 SUZUKI JIMNY JIMNY 1.5 GLX". The stored names stay as they are: lookups need them. The app does the same
(mobile/src/utils/carName.ts)."""
from __future__ import annotations

import re
from typing import Any, Optional

# A year range or "ON" at the end of a model name, as the catalogue writes them: "2007 - 2022", "2007 -",
# "(2007 - )", "2016 ON", "2000 - ON", "- 2021 ON" (BT-50 - 2021 ON).
# Also a full range inside the name: "E CLASS 2002 - ON / CLS", "DAILY 1995 - CURRENT".
_YEAR_RANGE = re.compile(r"\s*\(?\s*(?:-\s*)?\b(?:19|20)\d{2}\s*(?:-\s*(?:(?:19|20)\d{2}|ON\b)?|ON\b)\s*\)?\s*$", re.I)
_INNER_RANGE = re.compile(r"\s*\b(?:19|20)\d{2}\s*-\s*(?:(?:19|20)\d{2}|ON|CURRENT)\b", re.I)


def model_label(model: Optional[str], derivative: Optional[str] = None, make: Optional[str] = None) -> str:
    """The model without the catalogue's production years. A model naming two ("POLO PLAYA / POLO", "500/695") is the
    one the derivative names ("POLO 2.0 GTI" -> "POLO", the longest when several do; a leading make on the derivative
    is read past: "ABARTH 595 1.4T"); with no derivative, or one that names neither, both stay: ambiguous, kept whole
    (#662, #663 review). The same rules as the app (mobile/src/utils/carName.ts), checked on the same cases
    (tests_docstore/fixtures/car_names.json)."""
    m = re.sub(r"\s{2,}", " ", _INNER_RANGE.sub("", _YEAR_RANGE.sub("", str(model or "")))).strip()
    d = str(derivative or "").strip()
    if make and _starts_with_word(d, str(make).strip()):
        d = d[len(str(make).strip()):].strip()
    if "/" in m and d:
        named = [p.strip() for p in m.split("/") if p.strip() and _starts_with_word(d, p.strip())]
        if named:
            return max(named, key=len)
    return m


def _starts_with_word(text: str, word: str) -> bool:
    return bool(word) and (text.upper() == word.upper() or text.upper().startswith(word.upper() + " "))


def car_name(year: Any = None, make: Optional[str] = None, model: Optional[str] = None,
             derivative: Optional[str] = None) -> str:
    """Year, make, model and derivative, each said once (#529, #662: general rules, measured on every catalogue car with
    scripts/catalogue_names_check.py):
    - the make is never repeated: left off the model and the derivative when they start with it ("ABARTH 595 1.4T");
    - a model naming two ("500/695", "POLO PLAYA / POLO") is the one the derivative names; when it names neither, it
      stays whole (ambiguous: kept, never guessed, #663 review);
    - the model is left out when the derivative starts with it; when the derivative starts with only its end
      ("BEIJING X55" and "X55 1.5T"), that end isn't said twice."""
    mk, d = str(make or "").strip(), str(derivative or "").strip()
    m = model_label(model)
    if mk:
        m = "" if m.upper() == mk.upper() else (m[len(mk):].strip() if _starts_with_word(m, mk) else m)
        if _starts_with_word(d, mk) and d.upper() != mk.upper():
            d = d[len(mk):].strip()
    if "/" in m and d:
        m = model_label(m, d)
    if m and d:
        if _starts_with_word(d, m):
            m = ""
        else:
            words = m.split()
            for k in range(len(words) - 1, 0, -1):  # the longest end of the model the derivative starts with
                end = " ".join(words[-k:])
                if _starts_with_word(d, end) and d.upper() != end.upper():
                    d = d[len(end):].strip()
                    break
    return " ".join(str(x) for x in (year, mk, m, d) if x)
