"""#537: a tyre estimate and a recall check stay current until a field their prompt is built from changes, so they
stay in the app and the Trust Report after a deal outcome, a status change or an ownership report. The market estimate
too (#371, owner 8 Dec 2026: read only the fields it needs), with its own longer list and the delivered report orders:
an ownership report (it reads the CarTrust claim count) or a mileage change makes it stale, a deal outcome doesn't."""
import pytest

from test_ai_hardening import fake_api
from test_ai_provider import fake  # noqa: F401
from test_api_core import RECENT, URL, auth, run

pytestmark = pytest.mark.skipif(not URL, reason="DATABASE_URL not set (run via `npm run test:backend`)")
SUB = {"id": "sub-p", "dealership_id": "DA", "dealer_id": "ua", "make_name": "Suzuki", "model_name": "Jimny",
       "derivative_name": "1.5 GLX", "year": 2021, "mileage": 88000, "tyre_condition": 7,
       "vin": "JSAGJB74V00164500", "created_at": RECENT}


def _shown(db, submission_ai):
    async def read():
        return await submission_ai.current_ai_results(
            dict(await db.submissions.find_one({"id": "sub-p"}, {"_id": 0})))
    return read


def test_current_tyre_and_recall_checks_only_read_their_fields(monkeypatch):
    from routes import submission_ai
    import docstore

    async def scenario(api, tokens, db):
        await db.submissions.insert_one(dict(SUB))
        view = {"id": SUB["id"], **{k: {"input_fp": submission_ai._result_fp(k, SUB)}
                                  for k in ("tyre_estimate", "vehicle_insights")}}
        projections = []
        original = docstore.Collection.find_one

        async def check(self, filter=None, projection=None, *args, **kwargs):
            if self.name == "submissions":
                projections.append(projection)
            return await original(self, filter, projection, *args, **kwargs)

        async def unexpected(*args):
            raise AssertionError("No reports needed to validate current tyre and recall inputs")

        monkeypatch.setattr(docstore.Collection, "find_one", check)
        monkeypatch.setattr(submission_ai, "_reports", unexpected)
        shown = await submission_ai.current_ai_results(dict(view))
        assert shown == view and len(projections) == 1
        assert projections[0]["tyre_condition"] and projections[0]["mileage"]
        assert not {"photos", "reports", "license_disk_photo"} & projections[0].keys()

    run(monkeypatch, scenario)


@pytest.mark.parametrize("change, tyre_kept, recalls_kept, market_kept", [
    ({"deal_outcome": "sold", "status": "sold", "buy_in_price": 250000}, True, True, True),  # a deal recorded
    ({"reports": {"kredo_cartrust": {"status": "completed"}}}, True, True, False),       # an ownership report arrives
    ({"tyre_condition": 3}, False, True, True),                                          # the tyres were rated again
    ({"mileage": 99000}, True, False, False),                                            # the mileage changed
    ({"derivative_name": "1.5 GA"}, False, False, False),                                # a different car
])
def test_results_stay_until_their_own_inputs_change(monkeypatch, fake, change, tyre_kept, recalls_kept, market_kept):
    from routes import submission_ai

    async def scenario(api, tokens, db):
        await db.submissions.insert_one(dict(SUB))
        fake_api(monkeypatch, [])
        dealer = auth(tokens["a"])
        tyre = await api.post("/api/submissions/sub-p/tyre-estimate", headers=dealer)
        recalls = await api.post("/api/submissions/sub-p/vehicle-insights", headers=dealer)
        market = await api.post("/api/submissions/sub-p/market-analysis", headers=dealer)
        before = await _shown(db, submission_ai)()
        await db.submissions.update_one({"id": "sub-p"}, {"$set": change})
        return tyre, recalls, market, before, await _shown(db, submission_ai)()

    tyre, recalls, market, before, after = run(monkeypatch, scenario)
    assert tyre.status_code == recalls.status_code == market.status_code == 200
    assert {"tyre_estimate", "vehicle_insights", "market_analysis"} <= set(before)
    assert ("tyre_estimate" in after) is tyre_kept
    assert ("vehicle_insights" in after) is recalls_kept
    # Its own fields only (#371): shown in full while current, never as out of date (a vehicle-only-9 estimate).
    assert (after.get("market_analysis", {}).get("prompt_version") == "vehicle-only-9") is market_kept


def test_a_result_saved_before_this_change_still_counts_while_nothing_changed(monkeypatch, fake):
    """Stored with the old whole-record fingerprint: shown while the record is unchanged, hidden after a change."""
    from routes import submission_ai

    async def scenario(api, tokens, db):
        await db.submissions.insert_one(dict(SUB))
        stored = await db.submissions.find_one({"id": "sub-p"}, {"_id": 0})
        old_fp = submission_ai._input_fp(stored, await submission_ai._reports(stored))
        await db.submissions.update_one({"id": "sub-p"}, {"$set": {"tyre_estimate": {
            "estimate": {"tyre_spec": "195/80 R15"}, "generated_at": "2026-12-01T10:00:00+00:00", "input_fp": old_fp}}})
        unchanged = await _shown(db, submission_ai)()
        await db.submissions.update_one({"id": "sub-p"}, {"$set": {"status": "sold"}})
        return unchanged, await _shown(db, submission_ai)()

    unchanged, changed = run(monkeypatch, scenario)
    assert "tyre_estimate" in unchanged and "tyre_estimate" not in changed


MARK = "ZEBRA"  # in every field that is not a prompt input: a leak shows up as this word in a prompt
PRIVATE = {"price": 777777, "price_notes": MARK, "dealer_offer": {"note": MARK}, "deal": {"note": MARK},
           "deal_outcome": MARK, "buy_in_price": 777777, "dealer_email": f"{MARK}@b.example", "dealer_phone": MARK,
           "company_name": MARK, "dealer_first_name": MARK, "submitted_by_name": MARK, "colour": MARK,
           "service_history": MARK, "accident_damage_types": [MARK], "reconditioning_items": [{"label": MARK}],
           "reports": {"kredo_cartrust": {"ownership_summary": {"timeline": [{"name": MARK}]}}},
           "license_disk": {"owner_name": MARK, "id_number": "8001015009087"}}


def _capture(monkeypatch, sent: list):
    """The faked API, recording every message each call sends."""
    import openai
    fake_api(monkeypatch, [])
    base = openai.AsyncOpenAI

    class Capture(base):
        async def create(self, model, messages, **kw):
            sent.extend(str(m.get("content") if isinstance(m, dict) else m) for m in messages)
            return await super().create(model, messages, **kw)

    monkeypatch.setattr(openai, "AsyncOpenAI", Capture)


@pytest.mark.parametrize("path", ["tyre-estimate", "vehicle-insights"])
def test_the_real_prompts_carry_their_inputs_and_nothing_private(monkeypatch, fake, path):
    """Review of #538: the prompt actually sent, with private data in every other field of the car."""
    async def scenario(api, tokens, db):
        await db.submissions.insert_one({**SUB, **PRIVATE})
        sent: list = []
        _capture(monkeypatch, sent)
        res = await api.post(f"/api/submissions/sub-p/{path}", headers=auth(tokens["a"]))
        return res, "\n".join(sent)

    res, prompt = run(monkeypatch, scenario)
    assert res.status_code == 200 and prompt
    assert MARK not in prompt and "777777" not in prompt and "8001015009087" not in prompt
    for value in ("Suzuki", "Jimny", "1.5 GLX", "2021"):
        assert value in prompt, value
    assert ("88000" in prompt) is (path == "vehicle-insights")   # mileage: the recall check's input only
    assert ("7 / 10" in prompt) is (path == "tyre-estimate")     # tyre condition: the tyre estimate's only


def test_the_trust_report_prints_them_after_a_deal_and_drops_them_after_their_inputs_change(monkeypatch, fake):
    """Review of #538: the PDF itself, through the download route."""
    import io
    import pdfplumber

    def text(pdf: bytes) -> str:
        with pdfplumber.open(io.BytesIO(pdf)) as doc:
            return "\n".join(p.extract_text() or "" for p in doc.pages)

    async def scenario(api, tokens, db):
        await db.submissions.insert_one(dict(SUB))
        fake_api(monkeypatch, [])
        dealer = auth(tokens["a"])
        await api.post("/api/submissions/sub-p/tyre-estimate", headers=dealer)
        await api.post("/api/submissions/sub-p/vehicle-insights", headers=dealer)
        await db.submissions.update_one({"id": "sub-p"}, {"$set": {"deal_outcome": "sold", "buy_in_price": 250000}})
        after_deal = await api.get("/api/submissions/sub-p/valuation.pdf", headers=dealer)
        await db.submissions.update_one({"id": "sub-p"}, {"$set": {"tyre_condition": 2, "mileage": 99000}})
        after_inputs = await api.get("/api/submissions/sub-p/valuation.pdf", headers=dealer)
        return after_deal, after_inputs

    after_deal, after_inputs = run(monkeypatch, scenario)
    assert after_deal.status_code == after_inputs.status_code == 200
    deal, inputs = text(after_deal.content), text(after_inputs.content)
    assert "TYRE REPLACEMENT ESTIMATE" in deal and "RECALLS AND KNOWN ISSUES" in deal
    assert "not an official recall check" in deal
    assert "TYRE REPLACEMENT ESTIMATE" not in inputs and "RECALLS AND KNOWN ISSUES" not in inputs


def test_when_the_reports_cannot_be_read_only_results_built_from_them_are_hidden(monkeypatch, fake):
    """Review of #538, the intended behaviour: the tyre estimate and recall check are not built from the reports, so
    they stay shown (and can still be made) when the reports can't be read; market analysis, built from them, is
    hidden (fail closed) and can't be made."""
    from routes import submission_ai

    async def scenario(api, tokens, db):
        await db.submissions.insert_one(dict(SUB))
        fake_api(monkeypatch, [])
        dealer = auth(tokens["a"])
        for path in ("tyre-estimate", "vehicle-insights", "market-analysis"):
            await api.post(f"/api/submissions/sub-p/{path}", headers=dealer)

        class ReportsDown:
            def __getattr__(self, name):
                if name == "report_orders":
                    raise ConnectionError("down")
                return getattr(db, name)

            def __getitem__(self, name):
                return getattr(self, name)

        monkeypatch.setattr(submission_ai, "db", ReportsDown())
        shown = await _shown(db, submission_ai)()
        tyre_again = await api.post("/api/submissions/sub-p/tyre-estimate", headers=auth(tokens["admin"]))
        market_again = await api.post("/api/submissions/sub-p/market-analysis", headers=auth(tokens["admin"]))
        return shown, tyre_again, market_again

    shown, tyre_again, market_again = run(monkeypatch, scenario)
    assert "tyre_estimate" in shown and "vehicle_insights" in shown
    assert "market_analysis" not in shown
    assert tyre_again.status_code == 200 and market_again.status_code == 503


def test_the_prompts_read_only_their_listed_fields():
    """The fingerprint and the prompt read the same fields: _prompt_inputs is the only way the car reaches them."""
    import inspect
    import re
    from routes import submission_ai
    for name in ("tyre_estimate", "vehicle_insights"):
        src = inspect.getsource(getattr(submission_ai, f"_{name}"))  # the body behind the one-at-a-time claim
        prompt = src[src.index("prompt = ("):src.index("try:", src.index("prompt = ("))]
        assert not re.search(r"\bsub(?:\[|\.get\()", prompt), name
