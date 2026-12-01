"""The sixth #108 review's findings: one report snapshot for the prompt and the fingerprint, failing closed when it
can't be read; selection independent of storage order; freshness on every reader (the cover agent's view and the
valuation PDF, not just the detail screen); and bookkeeping (the PDF cache) never making a result look stale."""
import pytest

from test_ai_hardening import fake_api
from test_ai_provider import fake  # noqa: F401
from test_api_core import URL, auth, run

pytestmark = pytest.mark.skipif(not URL, reason="DATABASE_URL not set (run via `npm run test:backend`)")
SUB = {"id": "sub-6", "dealership_id": "DA", "dealer_id": "ua", "make_name": "VW", "model_name": "Polo",
       "derivative_name": "1.0 TSI", "year": 2020, "vin": "WVWZZZ1KZAW000001"}


def test_unreadable_reports_refuse_the_run_and_hide_results(monkeypatch, fake):
    from routes import submission_ai

    async def scenario(api, tokens, db):
        await db.submissions.insert_one(dict(SUB))
        used = []
        fake_api(monkeypatch, used)
        made = await api.post("/api/submissions/sub-6/market-analysis", headers=auth(tokens["a"]))

        class ReportsDown:
            def __getattr__(self, name):
                if name == "report_orders":
                    raise ConnectionError("down")
                return getattr(db, name)

            def __getitem__(self, name):
                return db[name]

        monkeypatch.setattr(submission_ai, "db", ReportsDown())
        again = await api.post("/api/submissions/sub-6/market-analysis", headers=auth(tokens["admin"]))
        shown = await submission_ai.current_ai_results(dict(await db.submissions.find_one({"id": "sub-6"}, {"_id": 0})))
        return made, again, shown, len(used)

    made, again, shown, calls = run(monkeypatch, scenario)
    assert made.status_code == 200
    assert again.status_code == 503 and calls == 1   # no AI call without the reports, and nothing written
    assert "market_analysis" not in shown              # fail closed: unverifiable now, so not shown


def test_report_selection_does_not_depend_on_storage_order(monkeypatch, fake):
    from routes import submission_ai

    async def scenario(api, tokens, db):
        await db.submissions.insert_one(dict(SUB))
        a = {"id": "v-a", "vin": SUB["vin"], "status": "completed", "report_type": "outvin", "completed_at": "2026-12-01",
             "result_data": {"options": ["A"]}}
        b = {**a, "id": "v-b", "result_data": {"options": ["B"]}}  # same completed_at: the id decides
        await db.vin_report_orders.insert_many([a, b])
        first = await submission_ai._reports(SUB)
        await db.vin_report_orders.delete_many({})
        await db.vin_report_orders.insert_many([b, a])
        second = await submission_ai._reports(SUB)
        return first, second

    first, second = run(monkeypatch, scenario)
    assert first == second and first["oem"]["id"] == "v-b"


def test_the_cover_view_and_the_pdf_never_show_a_stale_result(monkeypatch, fake):
    from routes import submission_pdfs

    printed = {}

    async def capture(sub, reports, **kw):
        printed.update(sub)
        return b"%PDF-1.4"

    monkeypatch.setattr(submission_pdfs, "_build_valuation_pdf", capture)

    async def scenario(api, tokens, db):
        import server
        await db.submissions.insert_one({**SUB, "dealership_id": "DB", "dealer_id": "ub", "status": "pending"})
        await db.users.insert_one({"id": "agent", "email": "agent@example.com", "role": "dealer", "dealership_id": "DA",
                                   "is_cover_agent": True, "active": True,
                                   "agreement_accepted_at": "2026-12-01T00:00:00+00:00"})
        agent = auth(server.sign_token("agent", "agent@example.com", "dealer"))
        fake_api(monkeypatch, [])
        await api.post("/api/submissions/sub-6/market-analysis", headers=auth(tokens["admin"]))
        fresh_cover = (await api.get("/api/cover/submissions/sub-6", headers=agent)).json()["submission"]
        await db.submissions.update_one({"id": "sub-6"}, {"$set": {"pdf_cache_etag": "e1", "pdf_cache_url": "u"}})
        after_pdf_cache = (await api.get("/api/cover/submissions/sub-6", headers=agent)).json()["submission"]
        await db.report_orders.insert_one({"id": "r9", "submission_id": "sub-6", "status": "delivered",
                                           "result": {"accidents": 3}})  # a report arrives after the result
        stale_cover = (await api.get("/api/cover/submissions/sub-6", headers=agent)).json()["submission"]
        await db.submissions.update_one({"id": "sub-6"}, {"$unset": {"pdf_cache_etag": "", "pdf_cache_url": ""}})
        pdf = await api.get("/api/submissions/sub-6/valuation.pdf", headers=auth(tokens["admin"]))
        return fresh_cover, after_pdf_cache, stale_cover, pdf

    fresh_cover, after_pdf_cache, stale_cover, pdf = run(monkeypatch, scenario)
    assert "market_analysis" in fresh_cover
    assert "market_analysis" in after_pdf_cache       # PDF cache bookkeeping doesn't make it look stale
    assert "market_analysis" not in stale_cover       # the cover agent doesn't see the stale valuation
    assert pdf.status_code == 200 and "market_analysis" not in printed  # nor is it printed
