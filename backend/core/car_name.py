"""A car's name as people read it (#529). The catalogue's model names carry their production years ("RANGER 2007 -
2022", "HILUX 2016 ON") and its derivatives repeat the model ("JIMNY 1.5 GLX"), so "year make model derivative" read
"2021 SUZUKI JIMNY JIMNY 1.5 GLX". The stored names stay as they are: lookups need them. The app does the same
(mobile/src/utils/carName.ts)."""
from __future__ import annotations

import re
from typing import Any, Optional

# A year range or "ON" at the end of a model name, as the catalogue writes them: "2007 - 2022", "2007 -",
# "(2007 - )", "2016 ON", "2000 - ON", "- 2021 ON" (BT-50 - 2021 ON).
# (?a:\b) is the word edge the app's JS sees: an accented letter is no part of a word.
# Also a full range inside the name: "E CLASS 2002 - ON / CLS", "DAILY 1995 - CURRENT".
_YEAR_RANGE = re.compile(r"\s*\(?\s*(?:-\s*)?(?a:\b)(?:19|20)\d{2}\s*(?:-\s*(?:(?:19|20)\d{2}|ON(?a:\b))?|ON(?a:\b))\s*\)?\s*$", re.I)
_INNER_RANGE = re.compile(r"\s*(?a:\b)(?:19|20)\d{2}\s*-\s*(?:(?:19|20)\d{2}|ON|CURRENT)(?a:\b)", re.I)
# A code in brackets in a model name, such as a generation: "X1 (F48)", "3 SERIES (G20)" (#705).
_CODE = re.compile(r"\([^()]*\)")
# A generation as the catalogue lists them: "4", "E90", "5E", "II"; "GT" only on its own ("5 SERIES E60 / GT"), as it
# ends a model's name too ("AMG GT").
_GEN = r"(?:[A-Z]?\d{1,4}[A-Z]?|I{1,3}|IV|VI{0,3})"
_GEN_END, _GEN_ONLY = re.compile(rf"(?:\s+{_GEN})+$", re.I), re.compile(rf"(?:GT|{_GEN}(?:\s+{_GEN})*)$", re.I)
_ROMAN = re.compile(r"(?:I{1,3}|IV|VI{1,3})$", re.I)  # on its own in a list, the generation of the model before it
_BODY = {"CAB", "COUPE", "DOUBLE", "MINIBUS", "SEDAN", "SINGLE", "SUV"}  # in a list of models, but no model's name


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


def _says(text: str, name: str, listed: bool = False) -> bool:
    """The text says this model name, or at least its first word ("A3 35 TFSI" for "A3 SPORTBACK"): enough not to say it
    again in the full name, not enough to say which model it is (_at). For one of several listed, a first word counts
    only with a number in it, or when the text has the other words too ("TAZZ 130 CARRI" for "TAZZ CARRI"): the M of
    "M40i" is no M COUPE, and the AMG of "AMG 63" no AMG GT (#1022 review). Letters and the number after them are read as
    one, however written ("MX-5" and "MX5")."""
    every = set(name.upper().split()) <= set(text.upper().split())
    text = re.sub(r"([A-Z])[\s-]+([0-9])", r"\1\2", text.upper())
    first = name.split()[0]
    words = (name, first) if not listed or every or re.search("[0-9]", first) else (name,)
    for n in {re.sub(r"[\s-]", "", w.upper()) for w in words} - _BODY:
        if not re.search("[A-Z]", n):
            continue
        after = "[0-9]" if len(n) == 1 else "(?![A-Z0-9])" if n[-1].isdigit() else "(?![A-Z])"
        if re.search(f"(?:^|[^A-Z0-9]){re.escape(n)}{after}", text):
            return True
    return False


def _at(text: str, name: str) -> int:
    """Where the text says this model's whole name, or -1. Spaces and hyphens don't matter ("MX-5" and "MX5", "LAND
    CRUISER" and "LANDCRUISER"). A class is also said by its letters and a number ("E 200" for E CLASS), and so is a
    model of one letter ("M30d" for M). Letters with one figure on them are another model: "iX3" is no iX (#1022 review)."""
    found = []
    for n in (name, re.sub(r"\s+(?:CLASS|SERIES)$", "", name, flags=re.I)):
        words = re.findall(r"[0-9]+|[^\s0-9-]+", n.upper())
        if not re.search("[A-Z]", "".join(words)) or _BODY.issuperset(words):
            continue
        after = r"[\s-]*[0-9]" if len("".join(words)) == 1 else "(?![A-Z0-9])" if re.search("[0-9]$", words[-1]) else \
            "(?![A-Z]|[0-9](?![0-9]))"
        hit = re.search("(^|[^A-Z0-9])" + r"[\s-]*".join(map(re.escape, words)) + after, text.upper())
        if hit:
            found.append(hit.end(1))
    return min(found, default=-1)


def _pick(m: str, d: str) -> tuple[str, bool]:
    """For a model that lists several (#1020): the model this car is, and whether the derivative says it itself.
    A list of one model's generations is that model ("GOLF 4 / 5 / 6": "GOLF"); of several, the one the derivative starts
    with ("500/695" and "695 1.4T": "695") or whose whole name it says first ("Z4 M40i": "Z4", never "M COUPE").
    Otherwise the whole list: which one it is isn't known, so never guessed."""
    parts: list[str] = []
    for p in (p.strip() for p in re.split(r"/|(?a:\b)AND(?a:\b)", _CODE.sub(" ", m), flags=re.I)):
        # A generation of the model before it ("5" in "GOLF 4 / 5") is no model, even when the derivative starts with it.
        if p and not _ROMAN.match(p) and not (parts and _GEN_ONLY.match(p) and _GEN_END.search(parts[-1])):
            parts.append(p)
    if not parts:
        return m, False
    starts = [p for p in parts if _starts_with_word(d, p)]
    if starts:
        return max(starts, key=len), True
    names = [_GEN_END.sub("", p) for p in parts]
    if len(parts) == 1:
        return names[0], _says(d, names[0])
    said = [(at, -len(n), n) for n in parts + names if (at := _at(d, n)) >= 0]  # the first said, the longest of those
    return (min(said)[2], True) if said else (m, any(_says(d, n, listed=True) for n in names))


def model_name(model: Optional[str], derivative: Optional[str] = None, make: Optional[str] = None) -> str:
    """The model on its own (a "Model" row, a heading), as car_name says it: "GOLF" for "GOLF 4 / 5 / 6" (#1020).
    model_label stays as it is for the searches that use it."""
    m, d, mk = model_label(model), str(derivative or "").strip(), str(make or "").strip()
    if mk and _starts_with_word(d, mk):
        d = d[len(mk):].strip()
    return _pick(m, d)[0] if "/" in m and d else m


def car_name(year: Any = None, make: Optional[str] = None, model: Optional[str] = None,
             derivative: Optional[str] = None) -> str:
    """Year, make, model and derivative, each said once (#529, #662: general rules, measured on every catalogue car with
    scripts/catalogue_names_check.py):
    - the make is never repeated: left off the model and the derivative when they start with it ("ABARTH 595 1.4T");
    - a model naming two ("500/695", "POLO PLAYA / POLO") is the one the derivative names, and a list of generations is
      left out (_pick, #1020); when it names neither, it stays whole (ambiguous: kept, never guessed, #663 review);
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
    if "/" in m and d:  # said once: a class or series stays ("E CLASS E 200"), as it does for any other car
        m, said = _pick(m, d)
        m = "" if said and not re.search(r"\b(?:CLASS|SERIES)$", m, re.I) else m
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
        elif "/" not in m:  # the end of a list is only its last model: nothing is left off the derivative for it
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
