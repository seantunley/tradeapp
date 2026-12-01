"""The third #108 review's findings: production refuses the subscription outright (test_ai_provider), a request
never runs on a connection other than the one it was routed on, the operator rule holds at every step of a sign-in
(and survives a step-up and a long approval), an interrupted claim or renewal is never replayed, a stale
completion leaves a newer sign-in alone, the revoke backlog never drops anything, results are saved only for the
same session and vehicle, answers are cut to each feature's schema, and the system message and replies are masked."""
import json
import time

import pytest

from test_ai_hardening import fake_api, session
from test_ai_provider import answer, chat, choose, connect, fake, make_operator  # noqa: F401
from test_api_core import URL, auth, run

pytestmark = pytest.mark.skipif(not URL, reason="DATABASE_URL not set (run via `npm run test:backend`)")


# ----------------------------------------------------------------------------- routing

def test_a_request_never_runs_on_a_connection_it_was_not_routed_on(monkeypatch, fake):
    from llm_compat import LlmChat, UserMessage
    from services import ai_guard

    async def scenario(api, tokens, db):
        await connect(api, tokens, fake, db)
        await choose(api, tokens, db, provider="chatgpt")
        real = ai_guard._reserve

        async def reconnected_meanwhile(*a):  # another operator reconnects between routing and the token
            await db.ai_settings.update_one({"id": "ai"}, {"$set": {"chatgpt.connected_by": "adm2"},
                                                           "$inc": {"chatgpt.generation": 1}})
            return await real(*a)

        monkeypatch.setattr(ai_guard, "_reserve", reconnected_meanwhile)
        with pytest.raises(RuntimeError) as changed:
            await chat().send_message(UserMessage(text="hi"))
        monkeypatch.setattr(ai_guard, "_reserve", real)
        used = []
        fake_api(monkeypatch, used)
        await db.ai_settings.update_one({"id": "ai"}, {"$unset": {"chatgpt.connected_by": ""}})  # a legacy connection
        legacy = LlmChat().with_model("openai", "x").for_purpose("ad_blurb", None)
        await legacy.send_message(UserMessage(text="hi"))
        return changed.value, legacy.provider_used

    changed, legacy = run(monkeypatch, scenario)
    assert "connection changed" in str(changed) and not fake.requests_to("/codex/responses")
    assert legacy == "openai_api"  # no owner and no user: None never matches None


# ----------------------------------------------------------------------------- the sign-in

def test_a_poll_is_refused_once_the_operator_loses_access(monkeypatch, fake):
    async def scenario(api, tokens, db):
        await make_operator(db)
        admin = auth(tokens["admin"])
        code = (await api.post("/api/admin/ai/chatgpt/start", headers=admin)).json()["user_code"]
        await db.users.update_one({"id": "adm"}, {"$set": {"security_locked_at": "2026-12-01T00:00:00+00:00"}})
        fake.approved = True
        return await api.post("/api/admin/ai/chatgpt/complete", json={"user_code": code}, headers=admin)

    out = run(monkeypatch, scenario)
    assert out.status_code in (401, 403) and not fake.requests_to("/deviceauth/token")  # refused before claiming


def test_a_sign_in_survives_a_step_up_and_an_approval_longer_than_ten_minutes(monkeypatch, fake):
    async def scenario(api, tokens, db):
        await make_operator(db)
        code = (await api.post("/api/admin/ai/chatgpt/start", headers=auth(session()))).json()["user_code"]
        # The approval took 8 minutes; the admin renewed their session (a step-up: a new token, same generation)
        # whose code is now 11 minutes old: older than the 10-minute rule, but not older than the sign-in.
        await db.ai_settings.update_one({"id": "ai"}, {"$set": {"chatgpt_login.started_ts": time.time() - 480}})
        fake.approved = True
        return await api.post("/api/admin/ai/chatgpt/complete", json={"user_code": code},
                              headers=auth(session(age=660)))

    out = run(monkeypatch, scenario)
    assert out.status_code == 200 and out.json()["state"] == "connected"


def test_an_interrupted_claim_or_renewal_is_never_replayed(monkeypatch, fake):
    from services import chatgpt_tokens

    async def scenario(api, tokens, db):
        await make_operator(db)
        admin = auth(tokens["admin"])
        code = (await api.post("/api/admin/ai/chatgpt/start", headers=admin)).json()["user_code"]
        await db.ai_settings.update_one({"id": "ai"}, {"$set": {"chatgpt_login.claim": {"id": "dead", "until": time.time() - 1}}})
        fake.approved = True
        poll = (await api.post("/api/admin/ai/chatgpt/complete", json={"user_code": code}, headers=admin)).json()
        exchanged = len(fake.requests_to("/oauth/token"))

        await connect(api, tokens, fake, db)
        await db.ai_settings.update_one({"id": "ai"}, {"$set": {"chatgpt.refresh_lease": {"id": "dead", "until": time.time() - 1},
                                                                "chatgpt.expires_ts": time.time() - 1}})
        with pytest.raises(RuntimeError) as renewal:
            await chatgpt_tokens.access_token()
        refreshes = [r for r in fake.requests_to("/oauth/token") if b"grant_type=refresh_token" in r.content]
        return poll, exchanged, renewal.value, refreshes, (await db.ai_settings.find_one({"id": "ai"}))["chatgpt"]

    poll, exchanged, renewal, refreshes, conn = run(monkeypatch, scenario)
    assert poll["state"] == "expired" and poll["status"]["chatgpt"]["login"] is None and exchanged == 0
    assert "sign in again" in str(renewal) and not refreshes and conn["state"] == "expired"


def test_a_stale_completion_leaves_a_newer_sign_in_alone(monkeypatch, fake):
    from services import chatgpt_auth

    async def scenario(api, tokens, db):
        await make_operator(db)
        admin = auth(tokens["admin"])
        code = (await api.post("/api/admin/ai/chatgpt/start", headers=admin)).json()["user_code"]
        fake.approved = True
        real = chatgpt_auth._token_request

        async def restarted_meanwhile(form, previous=None):
            out = await real(form, previous)
            fake.approved = False
            await api.post("/api/admin/ai/chatgpt/start", headers=admin)  # a newer sign-in
            return out

        monkeypatch.setattr(chatgpt_auth, "_token_request", restarted_meanwhile)
        done = (await api.post("/api/admin/ai/chatgpt/complete", json={"user_code": code}, headers=admin)).json()
        return done

    done = run(monkeypatch, scenario)
    assert done["state"] == "expired"
    assert done["status"]["chatgpt"]["login"] is not None  # the newer sign-in is still there
    assert done["status"]["chatgpt"]["state"] == "disconnected"


def test_the_revoke_backlog_never_drops_and_draining_is_bounded(monkeypatch, fake):
    from services import chatgpt_auth
    monkeypatch.setattr(chatgpt_auth, "BACKLOG_MAX", 1)

    async def scenario(api, tokens, db):
        admin = auth(tokens["admin"])
        await connect(api, tokens, fake, db)
        fake.revoke = "down"
        await api.post("/api/admin/ai/chatgpt/disconnect", headers=admin)
        full = await api.post("/api/admin/ai/chatgpt/start", headers=admin)
        monkeypatch.setattr(chatgpt_auth, "DRAIN_SEC", 0)
        sent = len(fake.requests_to("/oauth/revoke"))
        retried = (await api.post("/api/admin/ai/chatgpt/retry-revoke", headers=admin)).json()
        return full, sent, len(fake.requests_to("/oauth/revoke")), retried

    full, sent, sent_after, retried = run(monkeypatch, scenario)
    assert full.status_code == 502 and "waiting to be revoked" in full.json()["detail"]
    assert sent_after == sent and retried["revoke_pending"] == 1  # out of time: nothing sent, nothing dropped


# ----------------------------------------------------------------------------- saving and answers

@pytest.mark.parametrize("meanwhile, status", [
    ({"users": {"session_gen": 5}}, 401),                          # signed out everywhere (or password changed)
    ({"users": {"security_locked_at": "2026-12-01T00:00:00+00:00"}}, 401),
    ({"submissions": {"mileage": 999999}}, 409),                   # the car changed under the prompt
])
def test_a_result_is_saved_only_for_the_same_session_and_vehicle(monkeypatch, fake, meanwhile, status):
    async def scenario(api, tokens, db):
        await db.submissions.insert_one({"id": "sub-s", "dealership_id": "DA", "dealer_id": "ua", "make_name": "VW",
                                         "model_name": "Polo", "derivative_name": "1.0 TSI", "year": 2020, "mileage": 50000})

        async def change():
            for coll, fields in meanwhile.items():
                await db[coll].update_one({"id": "ua" if coll == "users" else "sub-s"}, {"$set": fields})

        fake_api(monkeypatch, [], on_call=change)
        res = await api.post("/api/submissions/sub-s/vehicle-insights", headers=auth(tokens["a"]))
        return res, await db.submissions.find_one({"id": "sub-s"})

    res, doc = run(monkeypatch, scenario)
    assert res.status_code == status and "vehicle_insights" not in doc


def test_answers_are_cut_to_each_features_schema():
    from services import ai_schemas
    shape = ai_schemas.shape({
        "recalls": [{"title": "Brakes", "summary": "s", "severity": "HIGH", "extra": "x"}, "junk", {"title": 5}],
        "common_issues": "not a list", "buying_checklist": ["check A", 7, "check\x00B"], "confidence": "sure",
        "injected": "<b>hi</b>"}, ai_schemas.SCHEMAS["vehicle_insights"])
    assert shape == {"recalls": [{"title": "Brakes", "summary": "s", "severity": "high"}],
                     "buying_checklist": ["check A", "checkB"]}
    tyre = ai_schemas.shape({"per_tyre_range_zar": {"low": 3000, "typical": 2000, "high": 4000},
                             "set_of_four_zar": {"low": "R 8 000", "typical": 10000, "high": 12000},
                             "total_replacement_estimate_zar": "1e9"}, ai_schemas.SCHEMAS["tyre_estimate"])
    assert "per_tyre_range_zar" not in tyre                    # typical below low: not a range
    assert tyre["set_of_four_zar"] == {"low": 8000, "typical": 10000, "high": 12000}
    assert "total_replacement_estimate_zar" not in tyre        # not a figure in a readable format


def test_the_system_message_and_replies_are_masked_too(monkeypatch, fake):
    from llm_compat import UserMessage, minimise

    async def scenario(api, tokens, db):
        await connect(api, tokens, fake, db)
        await choose(api, tokens, db, provider="chatgpt")
        fake.responses = lambda req: answer("Noted, seller is on 082 123 4567")
        c = chat("Context: dealer thandi@example.com")
        await c.send_message(UserMessage(text="first"))
        await c.send_message(UserMessage(text="second"))
        return json.loads(fake.requests_to("/codex/responses")[-1].content)

    sent = json.dumps(run(monkeypatch, scenario))
    assert "thandi@example.com" not in sent and "082 123 4567" not in sent
    assert minimise("vin wvwzzz1kzaw000001") == "vin wvwzzz1kzaw******"  # a lower-case VIN too
