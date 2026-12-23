"""Private Cover Certificate authorisation, isolation, versioning and media regression tests."""
from io import BytesIO

import pdfplumber

from test_api_core import auth, pytestmark, run  # noqa: F401
from core.util import now_utc


async def active_cover(db):
    at = now_utc()
    await db.cover_offers.insert_one({"id": "cover-a", "submission_id": "sub-b",
                                      "agent_user_id": "ua", "agent_dealership_id": "DA",
                                      "status": "active", "price_zar": 257000,
                                      "created_at": at, "updated_at": at})



def test_incomplete_report_media_identifies_submission_without_publishing(monkeypatch):
    from unittest.mock import AsyncMock, Mock
    from routes import submission_pdfs as route

    async def scenario(api, tokens, db):
        await db.users.update_one({"id": "ua"}, {"$set": {"is_cover_agent": True}})
        await active_cover(db)
        log = Mock()
        monkeypatch.setattr(route, "logger", log)
        monkeypatch.setattr(route, "stored_pdf", AsyncMock(side_effect=route.photo_store.Incomplete("missing")))
        response = await api.get("/api/cover/submissions/sub-b/trust-report.pdf", headers=auth(tokens["a"]))
        assert response.status_code == 500 and "sub-b" not in response.text
        log.exception.assert_called_once_with("Trust Report media incomplete for submission %s", "sub-b")
        assert not await db.stored_documents.count_documents({"submission_id": "sub-b"})

    run(monkeypatch, scenario)


def test_cover_trust_report_is_the_covering_dealers_copy(monkeypatch):
    monkeypatch.setenv("STORED_DOCUMENTS_ENABLED", "1")
    path = "/api/cover/submissions/sub-b/trust-report.pdf"

    async def scenario(api, tokens, db):
        agent, owner = auth(tokens["a"]), auth(tokens["b"])

        async def listed_car(given=False):
            endpoint = "/api/cover/mine" if given else "/api/cover/submissions"
            response = await api.get(endpoint, headers=agent)
            assert response.status_code == 200, response.text
            cards = [card for card in response.json()["submissions"] if card["id"] == "sub-b"]
            assert len(cards) == 1, response.json()
            return cards[0]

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

        assert detail_payload["can_download_certificate"] is False
        assert (await api.get(path, headers=agent)).status_code == 403
        certificate_path = "/api/cover/submissions/sub-b/cover-certificate.pdf"
        assert (await api.get(certificate_path, headers=agent)).status_code == 403
        await active_cover(db)
        assert (await api.get(detail_path, headers=agent)).json()["can_download_certificate"] is True
        response = await api.get(certificate_path, headers=agent)
        assert response.status_code == 200, response.text
        assert "attachment" in response.headers["content-disposition"]
        assert "Cover_Certificate" in response.headers["content-disposition"]
        assert response.headers["content-type"] == "application/pdf"
        assert "no-store" in response.headers["cache-control"]
        with pdfplumber.open(BytesIO(response.content)) as pdf:
            report = "\n".join(page.extract_text() or "" for page in pdf.pages)
        assert "TRADEAPP COVER CERTIFICATE" in report and "Front bumper" in report
        assert "A Motors" in report and "R257,000.00" in report
        assert "Cover submitted / updated" in report and "cover-a" in report
        assert "TransUnion trade" in report and "R250,000.00" in report
        assert "CA432100" in report and "64046082" in report
        for private in ("private-owner@example.com", "0820107654", "R123,456.00", "COVERS RECEIVED"):
            assert private not in report
        assert await db.stored_documents.count_documents({"submission_id": "sub-b", "audience": "cover:DA:ua"}) == 0
        assert (await listed_car(given=True))["has_trust_report"] is False
        assert (await api.get(detail_path, headers=agent)).json()["has_trust_report"] is False

        owner_response = await api.get("/api/submissions/sub-b/valuation.pdf", headers=owner)
        assert owner_response.status_code == 200, owner_response.text
        assert await db.stored_documents.count_documents(
            {"submission_id": "sub-b", "kind": "valuation", "audience": "owner"}) == 1
        assert (await listed_car(given=True))["has_trust_report"] is True
        assert (await api.get(detail_path, headers=agent)).json()["has_trust_report"] is True
        assert (await api.get("/api/submissions/sub-b/valuation.pdf", headers=agent)).status_code == 403

        repeat = await api.get(path, headers=agent)
        assert repeat.status_code == 200
        with pdfplumber.open(BytesIO(repeat.content)) as pdf:
            assert "R257,000.00" in "\n".join(page.extract_text() or "" for page in pdf.pages)
        await db.cover_offers.update_one({"id": "cover-a"}, {"$set": {"price_zar": 259000, "updated_at": now_utc()}})
        revised = await api.get(certificate_path, headers=agent)
        assert revised.status_code == 200
        with pdfplumber.open(BytesIO(revised.content)) as pdf:
            revised_text = "\n".join(page.extract_text() or "" for page in pdf.pages)
        assert "R259,000.00" in revised_text and "R257,000.00" not in revised_text
        assert await db.stored_documents.count_documents({"submission_id": "sub-b", "kind": "valuation:cover-certificate"}) == 0
        for status in ("withdrawn", "expired", "declined", "cancelled"):
            await db.cover_offers.update_one({"id": "cover-a"}, {"$set": {"status": status}})
            assert (await api.get(path, headers=agent)).status_code == 403
            assert (await api.get(certificate_path, headers=agent)).status_code == 403
        await db.cover_offers.update_one({"id": "cover-a"}, {"$set": {"status": "active", "agent_dealership_id": "DB"}})
        assert (await api.get(certificate_path, headers=agent)).status_code == 403
        await db.cover_offers.update_one({"id": "cover-a"}, {"$set": {"agent_dealership_id": "DA", "expired_at": now_utc()}})
        assert (await api.get(certificate_path, headers=agent)).status_code == 403
        await db.cover_offers.update_one({"id": "cover-a"}, {"$unset": {"expired_at": ""}})
        await db.submissions.update_one({"id": "sub-b"}, {"$set": {"status": "priced", "created_at": "2020-01-01T12:00:00Z"}})
        assert (await api.get(certificate_path, headers=agent)).status_code == 403

    run(monkeypatch, scenario)


def test_cover_trust_report_shows_the_ownership_history(monkeypatch):
    """#1124: the covering dealer's copy carries the ownership history the loading dealer's copy prints: names,
    status and dates, never an ID number typed into a name."""
    async def scenario(api, tokens, db):
        agent = auth(tokens["a"])
        await db.users.update_many({"id": {"$in": ["ua", "ub"]}}, {"$set": {"is_cover_agent": True}})
        await active_cover(db)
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


def test_cover_report_only_fetches_displays_on_a_build(monkeypatch):
    """An authorisation recheck still reads the manifest, never a second set of display bytes."""
    monkeypatch.setenv("STORED_DOCUMENTS_ENABLED", "1")

    async def scenario(api, tokens, db):
        from PIL import Image
        from core import photo_store
        from routes import submission_pdfs

        blobs, reads, renders = {}, [], []

        def entry(colour):
            buf = BytesIO()
            Image.new("RGB", (12, 12), colour).save(buf, format="PNG")
            key = photo_store._key("display", buf.getvalue())
            blobs[key] = (buf.getvalue(), "image/png")
            return {"display": {"key": key, "type": "image/png"}}

        front, rear, hidden = entry("red"), entry("green"), entry("blue")
        item = {"area": "Front bumper", "category": "Bodywork", "amount_zar": 2500}
        slots = {"front": front, "rear": rear, "private": hidden}
        recon = {"line": photo_store._line_id(item), "photos": [front]}

        async def manifest(sub_id, fields):
            assert sub_id == "sub-b" and set(fields) == {"photos", "reconditioning_items"}
            return {"photos": {"slots": dict(slots)}, "reconditioning_items": {"lines": [dict(recon)]}}

        async def get_many(keys):
            reads.append(set(keys))
            return {key: blobs[key] for key in reads[-1]}

        async def render(car, reports, *, expired, cover_agent, certificate, sections):
            assert certificate["price_zar"] == 257000
            assert cover_agent and set(car["photos"]) == {"front", "rear"}
            assert car["reconditioning_items"][0]["photos"] == [car["photos"]["front"]]
            renders.append(car)
            return b"%PDF-test-" + str(len(renders)).encode()

        agent = auth(tokens["a"])
        path = "/api/cover/submissions/sub-b/trust-report.pdf"
        await db.users.update_one({"id": "ua"}, {"$set": {"is_cover_agent": True}})
        await active_cover(db)
        await db.submissions.update_one({"id": "sub-b"}, {"$unset": {"photos": 1},
                                                          "$set": {"reconditioning_items": [item]}})
        monkeypatch.setattr(photo_store, "_manifest", manifest)
        monkeypatch.setattr(photo_store, "_CACHE", photo_store.OrderedDict())
        monkeypatch.setattr(photo_store, "_CACHED", [0])
        monkeypatch.setattr(photo_store, "CACHE_BYTES", 1024 * 1024)
        monkeypatch.setattr(photo_store.BLOBS, "get_many", get_many)
        monkeypatch.setattr(submission_pdfs, "_build_valuation_pdf", render)

        first = await api.get(path, headers=agent)
        assert first.status_code == 200
        repeat = await api.get(path, headers=agent)
        assert repeat.status_code == 200 and repeat.content != first.content
        assert reads == [{front["display"]["key"], rear["display"]["key"]}] and len(renders) == 2

        # Swap positions without changing the key set. A fresh copy is required, even with warm displays.
        slots["front"], slots["rear"] = rear, front
        recon["photos"] = [rear]
        assert set(photo_store._CACHE) == {front["display"]["key"], rear["display"]["key"]}
        second = await api.get(path, headers=agent)
        assert second.status_code == 200 and second.content != first.content
        assert len(reads) == 1 and len(renders) == 3

        # A different key with corrupt bytes cannot be used to render or publish a new version.
        slots["rear"] = hidden
        photo_store._CACHE[hidden["display"]["key"]] = (b"changed", "image/png")
        assert (await api.get(path, headers=agent)).status_code == 500
        assert len(renders) == 3

        # A photo replacement while rendering must fail the final check before storage or release.
        photo_store._CACHE.update(blobs)

        async def render_during_change(*args, **kwargs):
            result = await render(*args, **kwargs)
            slots["rear"] = front
            return result

        monkeypatch.setattr(submission_pdfs, "_build_valuation_pdf", render_during_change)
        assert (await api.get(path, headers=agent)).status_code == 409
        assert await db.stored_documents.count_documents({"submission_id": "sub-b", "audience": "cover:DA:ua"}) == 0

    run(monkeypatch, scenario)


def test_scheduled_ownership_allows_a_snapshot_and_later_delivery_preserves_it(monkeypatch):
    import base64
    from datetime import datetime
    from functools import partial
    from routes import submission_pdfs
    from services import cartrust_ownership

    monkeypatch.setenv("STORED_DOCUMENTS_ENABLED", "1")
    # Saturday at 13:02 SAST. A new order is deferred until Monday.
    at = datetime.fromisoformat("2026-12-19T11:02:00+00:00")
    monkeypatch.setattr(submission_pdfs, "submission_report_arriving",
                        partial(submission_pdfs.submission_report_arriving, now=at))
    progress = cartrust_ownership.ownership_progress
    monkeypatch.setattr(cartrust_ownership, "ownership_progress", partial(progress, now=at))

    async def scenario(api, tokens, db):
        async def issue(report):
            await db.submissions.update_one({"id": "sub-b"}, {"$set": {"reports.kredo_cartrust": report}})
            response = await api.get("/api/submissions/sub-b/valuation.pdf", headers=auth(tokens["b"]))
            assert response.status_code == 200, response.text
            with pdfplumber.open(BytesIO(response.content)) as pdf:
                return response.content, " ".join(page.extract_text() or "" for page in pdf.pages)

        request = {"status": "pending", "ordered_at": "2026-12-19T11:01:00+00:00", "hold": {
            "open": False, "phase": 0, "resumes_at": "2026-12-21T06:00:00+00:00",
            "due_at": "2026-12-21T06:15:00+00:00", "deadline_at": "2026-12-21T06:30:00+00:00"}}
        first, text = await issue(request)
        assert "Ownership history pending" in text

        partial_pdf, text = await issue({**request, "status": "completed", "ownership_status": "not_included",
                                         "hold": {**request["hold"], "phase": 1, "open": True},
                                         "ownership_summary": {"count": 0, "timeline": [
                                             {"role": "title_holder", "name": "FIRST BANK"}]}})
        assert "Ownership history pending" in text and "FIRST BANK" in text
        assert "0 owners on record" not in text

        # The deadline alone must invalidate a cached pending copy, even with no new callback.
        deadline = datetime.fromisoformat(request["hold"]["deadline_at"])
        monkeypatch.setattr(cartrust_ownership, "ownership_progress", partial(progress, now=deadline))
        elapsed = await api.get("/api/submissions/sub-b/valuation.pdf", headers=auth(tokens["b"]))
        assert elapsed.status_code == 200
        with pdfplumber.open(BytesIO(elapsed.content)) as pdf:
            assert "Ownership history pending" not in " ".join(page.extract_text() or "" for page in pdf.pages)

        latest, text = await issue({"status": "completed", "ownership_status": "populated",
                                    "ownership_summary": {"count": 1, "timeline": [
                                        {"role": "owner", "name": "JANE OWNER"}]}})
        assert "JANE OWNER" in text and "Ownership history pending" not in text
        versions = await db.stored_documents.find({"submission_id": "sub-b", "kind": "valuation", "audience": "owner"},
                                                  {"stored.pdf_b64": 1}).sort("version", 1).to_list(None)
        assert [base64.b64decode(row["stored"]["pdf_b64"]) for row in versions] == [first, partial_pdf, elapsed.content, latest]

    run(monkeypatch, scenario)
