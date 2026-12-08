"""#537: a tyre estimate and a recall check stay current until a field their prompt is built from changes, so they
stay in the app and the Trust Report after a deal outcome, a status change or an ownership report. Anything else
(market analysis) still goes stale on any change."""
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


@pytest.mark.parametrize("change, tyre_kept, recalls_kept", [
    ({"deal_outcome": "sold", "status": "sold", "buy_in_price": 250000}, True, True),   # a deal recorded
    ({"reports": {"kredo_cartrust": {"status": "completed"}}}, True, True),              # an ownership report arrives
    ({"tyre_condition": 3}, False, True),                                                # the tyres were rated again
    ({"mileage": 99000}, True, False),                                                   # the mileage changed
    ({"derivative_name": "1.5 GA"}, False, False),                                       # a different car
])
def test_results_stay_until_their_own_inputs_change(monkeypatch, fake, change, tyre_kept, recalls_kept):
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
    assert "market_analysis" not in after  # built from the whole record: any change makes it stale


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


def test_the_prompts_read_only_their_listed_fields():
    """The fingerprint and the prompt read the same fields: _prompt_inputs is the only way the car reaches them."""
    import inspect
    import re
    from routes import submission_ai
    for name in ("tyre_estimate", "vehicle_insights"):
        src = inspect.getsource(getattr(submission_ai, name))
        prompt = src[src.index("prompt = ("):src.index("try:", src.index("prompt = ("))]
        assert not re.search(r"\bsub(?:\[|\.get\()", prompt), name
