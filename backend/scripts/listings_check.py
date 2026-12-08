"""Live listings for the cars on the database, per site: adverts, exact and close matches of the car's year, and why
none (#662, #663 review). The measure for a listings rule change: run it before and after and compare the snapshots.

    cd backend && PYTHONPATH=. python scripts/listings_check.py [--limit N] [--after ID] [--pause S] [--out FILE]

- Cars in a stable order (by id); --after resumes from a car id (the last line printed says where to resume).
- The site make and model the app itself used for the car (the search it saved: market_searches), so the figures are
  the app's; a car the app hasn't searched yet uses core.car_name.model_label (the model the derivative names) and is
  marked "approx". The drive comes from the catalogue exactly as the live listings route does (_catalogue_drive).
- A search that didn't answer (unavailable, disabled, or over its budget: search() answers "unavailable" with a busy
  message, reported here as "busy") is reported as such and never
  counted as zero adverts. Over the budget, the run stops and says where to resume (--pause spaces the reads).
- --out writes a JSON snapshot (one row per car and site) to compare two runs. Counts only; nothing is changed."""
import argparse
import asyncio
import json
import sys
from collections import Counter

SITES = ("autotrader", "webuycars")


async def main(a) -> int:
    from core.car_name import model_label
    from core.db import db
    from routes.live_listings import _catalogue_drive
    from services import live_listings as ll
    q = {"make_name": {"$nin": [None, ""]}, "model_name": {"$nin": [None, ""]}}
    eligible = await db.submissions.count_documents(q)
    if a.after:
        q["id"] = {"$gt": a.after}
    cars = await db.submissions.find(q, {
        "_id": 0, "id": 1, "reference": 1, "year": 1, "year_of_production": 1, "make_name": 1, "model_name": 1,
        "derivative_name": 1, "fuel_type": 1, "transmission": 1, "variant_manufacture_range": 1, "mm_code": 1,
    }).sort("id", 1).to_list(a.limit)
    tally, snapshot, scanned, last = Counter(), [], 0, a.after or ""
    for s in cars:
        year = s.get("year_of_production") or s.get("year")
        if not year:
            tally["no year"] += 1
            continue
        vr = s.get("variant_manufacture_range") or {}
        c = ll.Criteria(int(vr.get("min") or year), int(vr.get("max") or year), ll.normalise_fuel(s.get("fuel_type") or ""),
                        ll.normalise_transmission(s.get("transmission") or ""))
        drive = await _catalogue_drive(s)
        line = [s.get("reference") or s["id"][:8]]
        for source in SITES:
            saved = await db.market_searches.find_one({"id": f"{s['id']}:{source}"}, {"_id": 0, "make": 1, "model": 1})
            make, model, how = ((saved["make"], saved["model"], "app") if saved and saved.get("model")
                                else (s["make_name"].title(),
                                      model_label(s["model_name"], s.get("derivative_name"), s["make_name"]).title(),
                                      "approx"))
            r = await ll.search(source, make, model, c, s.get("derivative_name") or "", submission_id=s["id"],
                                car_model=s["model_name"], drive_code=drive)
            status = r.get("status")
            if status != "ok" and "busy" in str(r.get("message") or "").lower():  # search()'s Busy: over its budget
                status = "busy"
            row = {"car": s["id"], "ref": s.get("reference"), "site": source, "make": make, "model": model, "how": how,
                   "status": status}
            if status != "ok":  # didn't answer: never a zero
                line.append(f"{source}: {status}")
                tally[f"{source} {status}"] += 1
                snapshot.append(row)
                if status == "busy":
                    print(" | ".join(line))
                    print(f"STOPPED over the search budget; resume with --after {last}")
                    return finish(a, tally, snapshot, scanned, eligible)
                continue
            ls = [x for x in (r.get("listings") or []) if str(x.get("year")) == str(year)]
            exact = sum(1 for x in ls if x.get("match") == "exact")
            close = sum(1 for x in ls if x.get("match") == "wider")
            adverts = len(r.get("listings") or [])
            row.update(adverts=adverts, exact=exact, close=close)
            snapshot.append(row)
            kind = "exact" if exact else "close only" if close else "no adverts" if not adverts else "none this trim/year"
            tally[f"{source} {kind}"] += 1
            line.append(f"{source} ({how} {model}): {adverts} adverts, {exact} exact, {close} close")
        print(" | ".join(line))
        scanned, last = scanned + 1, s["id"]
        if a.pause:
            await asyncio.sleep(a.pause)
    print(f"done; resume point --after {last}")
    return finish(a, tally, snapshot, scanned, eligible)


def finish(a, tally, snapshot, scanned, eligible) -> int:
    print(f"cars scanned: {scanned} of {eligible} eligible; per site:", dict(sorted(tally.items())))
    if a.out:
        with open(a.out, "w", encoding="utf-8") as f:
            json.dump({"scanned": scanned, "eligible": eligible, "tally": tally, "rows": snapshot}, f, indent=1)
    return 0


if __name__ == "__main__":
    p = argparse.ArgumentParser()
    p.add_argument("--limit", type=int, default=200)
    p.add_argument("--after", default="")
    p.add_argument("--pause", type=float, default=1.0)
    p.add_argument("--out", default="")
    sys.exit(asyncio.run(main(p.parse_args())))
