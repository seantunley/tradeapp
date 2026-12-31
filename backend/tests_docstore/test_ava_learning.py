"""Inspection learning is opt-in per correction and private to a user and acting dealership."""
import asyncio

from test_api_core import auth, pytestmark as db_required, run
from test_business_events import _with_trail

pytestmark = db_required
PATH = "/api/inspection/learning"
ITEM = {"panel": "body_other_5", "other": "Front badge missing"}
SAVE = {"revision": 0, "item": ITEM, "target": "bonnet"}


def test_approved_terms_are_exact_scoped_and_audited(monkeypatch):
    from core import ava_settings
    from routes import inspection, ava_learning

    monkeypatch.setattr(inspection, "enabled", lambda: True)
    learned = []
    monkeypatch.setattr(ava_learning.ava_metrics, "note", lambda **stats: learned.append(stats) if "learned" in stats else None)

    async def scenario(api, tokens, db):
        a, b, admin = (auth(tokens[k]) for k in ("a", "b", "admin"))

        async def lookup(headers):
            return await api.post(PATH + "/suggestions", headers=headers, json={"items": [
                {"panel": "body_other", "other": "FRONT  badge missing"},
                {"panel": "interior_other", "other": ITEM["other"]},
                {"panel": "body_other", "other": "Rear badge missing"},
            ]})

        assert (await lookup(admin)).status_code == 403
        assert (await api.put(PATH, headers=admin, json=SAVE)).status_code == 403
        assert (await lookup(a)).json() == {"revision": 0, "count": 0, "matches": [None] * 3}
        for invalid in ({"target": "boot_99"}, {"target": "body_other"}, {"target": "interior_other_2"},
                        {"target": "detail_valet"}, {"item": {**ITEM, "other": "Phone 0123456789"}},
                        {"item": {**ITEM, "recon_zar": 200}}, {"user_id": "ub"}, {"revision": False}):
            assert (await api.put(PATH, headers=a, json={**SAVE, **invalid})).status_code == 400

        writes = await asyncio.gather(*(api.put(PATH, headers=a, json=SAVE) for _ in range(2)))
        assert sorted(response.status_code for response in writes) == [200, 409]
        assert (await lookup(a)).json() == {"revision": 1, "count": 1, "matches": ["bonnet", None, None]}
        assert (await lookup(b)).json()["count"] == 0
        # A different user in the same dealership has a separate vocabulary.
        await db.users.update_one({"id": "ub"}, {"$set": {"dealership_id": "DA"}})
        assert (await lookup(b)).json()["count"] == 0
        await db.users.update_one({"id": "ua"}, {"$set": {"dealership_id": "DB"}})
        assert (await lookup(a)).json()["count"] == 0
        await db.users.update_one({"id": "ua"}, {"$set": {"dealership_id": "DA"}})

        scope = "ava-terms:" + ava_learning._digest("ua", "DA")
        record = await db.operations_settings.find_one({"_id": scope})
        event = await db.audit_events.find_one({"entity_id": scope, "actor_id": "ua"})
        assert event and "bonnet" in str(event)
        assert "badge" not in str([record, event]).lower()
        assert next(iter(record["term_hashes"])) not in str(event)
        monkeypatch.setattr(ava_learning, "LIMIT", 1)
        extra = {**SAVE, "revision": 1, "item": {**ITEM, "other": "Trim missing"}}
        assert (await api.put(PATH, headers=a, json=extra)).status_code == 409
        assert (await api.put(PATH, headers=a, json={**SAVE, "target": None, "revision": 1})).json()["count"] == 0
        assert (await api.put(PATH, headers=a, json={**extra, "revision": 2})).json()["count"] == 1
        assert (await api.put(PATH, headers=a, json={"clear": True, "revision": 3})).json()["count"] == 0
        assert learned == [{"learned": 1}, {"learned": 1}]
        await db.operations_settings.insert_one({"_id": ava_settings.ROW, "features": {"learning": False}, "revision": 1})
        assert (await lookup(a)).status_code == 404
        assert (await api.put(PATH, headers=a, json=SAVE)).status_code == 404

    run(monkeypatch, _with_trail(scenario))
