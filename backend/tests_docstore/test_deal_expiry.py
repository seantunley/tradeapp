"""Regression: the deal-outcome expiry sweep must never touch submissions that already have an outcome.

Before the fix, a dealer's stats request (scope with both "$or" and "$and") overwrote the sweep's
"deal.done is null" condition, resetting recorded Deal Done / Sold submissions to No Deal and wiping
their prices on every dealer Home load.
"""
from conftest import use_test_db
import asyncio
import docstore
import os
import uuid
from datetime import datetime, timedelta, timezone

import pytest

URL = os.environ.get("DATABASE_URL")
pytestmark = pytest.mark.skipif(not URL, reason="DATABASE_URL not set (run via `npm run test:backend`)")


def test_dealer_scoped_sweep_keeps_recorded_outcomes(monkeypatch):
    os.environ.setdefault("JWT_SECRET", "test-only")
    os.environ.setdefault("ADMIN_PASSWORD", "test-only")
    os.environ.setdefault("DB_NAME", "unused")
    import server
    from docstore import AsyncIOMotorClient

    async def scenario():
        client = AsyncIOMotorClient(URL)
        db = client[f"t_{uuid.uuid4().hex[:10]}"]
        use_test_db(monkeypatch, db)
        old = (datetime.now(timezone.utc) - timedelta(days=40)).isoformat()
        base = {"status": "priced", "created_at": old, "dealership_id": "D1", "dealer_id": "u1"}
        await db.submissions.insert_many([
            {**base, "id": "sold", "deal": {"done": True, "sold": True, "purchase_price_zar": 100000, "sale_price_zar": 120000}},
            {**base, "id": "nodeal", "deal": {"done": False}},
            {**base, "id": "open"},  # no outcome: the only one that should expire
            {**base, "id": "other-dship", "dealership_id": "D2", "dealer_id": "u2"},
        ])
        # Exactly the scope deal_outcomes_stats builds for a dealer.
        scope = {"retracted": {"$ne": True},
                 "$or": [{"status": {"$ne": "pending"}}, {"deal.done": {"$in": [True, False]}}],
                 "$and": [{"$or": [{"dealership_id": "D1"}, {"dealer_id": "u1"}]}]}
        try:
            changed = await server.auto_expire_pending_deal_outcomes(dict(scope))
            docs = {d["id"]: d for d in await db.submissions.find({}, {"_id": 0}).to_list(None)}
            return changed, docs
        finally:
            pool = await client._pool.get()
            async with pool.acquire() as c:
                await c.execute(f'DROP SCHEMA IF EXISTS "{db._schema}" CASCADE')
            await client._pool.close()
            await docstore.close_loop_pools()  # the app's shared clients too

    changed, docs = asyncio.run(scenario())
    assert changed == 1
    assert docs["sold"]["deal"] == {"done": True, "sold": True, "purchase_price_zar": 100000, "sale_price_zar": 120000}
    assert docs["nodeal"]["deal"] == {"done": False}
    assert docs["open"]["deal"]["done"] is False and docs["open"]["deal"]["auto_expired"] is True
    assert "deal" not in docs["other-dship"]  # other dealerships untouched
