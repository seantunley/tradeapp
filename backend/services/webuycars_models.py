"""WeBuyCars files one car under several model names, and some cars under another car's name (#1582): a Golf 7 is under
"Golf 7" or plain "Golf", and a 2015 Range Rover Sport under "Range Rover" with "Sport" in its variant. Asking for one
name missed the rest, and a Range Rover search counted the Sports as Range Rovers.

`filed_under` gives every name to ask for, sent in the one request; `is_car` says whether an advert that comes back is
the car. Read from the site's own lists and adverts on 28 Dec 2026; a name that isn't here is its own car."""
from __future__ import annotations

import re


def _key(name: str) -> str:
    return re.sub(r"[^a-z0-9]", "", name.lower())


# One car, several names, each spelled as the site spells it (its search is case-sensitive).
_SAME = {
    "Audi": [("A3", "A3 Sportback")],
    "BMW": [("1 Series", "1 Series (f40)"), ("M3", "3 Series (g80)")],
    "Chery": [("Tiggo 4", "Tiggo 4 Pro")],
    "GWM": [("Steed 5", "Steed")],
    "Honda": [("CR-V", "CRV")],
    "Hyundai": [("H-1", "H1"), ("Atos/Atoz", "Atos")],
    "Mazda": [("BT 50 Series", "BT-50 Series")],
    "Mercedes-Benz": [("A Class", "A Class Sedan"), ("C Class", "C Class Sedan", "C Class Coupe", "C Class Estate"),
                      ("E Class", "E Class Sedan", "E Class Coupe", "E Class Estate"), ("SLK", "SLK Class"),
                      ("ML", "M Class"), ("V Class", "V250"), ("Vito", "Vito BUS")],
    "Mini": [("Cooper", "Cooper 5DR"), ("Clubman", "Cooper Clubman")],
    "Nissan": [("Nv350", "NV350"), ("Nv200", "Primastar/ NV 200"), ("Sentra", "Sentra 2013")],
    "Renault": [("Clio", "Clio III", "Clio IV"), ("Megane", "Megane II", "Megane III", "Megane IV", "Megane RS"),
                ("Scenic", "Scenic II", "Scenic III")],
    "Toyota": [("Quantum", "Quantam", "HI ACE")],
    "Volkswagen": [("Transporter", "T5", "T6", "T7", "Kombi AND Microbus")],
    "Volvo": [("Xc90", "XC 90")],
}

# A plain name that also holds the numbered ones. A Golf 7 may be under "Golf", but is never a Golf 8.
_OMODA = {"Omoda": ("C5", "C7", "C9")}  # "Omoda" is a model name there too, under its own make and under Chery
_PLAIN = {
    "Chery": _OMODA, "Omoda": _OMODA,
    "Volkswagen": {"Golf": ("Golf I", "Golf 3", "Golf 4", "Golf 5", "Golf 6", "Golf 7", "Golf 8"),
                   "Jetta": ("Jetta 1I", "Jetta 3", "Jetta 4", "Jetta 5", "Jetta 6")},
}

# Filed under another car's name, with its own in the variant: (the name it is under, what the variant says, the car).
_OMODAS = [("Omoda", rf"^(?:Omoda )?{c}\b", c) for c in ("C5", "C7", "C9")]
_WITHIN = {
    "Audi": [("A5", r"^S5", "S5"), ("A5", r"^RS ?5", "RS5"), ("S3", r"^RS ?3", "RS3")],
    "BMW": [("X5", r"^M\b(?![ -]?Sport)", "X5 M")],  # "M Sport" is a trim of the X5
    "Chery": _OMODAS,
    "Haval": [("H2", r"^Jolion", "Jolion")],
    "Honda": [("Brio", r"^Amaze", "Amaze")],
    "Jetour": [("X70", r"^Plus", "X70plus")],
    "Land Rover": [("Range Rover", r"^Sport", "Range Rover Sport"), ("Defender", r"\b90\b", "Defender 90"),
                   ("Defender", r"\b110\b", "Defender 110"), ("Defender", r"\b130\b", "Defender 130")],
    "Mini": [("Cooper", r"\bONE\b", "Mini ONE"), ("Cooper 5DR", r"\bONE\b", "Mini ONE")],
    "Omoda": _OMODAS,
    "Suzuki": [("Vitara", r"^Grand", "Grand Vitara")],
    "Volkswagen": [("Golf 7", r"^SV\b", "Golf SV")],
}
_MAKES = {_key(make): make for table in (_SAME, _PLAIN, _WITHIN) for make in table}


def _names(make: str, model: str) -> list[str]:
    """The car's own names on the site, the one searched for first."""
    site, wanted, out = _MAKES.get(_key(make), ""), _key(model), [model]
    for group in _SAME.get(site, ()):
        if wanted in map(_key, group):
            out += group
    for plain, numbered in _PLAIN.get(site, {}).items():
        if wanted == _key(plain):
            out += numbered
        elif wanted in map(_key, numbered):
            out.append(plain)
    return list(dict.fromkeys(out))


def filed_under(make: str, model: str) -> list[str]:
    """Every name the site may file this car under, the one searched for first."""
    names = _names(make, model)
    ours = set(map(_key, names))
    return list(dict.fromkeys(names + [under for under, _says, car in _WITHIN.get(_MAKES.get(_key(make), ""), ())
                                       if _key(car) in ours]))


def makes(make: str, model: str) -> list[str]:
    """The makes to ask for: an Omoda is under its own make or under Chery's."""
    return ["Omoda", "Chery"] if "omoda" in (_key(make), _key(model)) else [make]


def is_car(make: str, model: str, filed_make: str, filed: str, variant: str) -> bool:
    """Whether an advert filed under these names is the car searched for."""
    if _key(filed_make) not in map(_key, makes(make, model)):
        return False
    car = next((c for under, says, c in _WITHIN.get(_MAKES.get(_key(make), ""), ())
                if _key(under) == _key(filed) and re.search(says, (variant or "").strip(), re.I)), filed)
    return _key(car) in map(_key, _names(make, model))
