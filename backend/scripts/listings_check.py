"""Live listings for the cars on the database, per site: adverts, exact and close matches of the car's year, and why
none (#662, #663 review). The measure for a listings rule change: run it before and after and compare the snapshots.

    cd backend && PYTHONPATH=. python scripts/listings_check.py --export-cars cars.json [--limit N] [--after ID]
    cd mobile && node scripts/site-names.cjs cars.json > names.json
    cd backend && PYTHONPATH=. python scripts/listings_check.py --names names.json [--limit N] [--after ID] [--out F]

- Cars in a stable order (by id); --after resumes from a car id. The resume point is printed and kept in the snapshot,
  and moves past every car looked at (one without a year too).
- The site make and model are the app's own, today: --names, made by the app's own code (mobile/scripts/
  site-names.cjs runs siteNames). Without --names, core.car_name.model_label title-cased stands in, marked "approx":
  a backend approximation, never the app's search. Names the app saved from an earlier search (market_searches) are
  recorded beside each row as "saved_historical" for comparison only, never searched: they can be the very names a
  rule change fixes. The drive comes from the catalogue exactly as the live listings route does (_catalogue_drive).
- A search that didn't answer (unavailable, disabled, or busy: search() says reason "busy" when a search budget or
  the in-flight limit refused it) is reported as such and never counted as zero adverts. Busy stops the run with its
  resume point (--pause spaces the reads; the user budget is live_listings_net.USER_SEARCHES).
- --out writes a JSON snapshot (one row per car and site, the resume point, scanned/eligible) to compare two runs.
  Counts only; nothing is changed."""
import argparse
import asyncio
import json
import sys
from collections import Counter

SITES = ("autotrader", "webuycars")


async def _cars(db, a):
    q = {"make_name": {"$nin": [None, ""]}, "model_name": {"$nin": [None, ""]}}
    eligible = await db.submissions.count_documents(q)
    if a.after:
        q["id"] = {"$gt": a.after}
    cars = await db.submissions.find(q, {
        "_id": 0, "id": 1, "reference": 1, "year": 1, "year_of_production": 1, "make_name": 1, "model_name": 1,
        "derivative_name": 1, "fuel_type": 1, "transmission": 1, "variant_manufacture_range": 1, "mm_code": 1,
    }).sort("id", 1).to_list(a.limit)
    return cars, eligible


async def main(a) -> int:
    from core.car_name import model_label
    from core.db import db
    from routes.live_listings import _catalogue_drive
    from services import live_listings as ll
    cars, eligible = await _cars(db, a)
    if a.export_cars:  # the app's names are made from these by mobile/scripts/site-names.cjs
        rows = [{k: s.get(k) for k in ("id", "make_name", "model_name", "derivative_name")} for s in cars]
        with open(a.export_cars, "w", encoding="utf-8") as f:
            json.dump(rows, f, indent=1)
        print(f"exported {len(rows)} cars; last id {rows[-1]['id'] if rows else a.after}")
        return 0
    names = json.load(open(a.names, encoding="utf-8")) if a.names else {}
    tally, snapshot, scanned, last = Counter(), [], 0, a.after or ""
    for s in cars:
        year = s.get("year_of_production") or s.get("year")
        if not year:
            tally["no year"] += 1
            last = s["id"]
            continue
        vr = s.get("variant_manufacture_range") or {}
        c = ll.Criteria(int(vr.get("min") or year), int(vr.get("max") or year), ll.normalise_fuel(s.get("fuel_type") or ""),
                        ll.normalise_transmission(s.get("transmission") or ""))
        drive = await _catalogue_drive(s)
        line = [s.get("reference") or s["id"][:8]]
        for source in SITES:
            app = (names.get(s["id"]) or {}).get(source)
            make, model, how = ((app["make"], app["model"], "app") if app
                                else (s["make_name"].title(),
                                      model_label(s["model_name"], s.get("derivative_name"), s["make_name"]).title(),
                                      "approx"))
            saved = await db.market_searches.find_one({"id": f"{s['id']}:{source}"}, {"_id": 0, "make": 1, "model": 1})
            r = await ll.search(source, make, model, c, s.get("derivative_name") or "", submission_id=s["id"],
                                car_model=s["model_name"], drive_code=drive)
            status = "busy" if r.get("reason") == "busy" else r.get("status")
            row = {"car": s["id"], "ref": s.get("reference"), "site": source, "make": make, "model": model, "how": how,
                   "saved_historical": saved and {"make": saved.get("make"), "model": saved.get("model")},
                   "status": status}
            if status != "ok":  # didn't answer: never a zero
                line.append(f"{source}: {status}")
                tally[f"{source} {status}"] += 1
                snapshot.append(row)
                if status == "busy":
                    print(" | ".join(line))
                    print(f"STOPPED: busy ({r.get('message')}); resume with --after {last}")
                    return finish(a, tally, snapshot, scanned, eligible, last, stopped=True)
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
    return finish(a, tally, snapshot, scanned, eligible, last, stopped=False)


def finish(a, tally, snapshot, scanned, eligible, last, stopped) -> int:
    print(f"cars scanned: {scanned} of {eligible} eligible; per site:", dict(sorted(tally.items())))
    if a.out:
        with open(a.out, "w", encoding="utf-8") as f:
            json.dump({"scanned": scanned, "eligible": eligible, "resume_after": last, "stopped": stopped,
                       "names": "app" if a.names else "approx", "tally": tally, "rows": snapshot}, f, indent=1)
    return 0


if __name__ == "__main__":
    p = argparse.ArgumentParser()
    p.add_argument("--limit", type=int, default=200)
    p.add_argument("--after", default="")
    p.add_argument("--pause", type=float, default=1.0)
    p.add_argument("--out", default="")
    p.add_argument("--names", default="", help="the app's site names (mobile/scripts/site-names.cjs)")
    p.add_argument("--export-cars", default="", help="write the cars for site-names.cjs and stop")
    sys.exit(asyncio.run(main(p.parse_args())))
