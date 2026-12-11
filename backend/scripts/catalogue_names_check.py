"""Every car in the vehicle catalogue (vehicle_specs) named by core.car_name, and counted by what still reads wrong
(#662): the measure for any naming rule change, across the whole catalogue rather than the cars someone happened to
look at. Run it before and after a change and compare.

    cd backend && PYTHONPATH=. python scripts/catalogue_names_check.py

Counts and up to 5 examples per kind; nothing is changed.
- "slash": the name still lists the catalogue's two models ("POLO PLAYA / POLO ..."); a slash in the derivative
  ("S/SHIFT", "EXT/CAB") is the derivative's own and not counted;
- "years": a production year range is left in the name ("RANGER 2007 - 2022");
- "repeated": a word repeats back to back ("POLO POLO", "JIMNY JIMNY");
- "make twice": the make appears twice;
- "model twice": the model (without a code in brackets) appears twice anywhere in the name (#705)."""
import asyncio
import re
import sys
from collections import Counter, defaultdict


async def main() -> int:
    from core.car_name import car_name, model_label
    from core.db import db
    rows = await db.vehicle_specs.find({}, {"_id": 0, "make": 1, "model": 1, "variant": 1, "derivative": 1,
                                            "make_name": 1, "model_name": 1, "derivative_name": 1}).to_list(None)
    seen, counts, examples = set(), Counter(), defaultdict(list)
    for r in rows:
        make = r.get("make_name") or r.get("make") or ""
        model = r.get("model_name") or r.get("model") or ""
        derivative = r.get("derivative_name") or r.get("variant") or r.get("derivative") or ""
        if (make, model, derivative) in seen:
            continue
        seen.add((make, model, derivative))
        name = car_name(None, make, model, derivative)
        up = name.upper()
        found = []
        two = model_label(model)  # a model naming two left whole in the name (a slash in the derivative is its own)
        if "/" in two and two.upper() in up:
            found.append("slash")
        if re.search(r"\b(?:19|20)\d{2}\s*-\s*(?:(?:19|20)\d{2}|ON|CURRENT)\b|\b(?:19|20)\d{2}\s+ON\b", up):
            found.append("years")
        if re.search(r"\b(\w{2,})\s+\1\b", up):
            found.append("repeated")
        if make and len(re.findall(rf"\b{re.escape(make.upper())}\b", up)) > 1:
            found.append("make twice")
        # the model said twice anywhere, not only back to back: "X1 (F48) X1 SDRIVE18I" (#705); a code in brackets and
        # the make are left off the model first, as the name does
        base = re.sub(r"\s{2,}", " ", re.sub(r"\([^()]*\)", " ", model_label(model, derivative, make))).strip().upper()
        if make and (base == make.upper() or base.startswith(make.upper() + " ")):
            base = base[len(make):].strip()
        if base and "/" not in base and len(re.findall(rf"(?<![\w-]){re.escape(base)}(?![\w-])", up)) > 1:
            found.append("model twice")
        for k in found:
            counts[k] += 1
            if len(examples[k]) < 5:
                examples[k].append(name)
    print(f"catalogue cars: {len(seen)} distinct (of {len(rows)} rows); names reading wrong: {sum(counts.values())}")
    for k in ("slash", "years", "repeated", "make twice", "model twice"):
        print(f"  {k}: {counts[k]}")
        for e in examples[k]:
            print(f"      {e}")
    return 0


if __name__ == "__main__":
    sys.exit(asyncio.run(main()))
