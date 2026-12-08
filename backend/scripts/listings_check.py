"""Live listings for every car on the database, per site: adverts, exact and close matches of the car's year, and the
likely reason for none (#662). The measure for any listings rule change, across every car rather than the one someone
noticed. Run it before and after a change and compare.

    cd backend && PYTHONPATH=. python scripts/listings_check.py [limit]

The site's model is the car's model as core.car_name.model_label gives it (the one the derivative names), title-cased:
the app's own picker (mobile/src/features/vehicle/liveListingsNames.ts) also maps it to each site's catalogue, so a
"no adverts" row here may be a model the app names differently. Reads the public sites through services.live_listings
(its cache, budgets and per-site limits apply); Cars.co.za is link-only and not read. Counts only."""
import asyncio
import sys
from collections import Counter


async def main(limit: int) -> int:
    from core.car_name import car_name, model_label
    from core.db import db
    from services import live_listings as ll
    cars = await db.submissions.find({"make_name": {"$nin": [None, ""]}, "model_name": {"$nin": [None, ""]}}, {
        "_id": 0, "id": 1, "reference": 1, "year": 1, "year_of_production": 1, "make_name": 1, "model_name": 1,
        "derivative_name": 1, "fuel_type": 1, "transmission": 1, "variant_manufacture_range": 1}).to_list(limit)
    tally = Counter()
    for s in cars:
        year = s.get("year_of_production") or s.get("year")
        vr = s.get("variant_manufacture_range") or {}
        if not year:
            continue
        c = ll.Criteria(int(vr.get("min") or year), int(vr.get("max") or year), ll.normalise_fuel(s.get("fuel_type") or ""),
                        ll.normalise_transmission(s.get("transmission") or ""))
        model = model_label(s["model_name"], s.get("derivative_name")).title()
        line = [s.get("reference") or s["id"][:8], car_name(year, s["make_name"], s["model_name"], s.get("derivative_name"))]
        for source in ("autotrader", "webuycars"):
            try:
                r = await ll.search(source, s["make_name"].title(), model, c, s.get("derivative_name") or "",
                                    submission_id=s["id"], car_model=s["model_name"])
            except Exception as e:  # a site that can't be read is reported, not hidden
                line.append(f"{source}: unread ({type(e).__name__})")
                tally[f"{source} unread"] += 1
                continue
            ls = [x for x in (r.get("listings") or []) if str(x.get("year")) == str(year)]
            exact = sum(1 for x in ls if x.get("match") == "exact")
            close = sum(1 for x in ls if x.get("match") == "wider")
            why = "" if exact or close else (" no adverts" if not r.get("listings") else " none of this trim and year")
            line.append(f"{source}: {len(r.get('listings') or [])} adverts, {exact} exact, {close} close{why}")
            tally[f"{source} {'exact' if exact else 'close only' if close else 'nothing'}"] += 1
        print(" | ".join(line))
    print("totals:", dict(sorted(tally.items())))
    return 0


if __name__ == "__main__":
    sys.exit(asyncio.run(main(int(sys.argv[1]) if len(sys.argv) > 1 else 200)))
