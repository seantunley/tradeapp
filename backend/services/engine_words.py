"""Land Rover and Jaguar engine wording (#1582). The same engine is a size and a power in our catalogue ("3.0D SE
(190KW)"), a code on AutoTrader ("SE TDV6", "D300 SE") and either on WeBuyCars, so no advert ever matched. The codes are
read here as facts that two cars can be compared on, and taken out of the wording, which leaves the trim."""
from __future__ import annotations

import re

_MAKES = {"landrover", "jaguar"}
_KW = re.compile(r"\b(\d{2,3})\s*kw\b", re.I)
_POWER = re.compile(r"\b[dp](\d{3})(e?)\b", re.I)              # D300, P530, P400e: metric horsepower
_CODE = re.compile(r"\b(?:([ts])d ?[/ ]?v?([468])|(td/sd) ?v([68])|si([46])|i([46])|v([68]))\b", re.I)  # TDV6, SD V6, Td6, Si4
_CHARGED = re.compile(r"\bs/c(?!\w)|\bsupercharged\b", re.I)    # beside an engine; a bakkie's "P/U S/C" is a single cab
_LENGTH = re.compile(r"\b(90|110|130)\b(?!\s*kw)", re.I)
_SIZE = re.compile(r"(?<![\d.])(\d\.\d)")
_CYLINDERS = {"1.5": "3", "2.0": "4", "2.2": "4", "2.7": "6", "3.0": "6", "3.6": "8", "4.2": "8", "4.4": "8", "5.0": "8"}
_JAGUAR = {"20d": "2.0 D180", "25d": "2.0 D240", "30d": "3.0 D300"}  # the badge names the engine
_PLUG_IN = {"300": "310", "400": "405"}                            # a plug-in's badge is rounded down from its power
_WORDS = ((re.compile(r"\bautobio\w*", re.I), "Autobiography"), (re.compile(r"\bdyn\b", re.I), "Dynamic"),
          (re.compile(r"\b(?:m|p)hev\b", re.I), " "))

FACTS = ("power", "cylinders", "tune", "charged", "length")


def reads(make: str) -> bool:
    return re.sub(r"[^a-z]", "", (make or "").lower()) in _MAKES


def read(text: str, make: str, model: str = "") -> tuple[str, dict]:
    """(the wording without its engine codes, the facts): `power` in metric horsepower to the nearest 5, `cylinders`,
    `tune` ("t" or "s": Land Rover's lower and higher diesel), `charged` and `length` (a Defender's), None when unstated."""
    facts: dict = dict.fromkeys(FACTS)
    text = re.sub(r"\b(20d|25d|30d)\b", lambda m: _JAGUAR[m[1].lower()], text or "", flags=re.I)
    kw, badge, code = _KW.search(text), _POWER.search(text), _CODE.search(text)
    if kw:
        facts["power"] = str(5 * round(int(kw[1]) * 1.3596 / 5))
    elif badge:
        facts["power"] = _PLUG_IN.get(badge[1], badge[1]) if badge[2] else badge[1]
    if code:
        facts["cylinders"] = next(g for g in (code[2], code[4], code[5], code[6], code[7]) if g)
        facts["tune"] = (code[1] or "").lower() or None
    size = _SIZE.search(text)
    if size and not facts["cylinders"]:
        facts["cylinders"] = _CYLINDERS.get(size[1])
    # A Range Rover's TDV6 is 190 kW and its SDV6 215 or 225; its TDV8 230 and its SDV8 250. No other model's codes
    # split by power, so there a code and a power are never taken for each other.
    if (facts["power"] and not facts["tune"] and size and size[1] in ("3.0", "4.4") and re.search(r"\dd\b", text, re.I)
            and re.search(r"range rover(?! (?:evoque|velar))", f"{model} {text}", re.I)):
        facts["tune"] = "t" if int(facts["power"]) <= (265 if size[1] == "3.0" else 315) else "s"
    if re.search(r"p/u|c/c|pick", text, re.I) is None and _CHARGED.search(text):
        facts["charged"] = "yes"
        text = _CHARGED.sub(" ", text)
    if "defender" in f"{model} {text}".lower() and (long := _LENGTH.search(text) or _LENGTH.search(model)):
        facts["length"] = long[1]
        text = _LENGTH.sub(" ", text)
    for rx in (_KW, _POWER, _CODE):
        text = rx.sub(" ", text)
    for rx, word in _WORDS:
        text = rx.sub(word, text)
    # "Range" and "Rover" are in the variant of a car the site files as a Velar or an Evoque.
    return re.sub(r"\(\s*\)|\brange rover\b|\s+", " ", text, flags=re.I).strip(), facts


def same_engine(ad: dict, ours: dict) -> bool:
    """Both state what tells one engine from another, and it is the same: the power, or the code with its cylinders."""
    if ad.get("power") and ours.get("power"):
        return ad["power"] == ours["power"]
    return bool(ad.get("tune") and ad["tune"] == ours.get("tune")
                and ad.get("cylinders") and ad["cylinders"] == ours.get("cylinders"))


def says_more(ad: dict, ours: dict) -> bool:
    """The advert names an engine that our car's wording doesn't settle, so the same engine is not confirmed."""
    return not same_engine(ad, ours) and any(ad.get(k) and not ours.get(k) for k in ("power", "tune", "charged"))
