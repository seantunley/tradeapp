"""READ-ONLY: how many bytes Postgres sends back when a dealer opens one of their cars (#546).

Counts the length of every text/bytes value in every row the database returns (the docstore's `raw`/`doc` columns and
anything else), while calling the route functions in-process exactly as the app does on opening a car, as the car's own
dealer. Prints sizes and counts only: never a value, name, number or token. Every write is refused at the driver (an
INSERT/UPDATE/DELETE raises), the market-value lookup is skipped (it may call a supplier), so nothing is changed.

    PYTHONPATH=backend python backend/scripts/measure_car_open.py
"""
from __future__ import annotations

import asyncio
import re

import asyncpg

COUNT = {"bytes": 0, "rows": 0}
_WRITE = re.compile(r"^\s*(INSERT|UPDATE|DELETE|MERGE|TRUNCATE|ALTER|DROP)\b|^\s*CREATE\s+(?!(TABLE|INDEX|SCHEMA)\s+IF\s+NOT\s+EXISTS)",
                    re.I)


def _size(v) -> int:
    if isinstance(v, (str, bytes, bytearray, memoryview)):
        return len(v)
    if isinstance(v, (list, tuple)):
        return sum(_size(x) for x in v)
    return 8 if v is not None else 0


def _count(result):
    rows = result if isinstance(result, list) else [result] if isinstance(result, asyncpg.Record) else []
    for r in rows:
        COUNT["rows"] += 1
        COUNT["bytes"] += sum(_size(v) for v in r.values())
    if not isinstance(result, (list, asyncpg.Record)):
        COUNT["bytes"] += _size(result)
    return result


def _patch():
    C = asyncpg.connection.Connection
    for name in ("fetch", "fetchrow", "fetchval", "execute", "executemany"):
        orig = getattr(C, name)

        def wrap(orig=orig, name=name):
            async def f(self, query, *args, **kw):
                if _WRITE.search(query or ""):
                    raise RuntimeError("measure_car_open is read-only: a write was refused")
                res = await orig(self, query, *args, **kw)
                return _count(res) if name.startswith("fetch") else res
            return f
        setattr(C, name, wrap())


async def _measure(label: str, coro) -> int:
    COUNT.update(bytes=0, rows=0)
    try:
        await coro
        note = ""
    except Exception as e:  # noqa: BLE001 - reported by type only
        note = f" ({type(e).__name__})"
    print(f"  {label:<42} {COUNT['bytes'] / 1024:9.1f} KB  {COUNT['rows']:3d} rows{note}")
    return COUNT["bytes"]


async def main() -> None:
    _patch()
    from core.db import db
    import routes.kredo as K
    import routes.submissions as R
    import routes.cartrust_reports as CR
    from routes import cover as CV, vehicle_reports as VR

    async def _no_lookup(sub, **_kw):
        return sub.get("market_values") or {}
    R._ensure_market_values = _no_lookup  # a supplier call; skipped
    K._ensure_market_values = _no_lookup

    async def _reload(u):  # the session re-check reads the user record again; counted, never refused
        await db.users.find_one({"id": u["id"]}, {"_id": 0})
        return u
    CR.reload_user = _reload

    subs = await db.submissions.find({}, {"_id": 0, "id": 1, "dealer_id": 1, "submitted_by_user_id": 1}).to_list(50)
    print(f"submissions: {len(subs)}")
    for n, s in enumerate(subs, 1):
        uid = s.get("dealer_id")
        print(f"car {n}:")
        COUNT.update(bytes=0, rows=0)
        user = await db.users.find_one({"id": uid}, {"_id": 0}) if uid else None
        user_bytes = COUNT["bytes"]
        if not user:
            print("  (no dealer user: skipped)")
            continue
        user.pop("password_hash", None)
        user["_session"] = {"acting": None, "writing": False}
        # the stored record itself (all of it, as one full read moves it)
        COUNT.update(bytes=0, rows=0)
        full = await db.submissions.find_one({"id": s["id"]})
        rec = COUNT["bytes"]
        fields = sorted(((k, len(str(v))) for k, v in full.items()), key=lambda kv: -kv[1])[:8]
        print(f"  record (raw+doc as stored, one read)        {rec / 1024:9.1f} KB")
        print("  largest fields: " + ", ".join(f"{k}={b / 1024:.0f}KB" for k, b in fields))
        recon = sum(len(str(p)) for it in (full.get("reconditioning_items") or []) if isinstance(it, dict)
                    for p in (it.get("photos") or []) + [it.get("photo") or ""])
        print(f"  reconditioning photos inside the record     {recon / 1024:9.1f} KB")
        print(f"  dealer's user record (read on EVERY request) {user_bytes / 1024:8.1f} KB")
        total = 0
        total += await _measure("GET /submissions/{id}?light=1", R.get_submission(s["id"], user, light=True))
        total += await _measure("GET /submissions/{id}/media", R.get_submission_media(s["id"], user))
        total += await _measure("GET /kredo/cartrust/status/{id}", CR.kredo_cartrust_status(s["id"], user))
        total += await _measure("GET /submissions/{id}/covers", CV.list_covers_for_submission(s["id"], user))
        total += await _measure("GET /submissions/{id}/reports", VR.list_submission_reports(s["id"], user))
        auth = 5 * user_bytes
        print(f"  = car open, routes only                     {total / 1024:9.1f} KB")
        print(f"  + 5 requests' sign-in check (user record)    {auth / 1024:8.1f} KB")
        print(f"  = car open, all                             {(total + auth) / 1024:9.1f} KB")
        await _measure("one full GET /submissions/{id}", R.get_submission(s["id"], user, light=False))
        await _measure("GET /submissions/{id} (light) again", R.get_submission(s["id"], user, light=True))


if __name__ == "__main__":
    asyncio.run(main())
