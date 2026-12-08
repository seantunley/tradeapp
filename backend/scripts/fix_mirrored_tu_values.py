"""One-off clean-up (#652): put TransUnion's own values back on cars whose TransUnion fields hold the second price
guide's figures.

Why
---
Until #652, every successful fetch of the supplier's second price guide (`market_values`) was also copied into the
car's TransUnion fields (`tu_values_trade`, `_retail`, `_list_price`, `_mm_code`, `_fetched_at`); so did the old
backfill_tu_values.py. On a car where that copy landed after the TransUnion lookup, the app, the cover gauge and the
Trust Report show the second guide's figures as "TransUnion".

Which cars
----------
Those whose TransUnion fields are exactly the copy: `tu_values_fetched_at` is the second guide's own `fetched_at` and
`tu_values_trade` its trade figure. A car whose TransUnion lookup was written after the copy has its own time there and
is left alone.

What it writes
--------------
TransUnion's newest priced answer that the car still has, whichever is newest:
  - its latest lookup answer (`tu_values_attempt`, kept since #553), when it had a price;
  - the quote the car was submitted with (`tu_quote_id` -> `tu_lookup_log`, #331), when it had a price;
  - else TransUnion's stored reply (`tu_values_raw`), which the copy never touched.
None of those: the copied figures are removed, so the car shows no TransUnion value rather than another guide's.
The car's valuation (`price`) and `market_values` are never changed. Each write is compare-and-set on the fields as
read, so a TransUnion lookup made meanwhile is never overwritten, and goes on the audit trail under this script's name.

Usage (dry run by default; nothing is written without --apply)
-----
    python backend/scripts/fix_mirrored_tu_values.py
    python backend/scripts/fix_mirrored_tu_values.py --reference TA-000040
    python backend/scripts/fix_mirrored_tu_values.py --apply
"""
import sys as _sys, pathlib as _pl
_sys.path.insert(0, str(_pl.Path(__file__).resolve().parents[1]))  # backend/ for docstore
import argparse  # noqa: E402
import asyncio  # noqa: E402
import os  # noqa: E402
import sys  # noqa: E402
from typing import Any, Optional  # noqa: E402

FIELDS = ("tu_values_trade", "tu_values_retail", "tu_values_list_price", "tu_values_mm_code", "tu_values_fetched_at")


def _price(v: Any) -> Optional[float]:
    """A TransUnion price as stored or as sent ("285000", 285000): None when missing, empty, zero or not a number."""
    try:
        n = float(str(v).strip()) if v is not None and str(v).strip() else None
    except ValueError:
        return None
    return n if n else None


def _mm(v: Any) -> Optional[str]:
    return str(v).strip() if v not in (None, "", "[]", "0", 0) and not isinstance(v, (list, dict)) else None


def mirrored(sub: dict) -> bool:
    """Do the car's TransUnion fields hold the second guide's copy?"""
    mv = sub.get("market_values") or {}
    return (isinstance(mv, dict) and mv.get("status") == "ok" and mv.get("fetched_at") is not None
            and sub.get("tu_values_fetched_at") == mv.get("fetched_at")
            and sub.get("tu_values_trade") == mv.get("trade_price_zar"))


def restored(sub: dict, quote: Optional[dict]) -> tuple[str, dict]:
    """(where from, the TransUnion fields to write): TransUnion's newest priced answer on record, or, with none,
    every copied field removed (None values)."""
    found: list[tuple[str, str, dict]] = []
    a = sub.get("tu_values_attempt")
    if isinstance(a, dict) and any(_price(a.get(k)) for k in ("trade", "retail", "list_price")):
        found.append((str(a.get("at") or ""), "latest TransUnion answer", {
            "tu_values_trade": _price(a.get("trade")), "tu_values_retail": _price(a.get("retail")),
            "tu_values_list_price": _price(a.get("list_price")), "tu_values_mm_code": _mm(a.get("mm_code")),
            "tu_values_fetched_at": a.get("at")}))
    if isinstance(quote, dict) and any(_price(quote.get(k)) for k in ("trade", "retail", "list_price")):
        found.append((str(quote.get("fetched_at") or ""), "submission quote", {
            "tu_values_trade": _price(quote.get("trade")), "tu_values_retail": _price(quote.get("retail")),
            "tu_values_list_price": _price(quote.get("list_price")), "tu_values_mm_code": _mm(quote.get("mm_code")),
            "tu_values_fetched_at": quote.get("fetched_at")}))
    if not found:
        vv = ((((sub.get("tu_values_raw") or {}) if isinstance(sub.get("tu_values_raw"), dict) else {})
               .get("VehicleValueInfo") or {}) or {})
        vv = vv.get("VehicleValue") if isinstance(vv, dict) else None
        vv = vv if isinstance(vv, dict) else {}
        if any(_price(vv.get(k)) for k in ("TradePrice", "RetailPrice", "NewListPrice", "ListPrice")):
            return "stored TransUnion reply", {
                "tu_values_trade": _price(vv.get("TradePrice")), "tu_values_retail": _price(vv.get("RetailPrice")),
                "tu_values_list_price": _price(vv.get("NewListPrice")) or _price(vv.get("ListPrice")),
                "tu_values_mm_code": _mm(vv.get("VehicleCode")),
                "tu_values_fetched_at": sub.get("tu_values_last_attempt_at")}
        return "no TransUnion answer: copied figures removed", dict.fromkeys(FIELDS)
    _at, source, fields = max(found, key=lambda f: f[0])
    return source, fields


async def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--apply", action="store_true", help="Write the changes (default: list them only).")
    parser.add_argument("--reference", default=None, help="Only this car (e.g. TA-000040).")
    args = parser.parse_args()

    from docstore import AsyncIOMotorClient
    client = AsyncIOMotorClient(os.environ["DATABASE_URL"])
    db = client[os.environ["DB_NAME"]]
    import governance  # late: the script sets its path and environment first
    governance.use_database(db)

    query: dict = {"market_values.status": "ok", "tu_values_trade": {"$ne": None}}
    if args.reference:
        query["reference"] = args.reference
    projection = {"_id": 0, "id": 1, "reference": 1, "market_values": 1, "tu_quote_id": 1, "tu_values_attempt": 1,
                  "tu_values_raw": 1, "tu_values_last_attempt_at": 1, **dict.fromkeys(FIELDS, 1)}
    print(f"[fix-tu] {'APPLY' if args.apply else 'DRY RUN (nothing written; --apply to write)'}"
          f"  reference={args.reference or '(all)'}")
    looked = found = written = changed_meanwhile = 0
    async for sub in db.submissions.find(query, projection):
        looked += 1
        if not mirrored(sub):
            continue
        found += 1
        quote = await db.tu_lookup_log.find_one({"id": sub["tu_quote_id"]}, {"_id": 0}) \
            if sub.get("tu_quote_id") else None
        source, fields = restored(sub, quote)
        print(f"  {sub.get('reference') or sub['id'][:8]:>12}  trade {sub.get('tu_values_trade')} -> "
              f"{fields['tu_values_trade']}, retail {sub.get('tu_values_retail')} -> {fields['tu_values_retail']}"
              f"  ({source})")
        if not args.apply:
            continue
        unset = [k for k, v in fields.items() if v is None]
        update: dict = {"$set": {k: v for k, v in fields.items() if v is not None}}
        if unset:
            update["$unset"] = dict.fromkeys(unset, "")
        if not update["$set"]:
            del update["$set"]
        # Only while the TransUnion fields are still the copy as read: a lookup made meanwhile wins.
        res = await db.submissions.update_one({"id": sub["id"], **{k: sub.get(k) for k in FIELDS}}, update)
        if res.matched_count:
            written += 1
        else:
            changed_meanwhile += 1
            print("    left alone: its TransUnion values changed meanwhile")
    print(f"[fix-tu] looked at {looked}; copied figures on {found}; written {written}"
          f"{'' if args.apply else ' (dry run)'}; changed meanwhile {changed_meanwhile}")
    return 0


if __name__ == "__main__":
    import governance  # this script's writes go on the audit trail under its own name (#297)
    sys.exit(asyncio.run(governance.run_script("fix-mirrored-tu-values", main)))
