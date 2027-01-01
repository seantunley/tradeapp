"""The make and model each listings site files a car under (#1582), for the searches the server starts itself (the market
estimate). The same rules as the app (mobile siteNames in liveListingsNames.ts, and siteModel.ts), so an estimate reads
the adverts the dealer sees, whatever was searched before.

`site_models.json` holds the names, aliases and exceptions. It is written from the app's own tables, never by hand:
mobile/__tests__/siteNamesShared.test.ts fails when it is out of date and says how to write it again. Both sides are
checked on the whole catalogue (tests_docstore/fixtures/site_names.json)."""
from __future__ import annotations

import json
import re
from functools import lru_cache
from pathlib import Path
from typing import Optional

from core.car_name import model_label

_DATA = json.loads((Path(__file__).parent / "site_models.json").read_text(encoding="utf-8"))
_FILED = [(make, re.compile(car, re.A), names) for make, car, names in _DATA["filed"]]
_CODES = re.compile(r"\([^)]*\)")


def _key(name: str) -> str:
    return re.sub(r"[^a-z0-9]", "", name.lower().replace("+", "and"))


def _clean(text: Optional[str], instead: str = "") -> str:
    return re.sub(r"\s{2,}", " ", _CODES.sub(instead, text or "")).strip()


def _title(text: str) -> str:
    return re.sub(r"(^|[\s-])\S", lambda m: m[0].upper(), text.lower())


def _make(site: str, raw: str) -> Optional[str]:
    """The site's spelling of our make."""
    makes = sorted(_DATA["models"][site])
    loose = lambda s: re.sub(r"\s+", " ", re.sub(r"[-_/]+", " ", s.lower())).strip()  # noqa: E731
    return (next((m for m in makes if m.lower() == raw.lower()), None) or _DATA["aliases"][site].get(raw.lower())
            or next((m for m in makes if loose(m) == loose(raw)), None))


def _filed_make(site: str, make: str, derivative: str) -> str:
    """The make the site files the car under when it isn't ours."""
    if make == "Chery" and re.match(r"OMODA\b", derivative, re.I):
        return "Omoda"
    if site != "autotrader" or make != "Mercedes-Benz":
        return make
    if re.search(r"\bMAYBACH\b", derivative, re.I):
        return "Mercedes-Maybach"
    return "Mercedes-AMG" if re.match(r"AMG |[A-Z]{1,3} ?(35|43|45|53|55|63|65)\b", derivative, re.I) else make


@lru_cache(maxsize=512)
def _index(site: str, make: str) -> dict[str, str]:
    """The site's names for a make by key. A name listing two ("Atos/Atoz") also answers to either, after the exact ones."""
    names = _DATA["models"][site].get(make, [])
    out: dict[str, str] = {}
    for part in (lambda n: [n], lambda n: n.split("/")):
        for name in names:
            for text in part(name):
                out.setdefault(_key(text), name)
    return out


def _start_of(names: dict, text: str) -> Optional[str]:
    """The site's name the text starts with, in whole words, longest first."""
    words = [w for w in re.split(r"[\s/]+", text) if _key(w)][:6]
    return next((hit for n in range(len(words), 0, -1) if (hit := names.get(_key("".join(words[:n]))))), None)


def _of_badge(names: dict, make: str, derivative: str) -> Optional[str]:
    """The class or series a bare badge belongs to: "C180" is a C-Class, "ML 350" an M Class, "M340i" a 3 Series."""
    if make == "BMW":
        m = re.match(r"M?([1-8])\d\d|M([1-8])\b", derivative, re.I)
        return names.get(_key(f"{m[1] or m[2]} Series")) if m else None
    if not make.startswith("Mercedes"):
        return None
    m = re.match(r"(?:(?:AMG|MAYBACH) )*([A-Z]{1,3}) ?\d{2,3}", derivative, re.I)
    if not m:
        return None
    c = m[1]
    tries = ["ML", "M Class"] if c.upper() == "ML" else [c, f"{c} Class", f"{c} Class Cabriolet", f"{c} Sedan"]
    return next((hit for t in tries if (hit := names.get(_key(t)))), None)


def _model(names: dict, make: str, model: str, full: str) -> Optional[str]:
    """The site's own name for the car, or None when it has none (siteModel.ts explains each step)."""
    derivative = _clean(full, " ")
    plain = re.sub(r"[^A-Za-z0-9_\s-]", "", make)
    own = re.sub(rf"^{plain}\b\s*", "", derivative, flags=re.I | re.A).strip()
    car = f"{model} | {full}".upper()
    for for_make, rx, tries in _FILED:
        m = rx.search(car) if _key(for_make) == _key(make) else None
        first = (m[1] or "") if m and rx.groups else ""
        if m and (hit := next((h for t in tries if (h := names.get(_key(t.replace("$1", first))))), None)):
            return hit
    said = _start_of(names, derivative)
    if said and _key(said) == _key(make):
        said = _start_of(names, own) or said
    hit = said or _start_of(names, re.sub(r"^(AMG|MAYBACH)\s+", "", own, flags=re.I)) or _of_badge(names, make, own)
    label = _start_of(names, model)
    if label and (not hit and _key(own).startswith(_key(label)) if "/" in model
                  else not hit or _key(label).startswith(_key(hit))):
        hit = label
    if hit and re.search(r"\b(cabrio(let)?|convertible)\b", derivative, re.I):
        return names.get(_key(f"{hit} Cabriolet")) or names.get(_key(f"{hit} Convertible")) or hit
    return hit


def market_model(make: str, model: str, derivative: str) -> str:
    if make.strip().lower() == "land rover" and re.match(r"^\s*sport\b", derivative, re.I):
        return {"range rover": "Range Rover Sport", "discovery": "Discovery Sport"}.get(model.strip().lower(), model)
    return model


def site_names(site: str, raw_make: Optional[str], raw_model: Optional[str],
               raw_derivative: Optional[str]) -> Optional[tuple[str, str]]:
    """The make and model to search `site` ("autotrader" or "webuycars") with, or None without a make and a model."""
    make0, derivative = _clean(raw_make), _clean(raw_derivative)
    model0 = model_label(_clean(raw_model), derivative, make0)
    if not make0 or not model0:
        return None
    ours = _make(site, make0) or _title(make0)
    for make in (_filed_make(site, ours, derivative), ours):
        if model := _model(_index(site, make), make, model0, raw_derivative or ""):
            return make, market_model(make, model, derivative)
    # A model the site doesn't list today keeps our name. One listing several cars is named by its derivative.
    if "/" in model0 and derivative:
        return ours, re.sub(r"^(AMG|MAYBACH) ", "", derivative, flags=re.I).split(" ")[0]
    return ours, _title(model0)
