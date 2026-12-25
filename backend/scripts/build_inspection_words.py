"""Build the offline English and vehicle vocabulary for inspection descriptions.

Run from the repo root with python backend/scripts/build_inspection_words.py.
The source is the local Hunspell en_US pair (see the accompanying SCOWL licence)
and TradeAPP's bundled vehicle catalogue. Never read dealer data or contact a service.
"""
from collections import defaultdict
import gzip
import hashlib
import json
from pathlib import Path
import re

ROOT = Path(__file__).resolve().parents[1]
SOURCE = Path("/usr/share/hunspell")
OUTPUT = ROOT / "services" / "inspection_words.gz"


def source(extension, expected):
    data = (SOURCE / ("en_US." + extension)).read_bytes()
    if hashlib.sha256(data).hexdigest() != expected:
        raise ValueError("Review the dictionary version and licence before rebuilding")
    return data.decode("utf-8").splitlines()


def english():
    # Expand the pinned dictionary's single-word affixes offline. Exclude proper
    # names, discouraged words and compound-only rules. No executable dictionary.
    rules = defaultdict(list)
    for line in source("aff", "70fe5778717d097ce2f3326baaa5c1e4d2206d81a5a81d3ea8e11c4770806dd5"):
        fields = line.split()
        if len(fields) == 5 and fields[0] in ("PFX", "SFX"):
            kind, flag, strip, add, pattern = fields
            if kind == "PFX":
                assert strip == "0" and pattern == "."
            rules[flag].append((kind, len(strip) if strip != "0" else 0, add, re.compile(pattern + "$")))
    for entry in source("dic", "829a043cf078d1e80e886289a13823454977f442a239a859d2133ea61944aa60"):
        word, _, flags = entry.partition("/")
        if not re.fullmatch("[a-z]{2,}", word) or "!" in flags or "c" in flags:
            continue
        yield word
        for flag in flags:
            for kind, remove, add, condition in rules[flag]:
                if condition.search(word) and add.isalpha():
                    yield add + word if kind == "PFX" else word[:len(word) - remove] + add


def vehicles():
    with gzip.open(ROOT / "vehicle_specs_kredo.json.gz", "rt", encoding="utf-8") as stream:
        for row in json.load(stream):
            for field in ("make", "model"):
                yield from re.findall("[a-z]{2,}", (row.get(field) or "").lower())


if __name__ == "__main__":
    words = set(english())
    names = set(vehicles())
    payload = "\n".join(sorted(words | names)) + "\n"
    OUTPUT.write_bytes(gzip.compress(payload.encode("ascii"), compresslevel=9, mtime=0))
    print(f"{len(words)} English forms, {len(names)} vehicle terms, {len(words | names)} distinct terms")
