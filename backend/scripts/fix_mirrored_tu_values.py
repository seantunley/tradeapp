"""One-off clean-up (#652): put TransUnion's own values back on cars whose TransUnion fields hold the second price
guide's figures.

Why
---
Until #652, every successful fetch of the supplier's second price guide (`market_values`) was also copied into the
car's TransUnion fields (`tu_values_trade`, `_retail`, `_list_price`, `_mm_code`, `_fetched_at`), as was the old
backfill_tu_values.py. On a car where that copy landed after TransUnion's own values, the app, the cover gauge and the
Trust Report show the second guide's figures as "TransUnion".

Before --apply
--------------
Only once every server runs #653 (nothing still copies), after the dry run has been looked at, and with a database
backup. --apply needs --backup: a file outside the repository, in a folder only the operator can read. Each car's five
fields and input key, before and after, are written there and flushed to disk before the car is changed. The file is
created 0600 (owner only). It is **sensitive**: an input key contains the car's VIN and registration. Keep it only
until the result has been checked (at most 30 days), then delete it. Nothing printed by this script contains a key.

How each car with TransUnion figures is classed
-----------------------------------------------
- **copy** (checked first): all five fields are exactly the current second guide's (trade, retail, list price, M&M
  code, fetched_at), even if its prices happen to equal TransUnion's.
- **genuine:** all five fields are exactly one of TransUnion's own answers on record (left alone).
- **uncertain:** TransUnion's prices, but another date or M&M code than any answer on record. Listed, never written.
- **unexplained:** neither, e.g. a copy from an earlier fetch of the guide that has since been replaced. Listed for
  someone to look at; never written.

What a copy gets back
---------------------
TransUnion's newest priced answer that can be dated, with the inputs it was for (`tu_values_valued_key`), so the app's
and the report's "no current value" rule (#571) keeps working:
  - the latest lookup answer (`tu_values_attempt`), when it had a price: its time and its key;
  - the quote the car was submitted with (`tu_quote_id` -> `tu_lookup_log`): its time, and its key rebuilt from its
    own inputs exactly as routes/market_values._tu_key builds a key;
  - whichever of those two is newer.
Neither priced: TransUnion's stored reply (`tu_values_raw`, the last priced car lookup, which the copy never touched),
with the key written beside it, and **no** time, since when it came is not on record (never a later attempt's time).
If both a quote and a different stored reply exist, which is newer can't be told: the car is listed as ambiguous and
not written. With no TransUnion answer at all, the copied fields are removed, with any input key left from before.
The car's valuation (`price`) and `market_values` are never changed. Each write is compare-and-set on the five fields
and their provenance (the latest answer's time and key, the valued key, the quote id, the guide's fetch time, the last
attempt), so anything TransUnion wrote meanwhile wins; and goes on the audit trail under this script's name.

Usage (dry run by default)
-----
    python backend/scripts/fix_mirrored_tu_values.py
    python backend/scripts/fix_mirrored_tu_values.py --reference TA-000040
    python backend/scripts/fix_mirrored_tu_values.py --apply [--backup path.jsonl]
"""
import sys as _sys, pathlib as _pl
_sys.path.insert(0, str(_pl.Path(__file__).resolve().parents[1]))  # backend/ for docstore
import argparse  # noqa: E402
import asyncio  # noqa: E402
import json  # noqa: E402
import math  # noqa: E402
import os  # noqa: E402
import sys  # noqa: E402
from typing import Any, Optional  # noqa: E402

FIELDS = ("tu_values_trade", "tu_values_retail", "tu_values_list_price", "tu_values_mm_code", "tu_values_fetched_at")
COPIED_FROM = dict(zip(FIELDS, ("trade_price_zar", "retail_price_zar", "new_list_price_zar", "mm_code", "fetched_at")))
# Compare-and-set: the five fields and where they came from, as read.
FENCE = (*FIELDS, "tu_values_valued_key", "tu_values_attempt.at", "tu_values_attempt.key", "tu_quote_id",
         "market_values.fetched_at", "tu_values_last_attempt_at")


def _price(v: Any) -> Optional[float]:
    """A price as stored or as TransUnion sent it: a finite positive number, else None."""
    try:
        n = float(str(v).strip()) if v is not None and not isinstance(v, bool) and str(v).strip() else None
    except ValueError:
        return None
    return n if n is not None and math.isfinite(n) and n > 0 else None


def _mm(v: Any) -> Optional[str]:
    return str(v).strip() if v not in (None, "", "[]", "0", 0) and not isinstance(v, (list, dict)) else None


def _at(doc: dict, path: str) -> Any:
    for part in path.split("."):
        doc = doc.get(part) if isinstance(doc, dict) else None
    return doc


def _figures(f: dict) -> tuple:
    return tuple(_price(f.get(k)) for k in ("tu_values_trade", "tu_values_retail", "tu_values_list_price"))


def _private(path: str):
    """The backup file, opened to append, readable and writable by its owner only (0600). It holds input keys, which
    contain the VIN and registration: sensitive."""
    fd = os.open(path, os.O_WRONLY | os.O_APPEND | os.O_CREAT, 0o600)
    os.chmod(path, 0o600)  # also when it already existed
    return os.fdopen(fd, "a", encoding="utf-8", newline="")


def quote_key(q: dict) -> str:
    """A quote's input key, as routes/market_values._tu_key builds one from the same inputs."""
    return "|".join(map(str, (q.get("vin"), q.get("plate"), q.get("mileage"), q.get("manufacture_year"),
                              q.get("condition"), q.get("guide_year"), q.get("guide_month"))))


def sources(sub: dict, quote: Optional[dict]) -> dict:
    """TransUnion's own priced answers on record, each as the fields it would write ({} when none)."""
    out: dict = {}
    a = sub.get("tu_values_attempt")
    if isinstance(a, dict) and any(_price(a.get(k)) for k in ("trade", "retail", "list_price")):
        out["latest TransUnion answer"] = {
            "tu_values_trade": _price(a.get("trade")), "tu_values_retail": _price(a.get("retail")),
            "tu_values_list_price": _price(a.get("list_price")), "tu_values_mm_code": _mm(a.get("mm_code")),
            "tu_values_fetched_at": a.get("at"), "tu_values_valued_key": a.get("key")}
    if isinstance(quote, dict) and any(_price(quote.get(k)) for k in ("trade", "retail", "list_price")):
        out["submission quote"] = {
            "tu_values_trade": _price(quote.get("trade")), "tu_values_retail": _price(quote.get("retail")),
            "tu_values_list_price": _price(quote.get("list_price")), "tu_values_mm_code": _mm(quote.get("mm_code")),
            "tu_values_fetched_at": quote.get("fetched_at"), "tu_values_valued_key": quote_key(quote)}
    raw = sub.get("tu_values_raw")
    vv = _at(raw, "VehicleValueInfo.VehicleValue") if isinstance(raw, dict) else None
    if isinstance(vv, dict) and any(_price(vv.get(k)) for k in ("TradePrice", "RetailPrice", "NewListPrice",
                                                                 "ListPrice")):
        out["stored TransUnion reply"] = {
            "tu_values_trade": _price(vv.get("TradePrice")), "tu_values_retail": _price(vv.get("RetailPrice")),
            "tu_values_list_price": _price(vv.get("NewListPrice")) or _price(vv.get("ListPrice")),
            "tu_values_mm_code": _mm(vv.get("VehicleCode")),
            "tu_values_fetched_at": None,  # when it came is not on record: unknown, never a later attempt's time
            "tu_values_valued_key": sub.get("tu_values_valued_key")}  # written with it; the copy never touched it
    return out


def _same(sub: dict, source: dict) -> bool:
    """The car's five fields are exactly this source's: figures, M&M code and time."""
    return (_figures(sub) == _figures(source) and _mm(sub.get("tu_values_mm_code")) == source["tu_values_mm_code"]
            and sub.get("tu_values_fetched_at") == source["tu_values_fetched_at"])


def classify(sub: dict, quote: Optional[dict]) -> tuple[str, str, Optional[dict]]:
    """(class, why, the fields to write or None). Classes: copy, genuine, uncertain, unexplained, ambiguous, none.
    The exact copy is checked first, so a copy whose prices happen to equal TransUnion's is still a copy (its date,
    M&M code and key are the guide's). Genuine only when all five fields are exactly one TransUnion answer's; the same
    prices with another date or M&M code are uncertain, listed, never certified."""
    found = sources(sub, quote)
    mv = sub.get("market_values") or {}
    copy = (isinstance(mv, dict) and mv.get("status") == "ok" and mv.get("fetched_at") is not None
            and all(sub.get(f) == mv.get(m) for f, m in COPIED_FROM.items()))
    figures = _figures(sub)
    if not copy:
        if not any(figures):
            return "none", "", None
        if any(_same(sub, f) for f in found.values()):
            return "genuine", "TransUnion's own answer", None
        if any(_figures(f) == figures for f in found.values()):
            return "uncertain", "TransUnion's prices, but another date or M&M code than any answer on record", None
        return "unexplained", "neither TransUnion's answer on record nor the current guide's copy", None
    dated = {k: v for k, v in found.items() if v["tu_values_fetched_at"]}
    if dated:
        source = max(dated, key=lambda k: str(dated[k]["tu_values_fetched_at"]))
        raw = found.get("stored TransUnion reply")
        if source == "submission quote" and raw and "latest TransUnion answer" not in dated \
                and _figures(raw) != _figures(dated[source]):
            return "ambiguous", "a submission quote and a different stored reply: which is newer isn't known", None
        return "copy", source, dated[source]
    if "stored TransUnion reply" in found:
        return "copy", "stored TransUnion reply (time unknown)", found["stored TransUnion reply"]
    # The copied fields, and any input key left from an earlier lookup: nothing describes the car's inputs any more.
    return "copy", "no TransUnion answer: copied figures removed", dict.fromkeys((*FIELDS, "tu_values_valued_key"))


async def fix(db, apply: bool = False, reference: Optional[str] = None, backup: Optional[str] = None,
              log=print) -> dict:
    """Class every car with TransUnion figures; with `apply`, write each copy's fields back (compare-and-set) and a
    line per car to `backup`. Returns the counts and the cars listed for someone to look at."""
    query: dict = {"$or": [{f: {"$ne": None}} for f in FIELDS[:3]]}
    if reference:
        query["reference"] = reference
    projection = {"_id": 0, "id": 1, "reference": 1, "market_values": 1, "tu_quote_id": 1, "tu_values_attempt": 1,
                  "tu_values_raw": 1, "tu_values_last_attempt_at": 1, "tu_values_valued_key": 1,
                  **dict.fromkeys(FIELDS, 1)}
    out = {"looked": 0, "copies": 0, "written": 0, "changed_meanwhile": 0, "review": []}
    async for sub in db.submissions.find(query, projection):
        out["looked"] += 1
        quote = await db.tu_lookup_log.find_one({"id": sub["tu_quote_id"]}, {"_id": 0}) \
            if sub.get("tu_quote_id") else None
        kind, why, fields = classify(sub, quote)
        name = sub.get("reference") or sub["id"][:8]
        if kind in ("uncertain", "unexplained", "ambiguous"):
            out["review"].append((name, kind, why))
            log(f"  {name:>12}  LOOK AT: {kind}: {why} (trade {sub.get('tu_values_trade')})")
            continue
        if kind != "copy":
            continue
        out["copies"] += 1
        log(f"  {name:>12}  trade {sub.get('tu_values_trade')} -> {fields['tu_values_trade']}, retail "
            f"{sub.get('tu_values_retail')} -> {fields['tu_values_retail']}  ({why})")
        if not apply:
            continue
        unset = [k for k, v in fields.items() if v is None]
        update: dict = {}
        if any(v is not None for v in fields.values()):
            update["$set"] = {k: v for k, v in fields.items() if v is not None}
        if unset:
            update["$unset"] = dict.fromkeys(unset, "")
        if backup:  # written and flushed to disk before the car is changed
            with _private(backup) as fh:
                fh.write(json.dumps({"id": sub["id"], "reference": sub.get("reference"), "source": why,
                                     "before": {k: sub.get(k) for k in (*FIELDS, "tu_values_valued_key")},
                                     "after": fields}, default=str) + "\n")
                fh.flush()
                os.fsync(fh.fileno())
        res = await db.submissions.update_one({"id": sub["id"], **{p: _at(sub, p) for p in FENCE}}, update)
        if res.matched_count:
            out["written"] += 1
        else:
            out["changed_meanwhile"] += 1
            log("    left alone: its TransUnion values changed meanwhile")
    return out


async def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--apply", action="store_true", help="Write the changes (default: list them only).")
    parser.add_argument("--reference", default=None, help="Only this car (e.g. TA-000040).")
    parser.add_argument("--backup", default=None,
                        help="Required with --apply: the backup file, outside the repository, in a private folder.")
    args = parser.parse_args()
    if args.apply and not args.backup:
        parser.error("--apply needs --backup <file> (sensitive: outside the repository, in a private folder)")

    from docstore import AsyncIOMotorClient
    db = AsyncIOMotorClient(os.environ["DATABASE_URL"])[os.environ["DB_NAME"]]
    import governance  # late: the script sets its path and environment first
    governance.use_database(db)
    print(f"[fix-tu] {'APPLY, backup ' + args.backup if args.apply else 'DRY RUN (nothing written; --apply to write)'}"
          f"  reference={args.reference or '(all)'}")
    out = await fix(db, args.apply, args.reference, args.backup if args.apply else None)
    print(f"[fix-tu] looked at {out['looked']}; copies {out['copies']}; written {out['written']}"
          f"{'' if args.apply else ' (dry run)'}; changed meanwhile {out['changed_meanwhile']}; "
          f"to look at {len(out['review'])}")
    return 0


if __name__ == "__main__":
    import governance  # this script's writes go on the audit trail under its own name (#297)
    sys.exit(asyncio.run(governance.run_script("fix-mirrored-tu-values", main)))
