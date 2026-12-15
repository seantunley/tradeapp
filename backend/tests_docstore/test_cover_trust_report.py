"""Give cover's Trust Report uses the same vehicle access and projections as its detail page."""
from io import BytesIO

import pdfplumber

from test_api_core import auth, pytestmark, run  # noqa: F401


def test_cover_trust_report_is_the_covering_dealers_copy(monkeypatch):
    monkeypatch.setenv("STORED_DOCUMENTS_ENABLED", "1")
    path = "/api/cover/submissions/sub-b/trust-report.pdf"

    async def scenario(api, tokens, db):
        agent, owner = auth(tokens["a"]), auth(tokens["b"])

        async def listed_car():
            cards = (await api.get("/api/cover/submissions", headers=agent)).json()["submissions"]
            return next(card for card in cards if card["id"] == "sub-b")

        await db.submissions.update_one({"id": "sub-b"}, {"$set": {
            "license_number": "CA 432 100",
            "mm_code": "64046082",
            "tu_values_trade": 250000,
            "tu_values_retail": 300000,
            "dealer_offer_zar": 123456,
            "dealer_phone": "0820107654",
            "dealer_email": "private-owner@example.com",
            "reconditioning_items": [{"category": "Bodywork", "area": "Front bumper", "amount_zar": 2500}],
        }})
        assert (await api.get(path)).status_code == 401
        assert (await api.get(path, headers=agent)).status_code == 403
        await db.users.update_many({"id": {"$in": ["ua", "ub"]}}, {"$set": {"is_cover_agent": True}})
        assert (await api.get(path, headers=owner)).status_code == 404
        assert (await api.get("/api/submissions/sub-b/valuation.pdf", headers=agent)).status_code == 403
        detail_path = "/api/cover/submissions/sub-b"
        detail_payload = (await api.get(detail_path, headers=agent)).json()
        assert detail_payload["has_trust_report"] is False
        detail = detail_payload["submission"]
        assert detail["license_number"] == "CA432100" and detail["mm_code"] == "64046082"
        card = await listed_car()
        assert card["license_number"] == "CA432100"
        assert card["has_trust_report"] is False
        own = (await api.get("/api/submissions/my", headers=owner)).json()["submissions"]
        assert next(car for car in own if car["id"] == "sub-b")["license_number"] == "CA 432 100"

        response = await api.get(path, headers=agent)
        assert response.status_code == 200, response.text
        assert response.headers["content-type"] == "application/pdf"
        assert "no-store" in response.headers["cache-control"]
        with pdfplumber.open(BytesIO(response.content)) as pdf:
            report = "\n".join(page.extract_text() or "" for page in pdf.pages)
        assert "TRADEAPP TRUST REPORT" in report and "Front bumper" in report
        assert "TransUnion trade" in report and "R250,000.00" in report
        assert "CA432100" in report and "64046082" in report
        for private in ("private-owner@example.com", "0820107654", "R123,456.00", "COVERS RECEIVED"):
            assert private not in report
        assert await db.stored_documents.count_documents({"submission_id": "sub-b", "audience": "agent:ua"}) == 1
        assert (await listed_car())["has_trust_report"] is False
        assert (await api.get(detail_path, headers=agent)).json()["has_trust_report"] is False

        owner_response = await api.get("/api/submissions/sub-b/valuation.pdf", headers=owner)
        assert owner_response.status_code == 200, owner_response.text
        assert await db.stored_documents.count_documents(
            {"submission_id": "sub-b", "kind": "valuation", "audience": "owner"}) == 1
        assert (await listed_car())["has_trust_report"] is True
        assert (await api.get(detail_path, headers=agent)).json()["has_trust_report"] is True
        assert (await api.get("/api/submissions/sub-b/valuation.pdf", headers=agent)).status_code == 403

        await db.submissions.update_one({"id": "sub-b"}, {"$set": {"created_at": "2020-01-01T12:00:00Z"}})
        assert (await api.get(path, headers=agent)).status_code == 404  # no longer in the feed
        await db.cover_offers.insert_one({"id": "cover-a", "submission_id": "sub-b", "agent_user_id": "ua",
                                          "status": "active", "price_zar": 257000})
        assert (await api.get(path, headers=agent)).status_code == 200  # their previous cover remains viewable

    run(monkeypatch, scenario)


def test_cover_trust_report_shows_the_ownership_history(monkeypatch):
    """#1124: the covering dealer's copy carries the ownership history the loading dealer's copy prints: names,
    status and dates, never an ID number typed into a name."""
    async def scenario(api, tokens, db):
        agent = auth(tokens["a"])
        await db.users.update_many({"id": {"$in": ["ua", "ub"]}}, {"$set": {"is_cover_agent": True}})
        await db.submissions.update_one({"id": "sub-b"}, {"$set": {"reports.kredo_cartrust": {
            "status": "completed", "ordered_at": "2026-12-01T08:00:00+00:00", "ownership_status": "populated",
            "ownership_summary": {"count": 2, "last_change": "2024-03-01", "timeline": [
                {"name": "JANE OWNER 8001015009087", "kind": "current", "role": "owner", "date_iso": "2024-03-01"},
                {"name": "JOHN EARLIER", "kind": "previous", "role": "owner", "date_iso": "2020-06-15"}]}}}})
        response = await api.get("/api/cover/submissions/sub-b/trust-report.pdf", headers=agent)
        assert response.status_code == 200, response.text
        with pdfplumber.open(BytesIO(response.content)) as pdf:
            report = "\n".join(page.extract_text() or "" for page in pdf.pages)
        assert "OWNERSHIP HISTORY" in report and "JANE OWNER" in report and "JOHN EARLIER" in report
        assert "8001015009087" not in report
        detail = (await api.get("/api/cover/submissions/sub-b", headers=agent)).json()["submission"]
        assert "JANE" not in str(detail)  # the screen's view is unchanged: ownership reaches it only in the report

    run(monkeypatch, scenario)
