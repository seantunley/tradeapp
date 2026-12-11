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
# A code in brackets in a model name, such as a generation: "X1 (F48)", "3 SERIES (G20)" (#705).
_CODE = re.compile(r"\([^()]*\)")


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


def _names_inside(text: str, model: str) -> bool:
    """The model appears in the text as whole words (ASCII word edges, as the app's JS regex sees them; any run of
    spaces between its words)."""
    words = r"\s+".join(re.escape(w) for w in model.split())
    return bool(re.search(rf"(?:^|[^A-Za-z0-9_-]){words}(?=$|[^A-Za-z0-9_-])", text, re.I))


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
      ("BEIJING X55" and "X55 1.5T"), that end isn't said twice;
    - a model with a code in brackets ("X1 (F48)") whose derivative starts with the rest ("X1 SDRIVE18I") keeps its
      code and isn't said twice: "X1 (F48) SDRIVE18I"; a derivative that names the model inside it ("RS Q3 2.5 TFSI"
      under Q3) is said without the model before it (#705)."""
    mk, d = str(make or "").strip(), str(derivative or "").strip()
    m = model_label(model)
    if mk:
        m = "" if m.upper() == mk.upper() else (m[len(mk):].strip() if _starts_with_word(m, mk) else m)
        if _starts_with_word(d, mk) and d.upper() != mk.upper():
            d = d[len(mk):].strip()
    if "/" in m and d:
        m = model_label(m, d)
    base = re.sub(r"\s{2,}", " ", _CODE.sub(" ", m)).strip()  # the model without a code in brackets: "X1 (F48)" -> "X1"
    if m and d:
        if _starts_with_word(d, m):
            m = ""
        elif base != m and _starts_with_word(d, base):  # a derivative that is only the model goes: "C-CLASS (W205)"
            d = d[len(base):].strip()  # "X1 (F48)" and "X1 SDRIVE18I": the model keeps its code, said once (#705)
        elif base == m and "/" not in m and len(m) >= 2 and _names_inside(d, m):
            m = ""  # the derivative names the model inside it: "Q3" and "RS Q3 2.5 TFSI" -> "RS Q3 2.5 TFSI" (#705)
            # Only a plain model: one with a code in brackets ("Q3 (F3)") or two alternatives is kept whole, so no
            # generation or qualifier is ever lost (#706 review: when unsure, the model stays).
        else:
            words = m.split()
            for k in range(len(words) - 1, 0, -1):  # the longest end of the model the derivative starts with
                end = " ".join(words[-k:])
                if _starts_with_word(d, end) and d.upper() != end.upper():
                    d = d[len(end):].strip()
                    break
    if mk and not m and d:  # nothing between them: the make's end isn't said twice ("Brandt BRV" and "BRV S 89", #705)
        words = mk.split()
        for k in range(len(words) - 1, 0, -1):
            end = " ".join(words[-k:])
            if _starts_with_word(d, end) and d.upper() != end.upper():
                d = d[len(end):].strip()
                break
    return " ".join(str(x) for x in (year, mk, m, d) if x)
