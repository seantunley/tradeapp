"""The fifth #108 review's findings: reports the prompts read are part of what a result is bound to (on reuse, on
save and on every read or export), and a broken recall list is never "none known"."""
import json

import pytest

from test_ai_hardening import VALID, fake_api
from test_ai_provider import fake  # noqa: F401
from test_api_core import URL, auth, run

pytestmark = pytest.mark.skipif(not URL, reason="DATABASE_URL not set (run via `npm run test:backend`)")
SUB = {"id": "sub-r", "dealership_id": "DA", "dealer_id": "ua", "make_name": "VW", "model_name": "Polo",
       "derivative_name": "1.0 TSI", "year": 2020, "vin": "WVWZZZ1KZAW000001"}


@pytest.mark.parametrize("path, report", [
    ("market-analysis", ("report_orders", {"id": "r1", "submission_id": "sub-r", "status": "delivered",
                                           "report_type": "kredo", "result": {"accidents": 1}})),
    ("ad-blurb", ("vin_report_orders", {"id": "v1", "vin": "WVWZZZ1KZAW000001", "status": "completed",
                                        "report_type": "outvin", "result_data": {"options": [{"name": "Sunroof"}]}})),
])
def test_a_report_delivered_during_the_call_stops_the_save(monkeypatch, fake, path, report):
    async def scenario(api, tokens, db):
        await db.submissions.insert_one(dict(SUB))

        async def delivered_meanwhile():
            await db[report[0]].insert_one(report[1])  # a new row, committed while the AI answers

        fake_api(monkeypatch, [], on_call=delivered_meanwhile)
        res = await api.post(f"/api/submissions/sub-r/{path}", headers=auth(tokens["a"]))
        return res, await db.submissions.find_one({"id": "sub-r"})

    res, doc = run(monkeypatch, scenario)
    field = "market_analysis" if path == "market-analysis" else "ad_blurb"
    assert res.status_code == 409 and field not in doc


def test_a_report_corrected_after_a_result_hides_it_everywhere(monkeypatch, fake):
    async def scenario(api, tokens, db):
        await db.submissions.insert_one({**SUB, "market_values": {"status": "ok", "retail": 210000}})  # already fetched
        await db.report_orders.insert_one({"id": "r1", "submission_id": "sub-r", "status": "delivered",
                                           "result": {"accidents": 0}})
        fake_api(monkeypatch, [])
        dealer = auth(tokens["a"])
        made = await api.post("/api/submissions/sub-r/market-analysis", headers=dealer)
        before = (await api.get("/api/submissions/sub-r", headers=dealer)).json()["submission"]
        await db.report_orders.update_one({"id": "r1"}, {"$set": {"result": {"accidents": 2}}})  # corrected
        after = (await api.get("/api/submissions/sub-r", headers=dealer)).json()["submission"]
        again = await api.post("/api/submissions/sub-r/market-analysis", headers=dealer)
        from routes.submission_ai import current_ai_results
        printed = await current_ai_results({**(await db.submissions.find_one({"id": "sub-r"}, {"_id": 0}))})
        return made, before, after, again, printed

    made, before, after, again, printed = run(monkeypatch, scenario)
    assert made.status_code == 200 and "market_analysis" in before
    assert "market_analysis" not in after            # the screen no longer shows the stale valuation
    assert not again.json().get("cached")            # and it is not reused: made again from the corrected report
    assert printed.get("market_analysis", {}).get("input_fp") == again.json()["input_fp"]  # the PDF shows the new one


@pytest.mark.parametrize("insights, ok", [
    ({"recalls": [{"severity": "high"}], "common_issues": [], "buying_checklist": ["Check A"]}, False),
    ({"recalls": [{"title": "Brakes", "summary": "s"}, "junk"], "common_issues": [], "buying_checklist": ["A"]}, False),
    ({"recalls": [], "common_issues": [], "buying_checklist": []}, False),            # no useful checklist
    ({"recalls": [], "common_issues": [], "buying_checklist": ["Check A", 7]}, False),
    ({"recalls": [], "common_issues": [], "buying_checklist": ["Check the timing chain"]}, True),  # truly none known
])
def test_a_broken_recall_list_is_refused_not_none(monkeypatch, fake, insights, ok):
    async def scenario(api, tokens, db):
        await db.submissions.insert_one(dict(SUB))
        import openai
        fake_api(monkeypatch, [])
        real = openai.AsyncOpenAI

        class Insights(real):
            async def create(self, model, messages, **kw):
                resp = await super().create(model, messages, **kw)
                resp.choices[0].message.content = json.dumps(insights)
                return resp

        monkeypatch.setattr(openai, "AsyncOpenAI", Insights)
        res = await api.post("/api/submissions/sub-r/vehicle-insights", headers=auth(tokens["a"]))
        return res, await db.submissions.find_one({"id": "sub-r"})

    res, doc = run(monkeypatch, scenario)
    if ok:
        assert res.status_code == 200 and res.json()["insights"]["recalls"] == []
        assert res.json()["insights"]["verified"] is False  # model knowledge, labelled as such
    else:
        assert res.status_code == 502 and "vehicle_insights" not in doc
    assert VALID  # the shared valid answer stays a valid one
