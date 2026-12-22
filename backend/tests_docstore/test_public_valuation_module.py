"""#1459: the public valuation module is off unless PUBLIC_VALUATION_ENABLED is set. No screen uses it, and its routes
take uploads, read licence discs and build PDFs for anyone without signing in."""
from datetime import datetime, timezone

from test_api_core import auth, pytestmark, run  # noqa: F401  (pytestmark: skip without a database)

PRICED = datetime.now(timezone.utc).isoformat()
LEAD = {"id": "p1", "reference": "FB-P-000001", "status": "priced", "priced_at": PRICED, "price": 100000,
        "price_notes": None, "photos": {"front": "x" * 5000}, "seller": {"full_name": "Thandi M"},
        "vehicle": {"year": 2019, "make": "Toyota", "model": "Corolla", "mileage": 1}, "created_at": PRICED}


def test_every_route_is_absent_unless_the_module_is_switched_on(monkeypatch):
    monkeypatch.delenv("PUBLIC_VALUATION_ENABLED", raising=False)

    async def scenario(api, tokens, db):
        from routes import public_valuation
        await db.public_submissions.insert_one(dict(LEAD))
        admin, out = auth(tokens["admin"]), {}
        for state in ("off", "on"):
            if state == "on":
                monkeypatch.setenv("PUBLIC_VALUATION_ENABLED", "1")
            seen = out[state] = {}
            for route in public_valuation.router.routes:
                path = "/api" + route.path.replace("{reference}", LEAD["reference"]).replace("{sub_id}", "nope")
                method = next(iter(route.methods))
                seen[method, route.path] = (await api.request(method, path, headers=admin, json={})).json().get("detail")
        out["kept"] = await db.public_submissions.count_documents({"id": "p1"})
        return out

    out = run(monkeypatch, scenario)
    assert len(out["off"]) >= 10 and set(out["off"].values()) == {"Not Found"}
    assert "Not Found" not in out["on"].values()  # the same requests reach the module's own answers once it is on
    assert out["kept"] == 1


def test_a_link_is_checked_before_the_photos_are_read(monkeypatch):
    monkeypatch.setenv("PUBLIC_VALUATION_ENABLED", "1")

    async def scenario(api, tokens, db):
        from routes import public_valuation
        await db.public_submissions.insert_one(dict(LEAD))
        reads = []
        real = type(db.public_submissions).find_one

        async def watched(self, flt=None, projection=None, **kwargs):
            if self is db.public_submissions or getattr(self, "name", "") == "public_submissions":
                reads.append(projection)
            return await real(self, flt, projection, **kwargs)
        monkeypatch.setattr(type(db.public_submissions), "find_one", watched)
        url = f"/api/public/valuation/{LEAD['reference']}/pdf"
        bad = (await api.get(url, params={"t": "wrong"})).status_code
        good = public_valuation._sign_pdf_token(LEAD["reference"], PRICED)
        await db.public_submissions.update_one({"id": "p1"}, {"$set": {"deleted_at": PRICED}})
        deleted = (await api.get(url, params={"t": good})).status_code
        return bad, deleted, reads

    bad, deleted, reads = run(monkeypatch, scenario)
    assert (bad, deleted) == (403, 404)
    assert len(reads) == 2 and all(p and "photos" not in p and p.get("priced_at") == 1 for p in reads)
