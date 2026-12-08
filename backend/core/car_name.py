"""A car's name as people read it (#529). The catalogue's model names carry their production years ("RANGER 2007 -
2022", "HILUX 2016 ON") and its derivatives repeat the model ("JIMNY 1.5 GLX"), so "year make model derivative" read
"2021 SUZUKI JIMNY JIMNY 1.5 GLX". The stored names stay as they are: lookups need them. The app does the same
(mobile/src/utils/carName.ts)."""
from __future__ import annotations

import re
from typing import Any, Optional

# A year range or "ON" at the end of a model name: "2007 - 2022", "2007 -", "(2007 - )", "2016 ON".
_YEAR_RANGE = re.compile(r"\s*\(?\s*\b(?:19|20)\d{2}\s*(?:-\s*(?:(?:19|20)\d{2})?|ON)\s*\)?\s*$", re.I)


def model_label(model: Optional[str]) -> str:
    """The model without the catalogue's production years."""
    return _YEAR_RANGE.sub("", str(model or "")).strip()


def car_name(year: Any = None, make: Optional[str] = None, model: Optional[str] = None,
             derivative: Optional[str] = None) -> str:
    """Year, make, model and derivative, with the model left out when the derivative already starts with it."""
    m, d = model_label(model), str(derivative or "").strip()
    repeated = bool(m and d) and (d.upper() == m.upper() or d.upper().startswith(m.upper() + " "))
    return " ".join(str(x) for x in (year, make, "" if repeated else m, d) if x)
