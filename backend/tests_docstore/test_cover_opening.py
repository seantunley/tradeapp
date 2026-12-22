"""Give Cover detail, revisioned card, scope checks and live certificate controls (#1454)."""
import docstore
import governance
from test_api_core import RECENT, auth, pytestmark, run  # noqa: F401
from test_session_renew import sign_in


def test_opening_has_only_allowlisted_summary_and_still_needs_fresh_permissions(monkeypatch):
    from routes import cover
    from core import photo_store

    async def scenario(api, tokens, db):
        monkeypatch.setattr(docstore, "AUDIT_HOOK", governance.change_entries)
        await db.users.update_many({"id": {"$in": ["ua", "ub"]}}, {"$set": {"is_cover_agent": True}})
        agent = auth(await sign_in(api, db))
        path = "/api/cover/submissions/sub-b"
        private = "private-sentinel"
        await db.submissions.update_one({"id": "sub-b"}, {"$set": {
            "cover_revision": 4, "unseen": True, "overall_condition": "Excellent",
            "reconditioning_total_zar": 1750, "dealer_email": private, "dealer_offer_zar": 123456,
            "reconditioning_items": [{"area": "Bumper", "amount_zar": 1750, "note": private}],
        }})
        await db.cover_offers.insert_one({"id": "theirs", "submission_id": "sub-b", "agent_user_id": "other",
                                         "status": "active", "price_zar": 987654})
        await db.stored_documents.insert_one({"submission_id": "sub-b", "kind": "valuation",
                                              "audience": "owner", "stored": private})
        await db.report_orders.insert_many([
            {"id": str(i), "submission_id": "sub-b", "status": "delivered", "type": "sample", "name": "Demo",
             "result_data": {"phone": private}} for i in range(54)])
        entry = {"display": {"key": "display/" + "a" * 40, "type": "image/webp", "w": 20, "h": 20}}
        await db[photo_store.MEDIA].insert_one({"id": "sub-b", "photos": {"slots": {"front": entry,
            "private": {"display": {"key": private}}}}, "license_disk_photo": entry})

        async def card():
            page = await api.get("/api/cover/submissions?worklist=1&personal=1&window=40&first_picture=1&visit=1",
                                 headers=agent)
            assert page.status_code == 200, page.text
            return page.json()["submissions"][0]

        row = await card()
        assert row["opening_revision"] == 4 and row["unseen"] is True and row["reconditioning_total_zar"] == 1750
        assert not row.keys() & {"cover_revision", "reconditioning_items", "photos", "report_orders", "dealer_offer_zar"}
        assert private not in str(row) and "987654" not in str(row)
        await db.submissions.update_one({"id": "sub-b"}, {"$set": {"cover_revision": True, "unseen": "bad"}})
        assert "opening_revision" not in await card()
        await db.submissions.update_one({"id": "sub-b"}, {"$set": {"cover_revision": 5, "unseen": False}})

        with monkeypatch.context() as m:
            m.setattr("core.auth.sign_photo_grant", lambda *a: "synthetic")
            fast = await api.get(path, headers=agent)
            assert fast.status_code == 200, fast.text
            payload = fast.json()
            assert payload["cover_revision"] == 5 and payload["submission"]["unseen"] is False
            assert payload["has_trust_report"] and len(payload["report_orders"]) == 50
            assert set(payload["submission"]["photos"]) == {"front"}
            assert private not in fast.text and "987654" not in fast.text
            assert not payload["my_cover"] and not payload["can_download_certificate"]
            async def fallback(*args):
                return None
            m.setattr(cover, "_detail_snapshot", fallback)
            assert (await api.get(path, headers=agent)).json() == payload

        assert await db.cover_vehicle_views.count_documents({}) == 0
        assert (await api.get(path, headers=auth(tokens["b"]))).status_code == 403
        assert (await api.get(path, headers={**agent, "X-Session-Family": "different"})).status_code == 409
        await db.submissions.update_one({"id": "sub-b"}, {"$set": {"retracted": True}})
        assert (await api.get(path, headers=agent)).status_code == 404
        assert (await api.get(path + "?meta=1", headers=agent)).status_code == 404
        assert (await api.put("/api/cover/views/sub-b", headers=agent)).status_code == 404
        await db.users.update_one({"id": "ua"}, {"$set": {"active": False}})
        assert (await api.get(path, headers=agent)).status_code == 401
        assert await db.cover_vehicle_views.count_documents({}) == 0

    run(monkeypatch, scenario)


def test_read_never_writes_a_view_or_authorises_a_stale_price(monkeypatch):
    async def scenario(api, tokens, db):
        monkeypatch.setattr(docstore, "AUDIT_HOOK", governance.change_entries)
        await db.users.update_one({"id": "ua"}, {"$set": {"is_cover_agent": True}})
        h = auth(tokens["a"])
        path = "/api/cover/submissions/sub-b"
        viewed = {"collection": "cover_vehicle_views"}
        assert (await api.get(path, headers=h)).status_code == 200
        assert await db.audit_events.count_documents(viewed) == 0
        assert await db.cover_vehicle_views.count_documents({}) == 0
        for _ in range(2):
            assert (await api.put("/api/cover/views/sub-b", headers=h)).status_code == 200
        assert await db.cover_vehicle_views.count_documents({"user_id": "ua", "dealership_id": "DA"}) == 1
        assert await db.audit_events.count_documents(viewed) == 1
        await db.submissions.update_one({"id": "sub-b"}, {"$set": {"cover_revision": 1}})
        stale = await api.post("/api/submissions/sub-b/covers", headers=h,
                               json={"price_zar": 235000, "cover_revision": 0})
        assert stale.status_code == 409 and "condition changed" in stale.text
        assert await db.cover_offers.count_documents({"submission_id": "sub-b"}) == 0

    run(monkeypatch, scenario)


def test_offer_and_certificate_follow_the_current_account(monkeypatch):
    async def scenario(api, tokens, db):
        await db.users.update_one({"id": "ua"}, {"$set": {"is_cover_agent": True}})
        path = "/api/cover/submissions/sub-b"
        await db.cover_offers.insert_one({"submission_id": "sub-b", "agent_user_id": "ua", "id": "a1",
            "agent_dealership_id": "DA", "status": "active", "price_zar": 250000, "created_at": RECENT})
        h = auth(tokens["a"])
        for expected in (True, False):
            for suffix in ("?meta=1", ""):
                response = await api.get(path + suffix, headers=h)
                assert response.status_code == 200
                data = response.json()
                assert data["can_download_certificate"] is expected and data["my_cover"]["id"] == "a1"
                if suffix:
                    assert set(data) == {"my_cover", "cover_revision", "can_place_cover", "can_download_certificate"}
            await db.cover_offers.update_one({"id": "a1"}, {"$set": {"status": "cancelled"}})
        await db.users.update_one({"id": "ua"}, {"$set": {"is_cover_agent": False}})
        assert (await api.get(path, headers=h)).status_code == 403

    run(monkeypatch, scenario)


def test_detail_validates_tyre_and_recall_inputs_from_its_own_snapshot(monkeypatch):
    from routes import submission_ai

    async def scenario(api, tokens, db):
        await db.users.update_one({"id": "ua"}, {"$set": {"is_cover_agent": True}})
        h = auth(tokens["a"])
        path = "/api/cover/submissions/sub-b"
        sub = await db.submissions.find_one({"id": "sub-b"})
        sub.update(mileage=12000, tyre_condition=7)
        results = {
            "tyre_estimate": {"estimate": {"total_replacement_estimate_zar": 5200}},
            "vehicle_insights": {"insights": {"recalls": [{"title": "Test recall"}]}},
        }
        for key, result in results.items():
            result.update(input_fp=submission_ai._result_fp(key, sub), prompt_version="vehicle-only-8")
        await db.submissions.update_one({"id": "sub-b"}, {"$set": {**results, "mileage": 12000, "tyre_condition": 7}})

        async def read():
            response = await api.get(path, headers=h)
            assert response.status_code == 200, response.text
            return response.json()["submission"]

        original = docstore.Collection.find_one

        async def check(self, *args, **kwargs):
            assert self.name != "submissions", "A second vehicle read should be unnecessary"
            return await original(self, *args, **kwargs)

        with monkeypatch.context() as m:
            m.setattr(docstore.Collection, "find_one", check)
            car = await read()
            assert car["tyre_estimate"]["estimate"]["total_replacement_estimate_zar"] == 5200
            assert car["vehicle_insights"]["insights"]["recalls"][0]["title"] == "Test recall"
        await db.submissions.update_one({"id": "sub-b"}, {"$set": {"mileage": 13000}})
        car = await read()
        assert "vehicle_insights" not in car and "tyre_estimate" in car
        await db.submissions.update_one({"id": "sub-b"}, {"$set": {"mileage": 12000, "tyre_condition": 2}})
        car = await read()
        assert "vehicle_insights" in car and "tyre_estimate" not in car

    run(monkeypatch, scenario)
