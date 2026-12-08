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


def model_label(model: Optional[str]) -> str:
    """The model without the catalogue's production years."""
    return re.sub(r"\s{2,}", " ", _INNER_RANGE.sub("", _YEAR_RANGE.sub("", str(model or "")))).strip()


def _starts_with_word(text: str, word: str) -> bool:
    return bool(word) and (text.upper() == word.upper() or text.upper().startswith(word.upper() + " "))


def car_name(year: Any = None, make: Optional[str] = None, model: Optional[str] = None,
             derivative: Optional[str] = None) -> str:
    """Year, make, model and derivative, with the model left out when the derivative already starts with it (and the
    make left off the derivative when it repeats it too: "ABARTH 124 1.4T SPIDER" under Abarth 124)."""
    m, d = model_label(model), str(derivative or "").strip()
    if make and _starts_with_word(d, make) and _starts_with_word(d[len(make):].strip(), m):
        d = d[len(make):].strip()
    repeated = bool(m and d) and (d.upper() == m.upper() or d.upper().startswith(m.upper() + " "))
    return " ".join(str(x) for x in (year, make, "" if repeated else m, d) if x)
