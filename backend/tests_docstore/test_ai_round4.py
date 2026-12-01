"""The fourth #108 review's findings: a request routed on one connection never touches another's lease, a result
is saved and reused only for exactly the submission it was built from (and never over a newer one), and an
insights answer must be a real one."""
import json
import time

import pytest

from test_ai_hardening import fake_api
from test_ai_provider import answer, chat, choose, connect, fake, make_operator  # noqa: F401
from test_api_core import URL, auth, run

pytestmark = pytest.mark.skipif(not URL, reason="DATABASE_URL not set (run via `npm run test:backend`)")


def test_a_request_routed_on_one_connection_never_touches_anothers_lease(monkeypatch, fake):
    from services import chatgpt_tokens

    async def scenario(api, tokens, db):
        await connect(api, tokens, fake, db)
        doc = await db.ai_settings.find_one({"id": "ai"})
        routed = (doc["chatgpt"]["connected_by"], doc["chatgpt"]["generation"])
        # B reconnects (near expiry, then with an expired lease of its own) after A was routed and before A's lease.
        for b_state in ({"chatgpt.expires_ts": time.time() + 60},
                        {"chatgpt.expires_ts": time.time() - 1,
                         "chatgpt.refresh_lease": {"id": "b", "until": time.time() - 1}}):
            await db.ai_settings.update_one({"id": "ai"}, {"$set": {"chatgpt.connected_by": "adm2", **b_state},
                                                           "$inc": {"chatgpt.generation": 1}})
            before = (await db.ai_settings.find_one({"id": "ai"}))["chatgpt"]
            with pytest.raises(RuntimeError) as refused:
                await chatgpt_tokens._take_lease("seen", routed)
            after = (await db.ai_settings.find_one({"id": "ai"}))["chatgpt"]
            assert "connection changed" in str(refused.value)
            assert after == before  # B's lease and state untouched
        return len([r for r in fake.requests_to("/oauth/token") if b"grant_type=refresh_token" in r.content])

    assert run(monkeypatch, scenario) == 0  # and nothing was sent


@pytest.mark.parametrize("changed", [{"accident_damage": True}, {"service_history": "None"},
                                     {"tyre_condition": "Worn"}, {"reports": {"kredo": {"retail": 1}}}])
def test_a_result_is_saved_only_for_the_submission_it_was_built_from(monkeypatch, fake, changed):
    async def scenario(api, tokens, db):
        await db.submissions.insert_one({"id": "sub-f", "dealership_id": "DA", "dealer_id": "ua", "make_name": "VW",
                                         "model_name": "Polo", "derivative_name": "1.0 TSI", "year": 2020,
                                         "accident_damage": False, "service_history": "Full"})

        async def change():
            await db.submissions.update_one({"id": "sub-f"}, {"$set": changed})

        fake_api(monkeypatch, [], on_call=change)
        res = await api.post("/api/submissions/sub-f/ad-blurb", headers=auth(tokens["a"]))
        return res, await db.submissions.find_one({"id": "sub-f"})

    res, doc = run(monkeypatch, scenario)
    assert res.status_code == 409 and "ad_blurb" not in doc


def test_a_cached_result_is_reused_only_while_the_submission_is_unchanged_and_never_overwrites_a_newer_one(monkeypatch, fake):
    async def scenario(api, tokens, db):
        await db.submissions.insert_one({"id": "sub-c", "dealership_id": "DA", "dealer_id": "ua", "make_name": "VW",
                                         "model_name": "Polo", "derivative_name": "1.0 TSI", "year": 2020})
        used = []

        async def newer_saved_meanwhile():
            if len(used) == 3:  # the third call: another generation is saved while this one runs
                await db.submissions.update_one({"id": "sub-c"}, {"$set": {"vehicle_insights.generated_at": "x"}})

        fake_api(monkeypatch, used, on_call=newer_saved_meanwhile)
        import openai
        real = openai.AsyncOpenAI

        class Insights(real):
            async def create(self, model, messages, **kw):
                resp = await super().create(model, messages, **kw)
                resp.choices[0].message.content = json.dumps({"recalls": [], "common_issues": [],
                                                              "buying_checklist": ["Check the timing chain"]})
                return resp

        monkeypatch.setattr(openai, "AsyncOpenAI", Insights)
        dealer = auth(tokens["a"])
        first = await api.post("/api/submissions/sub-c/vehicle-insights", headers=dealer)
        cached = await api.post("/api/submissions/sub-c/vehicle-insights", headers=dealer)
        await db.submissions.update_one({"id": "sub-c"}, {"$set": {"mileage": 99000}})
        after_change = await api.post("/api/submissions/sub-c/vehicle-insights", headers=dealer)
        await db.submissions.update_one({"id": "sub-c"}, {"$set": {"mileage": 99001}})
        raced = await api.post("/api/submissions/sub-c/vehicle-insights", headers=dealer)
        return first, cached, after_change, raced, len(used)

    first, cached, after_change, raced, calls = run(monkeypatch, scenario)
    assert first.status_code == 200 and first.json()["insights"]["recalls"] == []  # "none known" is an answer
    assert cached.json().get("cached") is True                                   # unchanged: reused
    assert after_change.status_code == 200 and not after_change.json().get("cached")  # changed: not reused
    assert raced.status_code == 409 and calls == 3                               # never over a newer one


@pytest.mark.parametrize("reply", [{}, {"confidence": "high"}, {"recalls": "none"},
                                   {"recalls": [{"severity": "high"}], "common_issues": [], "buying_checklist": []}])
def test_an_insights_answer_must_be_a_real_one(monkeypatch, fake, reply):
    from services import ai_schemas
    got = ai_schemas.shape(reply, ai_schemas.SCHEMAS["vehicle_insights"]) or {}
    missing = [k for k in ai_schemas.REQUIRED["vehicle_insights"] if k not in got]
    if reply.get("recalls") and isinstance(reply["recalls"], list):
        assert got["recalls"] == []  # a recall without a title and summary is dropped
    else:
        assert missing  # refused (502) at the endpoint: test_answers_in_the_wrong_shape_are_not_stored
