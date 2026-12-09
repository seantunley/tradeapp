from test_api_core import auth, run, pytestmark  # noqa: F401

def test_preview_is_scoped_and_contains_only_read_only_fields(monkeypatch):
    async def scenario(api, tokens, db):
        await db.users.update_one({"id": "ua"}, {"$set": {"is_cover_agent": True}})
        await db.users.update_one({"id": "ub"}, {"$set": {"is_cover_agent": True}})
        await db.submissions.update_one({"id": "sub-b"}, {"$set": {"photos": {"front": "private"}, "price": 999999, "report_orders": [{"secret": "x"}], "dealer_email": "private@example.com"}})
        path = "/api/cover/submissions/sub-b/preview"
        allowed = await api.get(path, headers=auth(tokens["a"]))
        owner = await api.get(path, headers=auth(tokens["b"]))
        await db.submissions.update_one({"id": "sub-b"}, {"$set": {"retracted": True}})
        expired = await api.get(path, headers=auth(tokens["a"]))
        await db.cover_offers.insert_one({"id": "offer", "submission_id": "sub-b", "agent_user_id": "ua", "price_zar": 1000})
        prior = await api.get(path, headers=auth(tokens["a"]))
        missing = await api.get("/api/cover/submissions/missing/preview", headers=auth(tokens["a"]))
        return allowed, owner, expired, prior, missing
    allowed, owner, expired, prior, missing = run(monkeypatch, scenario)
    assert allowed.status_code == prior.status_code == 200
    assert owner.status_code == expired.status_code == missing.status_code == 404
    assert owner.json() == expired.json() == missing.json()
    row = allowed.json()["submission"]
    assert row["id"] == "sub-b"
    assert not {"vin", "price", "photos", "report_orders", "dealer_email", "can_place_cover", "deal"} & row.keys()
    assert "no-store" in allowed.headers["cache-control"]


def test_preview_requires_cover_agent_permission(monkeypatch):
    async def scenario(api, tokens, db):
        return await api.get("/api/cover/submissions/sub-b/preview", headers=auth(tokens["a"]))
    assert run(monkeypatch, scenario).status_code == 403


def test_focused_revalidate_is_canonical_light_read_without_vendor_claim(monkeypatch):
    from routes import submissions
    calls = []
    async def vendor(sub):
        calls.append(sub["id"])
    monkeypatch.setattr(submissions, "_ensure_market_values", vendor)

    async def scenario(api, tokens, db):
        path = "/api/submissions/sub-b?light=1&revalidate=1"
        allowed = await api.get(path, headers=auth(tokens["b"]))
        refused = await api.get(path, headers=auth(tokens["a"]))
        assert allowed.status_code == 200
        assert allowed.json()["submission"]["id"] == "sub-b"
        assert refused.status_code == 403
        assert calls == []
        opened = await api.get("/api/submissions/sub-b?light=1", headers=auth(tokens["b"]))
        assert opened.status_code == 200
        assert calls == ["sub-b"]
    run(monkeypatch, scenario)
