"""The #108 reviews' findings, each as a test against the real app and a fake OpenAI (test_ai_provider.FakeOpenAI):
whose requests the subscription serves, who may change the AI and finish a sign-in, the token lifecycle under
concurrency, timeouts and failure, limits on what a call may cost, and what is logged, sent, shown and stored."""
import asyncio
import json
import logging
import time

import httpx
import jwt as pyjwt
import pytest

from test_ai_provider import (REFRESH_1, answer, chat, choose, connect, fake, make_operator, sse)  # noqa: F401
from test_api_core import URL, auth, run

pytestmark = pytest.mark.skipif(not URL, reason="DATABASE_URL not set (run via `npm run test:backend`)")


def session(uid="adm", email="admin@example.com", age=0, amr=("pwd", "otp"), **extra):
    from core.config import JWT_SECRET
    now = time.time()
    return pyjwt.encode({"sub": uid, "email": email, "role": "admin", "iat": now, "exp": now + 3600, "sv": 0,
                         "amr": list(amr), "auth_time": now - age, **extra}, JWT_SECRET, algorithm="HS256")


async def add_second_admin(db):
    import server
    pw = await asyncio.to_thread(server.hash_password, "Correct-Horse-1")
    await db.users.insert_one({"id": "adm2", "email": "admin2@example.com", "role": "admin", "password_hash": pw,
                               "active": True, "security_operator": True})


# An answer every feature's schema accepts (services/ai_schemas.REQUIRED): what a well-behaved model returns.
VALID = {"headline": "Clean Polo", "facebook": "For sale", "recalls": [], "common_issues": [],
         "buying_checklist": ["Check the service book"], "retail_price_estimate_zar": 200000,
         "total_replacement_estimate_zar": 8000}


def fake_api(monkeypatch, used, on_call=None):
    """The OpenAI API (the API-key provider), faked: records each call's model."""
    import openai

    class FakeAsyncOpenAI:
        def __init__(self, api_key, **kw):
            self.chat = self
            self.completions = self

        async def create(self, model, messages, **kw):
            used.append(model)
            if on_call:
                await on_call()
            msg = type("M", (), {"content": json.dumps(VALID), "refusal": None})
            return type("R", (), {"model": model, "choices": [type("C", (), {"message": msg, "finish_reason": "stop"})]})

    monkeypatch.setattr(openai, "AsyncOpenAI", FakeAsyncOpenAI)
    monkeypatch.setenv("OPENAI_API_KEY", "sk-test-placeholder")


# ----------------------------------------------------------------------------- P1-1: whose requests it serves

def test_the_subscription_serves_every_user_where_it_is_allowed(monkeypatch, fake):
    """Owner's decision (5 December 2026): on development and local servers the subscription answers every user's
    requests, so the owner can test every screen. Switched off, the connecting admin is refused plainly and everyone
    else uses the API key (the commercial service always refuses it: test_ai_provider)."""
    from llm_compat import LlmChat, UserMessage
    used = []
    fake_api(monkeypatch, used)

    async def scenario(api, tokens, db):
        await connect(api, tokens, fake, db)
        await choose(api, tokens, db, provider="chatgpt")
        mine = LlmChat().with_model("openai", "x").for_purpose("ad_blurb", "adm")
        await mine.send_message(UserMessage(text="hi"))
        theirs = LlmChat().with_model("openai", "x").for_purpose("ad_blurb", "ua", "DA")
        await theirs.send_message(UserMessage(text="hi"))
        status = (await api.get("/api/admin/ai", headers=auth(tokens["admin"]))).json()["chatgpt"]
        monkeypatch.setenv("AI_CHATGPT_SUBSCRIPTION", "off")
        with pytest.raises(RuntimeError) as off:
            await LlmChat().with_model("openai", "x").for_purpose("ad_blurb", "adm").send_message(UserMessage(text="hi"))
        still = LlmChat().with_model("openai", "x").for_purpose("ad_blurb", "ua", "DA")
        await still.send_message(UserMessage(text="hi"))
        return mine.provider_used, theirs.provider_used, status, off.value, still.provider_used

    mine, theirs, status, off, still = run(monkeypatch, scenario)
    assert mine == "chatgpt" and theirs == "chatgpt" and still == "openai_api"
    assert status["serves"] == "admin@example.com"
    assert "switched off" in str(off)  # the owner's own request is refused, never sent to another provider
    assert len(fake.requests_to("/codex/responses")) == 2  # the admin's and the dealer's, nothing once switched off


# ----------------------------------------------------------------------------- P1-2: who may act

def test_changes_need_a_security_operator_with_a_recent_second_factor(monkeypatch, fake):
    async def scenario(api, tokens, db):
        admin = auth(tokens["admin"])
        not_operator = await api.post("/api/admin/ai/chatgpt/start", headers=admin)
        await make_operator(db)
        stale = await api.post("/api/admin/ai/chatgpt/start", headers=auth(session(age=3600)))
        no_factor = await api.post("/api/admin/ai/chatgpt/start", headers=auth(session(amr=("pwd",))))
        fresh = await api.post("/api/admin/ai/chatgpt/start", headers=auth(session()))
        retry = await api.post("/api/admin/ai/chatgpt/retry-revoke", headers=auth(session(age=3600)))
        return not_operator, stale, no_factor, fresh, retry

    not_operator, stale, no_factor, fresh, retry = run(monkeypatch, scenario)
    assert not_operator.status_code == 403 and "Security operator" in not_operator.json()["detail"]
    assert stale.status_code == 428 and "passkey or authenticator" in stale.json()["detail"]
    assert no_factor.status_code == 401  # #80: an admin session without a second factor is no session at all
    assert fresh.status_code == 200
    assert retry.status_code == 428  # retry-revoke is held to the same rule


def test_a_sign_in_belongs_to_the_session_that_started_it(monkeypatch, fake):
    async def scenario(api, tokens, db):
        await make_operator(db)
        await add_second_admin(db)
        mine, other = auth(tokens["admin"]), auth(session("adm2", "admin2@example.com"))
        code = (await api.post("/api/admin/ai/chatgpt/start", headers=mine)).json()["user_code"]
        seen_by_other = (await api.get("/api/admin/ai", headers=other)).json()["chatgpt"]["login"]
        fake.approved = True
        stolen = await api.post("/api/admin/ai/chatgpt/complete", json={"user_code": code}, headers=other)
        cancelled = await api.post("/api/admin/ai/chatgpt/cancel", headers=other)  # any operator may cancel
        after = await api.post("/api/admin/ai/chatgpt/complete", json={"user_code": code}, headers=mine)
        return seen_by_other, stolen, cancelled, after

    seen_by_other, stolen, cancelled, after = run(monkeypatch, scenario)
    assert seen_by_other["mine"] is False and "user_code" not in seen_by_other
    assert stolen.status_code == 403
    assert cancelled.json()["cancelled"] is True and after.json()["state"] == "expired"
    assert not fake.requests_to("/oauth/token")


@pytest.mark.parametrize("change", [
    {"role": "dealer"},                                         # demoted
    {"security_locked_at": "2026-12-01T00:00:00+00:00"},        # locked by threat detection
    {"security_operator": False},                               # operator removed
    {"sessions_valid_from": 9_999_999_999},                     # signed out everywhere
])
def test_an_admin_who_loses_access_while_waiting_cannot_finish(monkeypatch, fake, change):
    from services import chatgpt_auth

    async def scenario(api, tokens, db):
        await make_operator(db)
        admin = auth(tokens["admin"])
        code = (await api.post("/api/admin/ai/chatgpt/start", headers=admin)).json()["user_code"]
        fake.approved = True
        real = chatgpt_auth._token_request

        async def changed_meanwhile(form, previous=None):  # while OpenAI answered
            await db.users.update_one({"id": "adm"}, {"$set": change})
            return await real(form, previous)

        monkeypatch.setattr(chatgpt_auth, "_token_request", changed_meanwhile)
        out = await api.post("/api/admin/ai/chatgpt/complete", json={"user_code": code}, headers=admin)
        return out, await db.ai_settings.find_one({"id": "ai"})

    out, doc = run(monkeypatch, scenario)
    assert out.json()["state"] == "expired" and not doc.get("chatgpt")
    assert json.loads(fake.requests_to("/oauth/revoke")[0].content)["token"] == REFRESH_1  # queued, then revoked


# ----------------------------------------------------------------------------- P1-3: tokens

def test_two_completions_at_once_exchange_the_code_once(monkeypatch, fake):
    async def scenario(api, tokens, db):
        await make_operator(db)
        admin = auth(tokens["admin"])
        code = (await api.post("/api/admin/ai/chatgpt/start", headers=admin)).json()["user_code"]
        fake.approved = True
        both = await asyncio.gather(*(api.post("/api/admin/ai/chatgpt/complete", json={"user_code": code},
                                               headers=admin) for _ in range(2)))
        return sorted(r.json()["state"] for r in both)

    states = run(monkeypatch, scenario)
    assert states.count("connected") == 1
    assert len([r for r in fake.requests_to("/oauth/token") if b"authorization_code" in r.content]) == 1


def test_reconnecting_revokes_the_previous_sign_in(monkeypatch, fake):
    async def scenario(api, tokens, db):
        await connect(api, tokens, fake, db)
        await connect(api, tokens, fake, db)
        return await db.ai_settings.find_one({"id": "ai"})

    doc = run(monkeypatch, scenario)
    assert [json.loads(r.content)["token"] for r in fake.requests_to("/oauth/revoke")] == [REFRESH_1]
    assert not doc.get("revoke_backlog_enc")


def test_an_unconfirmed_revoke_is_kept_retried_and_given_up_after_a_bound(monkeypatch, fake):
    from services import chatgpt_auth
    monkeypatch.setattr(chatgpt_auth, "REVOKE_TRIES", 2)

    async def scenario(api, tokens, db):
        admin = auth(tokens["admin"])
        await connect(api, tokens, fake, db)
        fake.revoke = "down"
        out = (await api.post("/api/admin/ai/chatgpt/disconnect", headers=admin)).json()
        again = (await api.post("/api/admin/ai/chatgpt/retry-revoke", headers=admin)).json()
        sent = len(fake.requests_to("/oauth/revoke"))
        third = (await api.post("/api/admin/ai/chatgpt/retry-revoke", headers=admin)).json()
        return out, again, third, sent, len(fake.requests_to("/oauth/revoke"))

    out, again, third, sent, sent_after = run(monkeypatch, scenario)
    assert out["revoked"] is False and out["revoke_pending"] == 1
    assert again["revoke_given_up"] == 1 and third["revoke_given_up"] == 1
    assert sent == 2 and sent_after == 2  # two tries, then no more requests
    assert third["status"]["chatgpt"]["revoke_pending"] == 1  # still shown, for the admin to remove at OpenAI


def test_two_workers_renewing_present_the_refresh_token_once(monkeypatch, fake):
    from services import chatgpt_tokens

    async def scenario(api, tokens, db):
        await connect(api, tokens, fake, db)
        await db.ai_settings.update_one({"id": "ai"}, {"$set": {"chatgpt.expires_ts": time.time() + 60}})
        return await asyncio.gather(chatgpt_tokens.access_token(), chatgpt_tokens.access_token())

    run(monkeypatch, scenario)
    assert len([r for r in fake.requests_to("/oauth/token") if b"grant_type=refresh_token" in r.content]) == 1


@pytest.mark.parametrize("how", ["lost answer", "too slow"])
def test_a_renewal_with_an_unknown_outcome_is_never_replayed(monkeypatch, fake, how):
    from services import chatgpt_auth, chatgpt_tokens

    async def scenario(api, tokens, db):
        await connect(api, tokens, fake, db)
        real = chatgpt_auth._token_request

        async def lost(form, previous=None):
            if form.get("grant_type") != "refresh_token":
                return await real(form, previous)
            if how == "too slow":
                await asyncio.sleep(5)
            raise chatgpt_auth.ChatGptError("lost", unknown=True)

        monkeypatch.setattr(chatgpt_auth, "_token_request", lost)
        monkeypatch.setattr(chatgpt_tokens, "RENEW_SEC", 0.3)
        await db.ai_settings.update_one({"id": "ai"}, {"$set": {"chatgpt.expires_ts": time.time() - 1}})
        with pytest.raises(RuntimeError) as first:
            await chatgpt_tokens.access_token()
        with pytest.raises(RuntimeError) as second:
            await chatgpt_tokens.access_token()
        return first.value, second.value, (await db.ai_settings.find_one({"id": "ai"}))["chatgpt"]

    first, second, conn = run(monkeypatch, scenario)
    assert "sign in again" in str(first) and "sign in again" in str(second)
    assert conn["state"] == "expired" and "token_enc" not in conn  # the spent pair is never presented again


def test_a_renewal_finishing_after_a_disconnect_is_queued_and_revoked(monkeypatch, fake):
    from services import chatgpt_auth, chatgpt_tokens

    async def scenario(api, tokens, db):
        admin = auth(tokens["admin"])
        await connect(api, tokens, fake, db)
        real = chatgpt_auth._token_request

        async def disconnected_meanwhile(form, previous=None):
            out = await real(form, previous)
            await api.post("/api/admin/ai/chatgpt/disconnect", headers=admin)
            return out

        monkeypatch.setattr(chatgpt_auth, "_token_request", disconnected_meanwhile)
        with pytest.raises(RuntimeError) as gone:
            await chatgpt_tokens.access_token(force_refresh=True)
        return gone.value, await db.ai_settings.find_one({"id": "ai"})

    gone, doc = run(monkeypatch, scenario)
    assert "disconnected" in str(gone) and doc["chatgpt"] is None and not doc.get("revoke_backlog_enc")
    assert "RT-SECRET-second-refresh-token" in [json.loads(r.content)["token"] for r in fake.requests_to("/oauth/revoke")]


# ----------------------------------------------------------------------------- P1-4: limits

def test_concurrent_calls_cannot_all_slip_past_the_in_flight_cap(monkeypatch, fake):
    from llm_compat import UserMessage
    from services import ai_guard
    peak = {"now": 0, "max": 0}

    async def slow():
        peak["now"] += 1
        peak["max"] = max(peak["max"], peak["now"])
        await asyncio.sleep(0.3)
        peak["now"] -= 1

    fake_api(monkeypatch, [], on_call=slow)

    async def scenario(api, tokens, db):
        async def one(i):
            try:
                await chat(purpose="ad_blurb").for_purpose("ad_blurb", f"u{i}").send_message(UserMessage(text="hi"))
                return "ok"
            except RuntimeError as e:
                return "busy" if "too many" in str(e) else str(e)
        return await asyncio.gather(*(one(i) for i in range(12)))

    out = run(monkeypatch, scenario)
    assert peak["max"] <= ai_guard.MAX_IN_FLIGHT and out.count("ok") == ai_guard.MAX_IN_FLIGHT
    assert out.count("busy") == 12 - ai_guard.MAX_IN_FLIGHT


def test_a_refused_call_charges_no_quota(monkeypatch, fake):
    from llm_compat import LlmChat, UserMessage
    fake_api(monkeypatch, [])

    async def scenario(api, tokens, db):
        monkeypatch.setenv("AI_LIMIT_USER_HOUR", "1")

        def call(uid):
            return LlmChat().with_model("openai", "x").for_purpose("ad_blurb", uid, "DA").send_message(UserMessage(text="hi"))

        await call("ua")
        with pytest.raises(RuntimeError) as over:
            await call("ua")
        hour = int(time.time() // 3600)
        dealership = await db.ai_usage.find_one({"id": f"dealership:DA:{hour}"})
        total = await db.ai_usage.find_one({"id": f"total:all:{hour}"})
        return over.value, dealership["n"], total["n"]

    over, dealership, total = run(monkeypatch, scenario)
    assert "hourly AI limit for this account" in str(over)
    assert dealership == 1 and total == 1  # the refused call charged neither


def test_a_success_never_lifts_a_pause():
    from services import ai_guard
    ai_guard.reset()
    ai_guard.failed("chatgpt", retry_after=100)
    ai_guard.succeeded("chatgpt")  # another call that was already in flight
    assert ai_guard._breaker["chatgpt"]["open_until"] > time.time()
    ai_guard.reset()


def test_a_slow_trickle_hits_the_deadline_and_an_oversized_answer_is_dropped(monkeypatch, fake):
    from llm_compat import UserMessage
    from services import chatgpt_client

    async def trickle():
        for _ in range(100):
            await asyncio.sleep(0.05)
            yield b'data: {"type": "response.output_text.delta", "delta": "x"}\n\n'

    async def scenario(api, tokens, db):
        await connect(api, tokens, fake, db)
        await choose(api, tokens, db, provider="chatgpt")
        monkeypatch.setattr(chatgpt_client, "DEADLINE_SEC", 0.5)
        fake.responses = lambda req: httpx.Response(200, content=trickle())
        with pytest.raises(RuntimeError) as slow:
            await chat().send_message(UserMessage(text="hi"))
        monkeypatch.setattr(chatgpt_client, "DEADLINE_SEC", 30)
        fake.responses = lambda req: answer("y" * 20_000)
        with pytest.raises(RuntimeError) as big:
            await chat().with_max_tokens(100).send_message(UserMessage(text="hi"))
        return slow.value, big.value

    slow, big = run(monkeypatch, scenario)
    assert "did not answer within" in str(slow) and "longer than allowed" in str(big)


def test_429_pauses_the_provider_and_calls_fail_fast_without_retrying(monkeypatch, fake):
    from llm_compat import UserMessage

    async def scenario(api, tokens, db):
        await connect(api, tokens, fake, db)
        await choose(api, tokens, db, provider="chatgpt")
        fake.responses = lambda req: httpx.Response(429, headers={"retry-after": "120"}, json={"error": "slow down"})
        with pytest.raises(RuntimeError) as limited:
            await chat().send_message(UserMessage(text="hi"))
        with pytest.raises(RuntimeError) as paused:
            await chat().send_message(UserMessage(text="hi"))
        return limited.value, paused.value, len(fake.requests_to("/codex/responses"))

    limited, paused, sent = run(monkeypatch, scenario)
    assert "usage limit (429)" in str(limited) and "paused" in str(paused) and sent == 1


# ----------------------------------------------------------------------------- P1-5: privacy, formats, provenance

def test_provider_text_is_never_logged_or_shown(monkeypatch, fake, caplog):
    from llm_compat import LlmChat, UserMessage
    from services import chatgpt_tokens

    async def scenario(api, tokens, db):
        await connect(api, tokens, fake, db)
        await choose(api, tokens, db, provider="chatgpt")
        fake.responses = lambda req: httpx.Response(400, json={"error": {"message": "ECHO seller ID 8001015009087"}})
        with caplog.at_level(logging.DEBUG):
            with pytest.raises(RuntimeError) as refused:
                await chat().send_message(UserMessage(text="hi"))
            fake.refresh = "dead"
            await db.ai_settings.update_one({"id": "ai"}, {"$set": {"chatgpt.expires_ts": time.time() - 1}})
            with pytest.raises(RuntimeError):
                await chatgpt_tokens.access_token()
        with pytest.raises(RuntimeError) as no_purpose:
            await LlmChat().with_model("openai", "gpt-5.2").send_message(UserMessage(text="hi"))
        return refused.value, no_purpose.value

    refused, no_purpose = run(monkeypatch, scenario)
    assert "8001015009087" not in str(refused) and "8001015009087" not in caplog.text
    assert "invalid_grant" not in caplog.text and "refresh_token_expired" not in caplog.text  # no token error bodies
    assert "refused the request (400)" in str(refused) and "no approved purpose" in str(no_purpose)


def test_personal_details_are_masked_and_the_answering_model_is_recorded(monkeypatch, fake):
    async def scenario(api, tokens, db):
        await connect(api, tokens, fake, db)
        await choose(api, tokens, db, provider="chatgpt")
        fake.responses = lambda req: httpx.Response(200, text=sse(
            {"type": "response.output_text.delta", "delta": json.dumps(VALID)},
            {"type": "response.completed", "response": {"model": "gpt-6-sol-2026-11-20", "output": []}}))
        await db.submissions.insert_one({
            "id": "sub-p", "dealership_id": "DA", "dealer_id": "ua", "make_name": "VW", "model_name": "Polo",
            "derivative_name": "1.0 TSI", "year": 2020, "vin": "WVWZZZ1KZAW000001",
            "seller_name": "Thandi Mokoena", "seller_id_number": "8001015009087",
            "service_history": "Full history, call the owner on 082 123 4567 or thandi@example.com"})
        res = await api.post("/api/submissions/sub-p/vehicle-insights", headers=auth(tokens["admin"]))
        return res, (await db.submissions.find_one({"id": "sub-p"}))["vehicle_insights"]

    res, stored = run(monkeypatch, scenario)
    assert res.status_code == 200, res.text
    assert stored["provider"] == "chatgpt" and stored["model"] == "gpt-6-sol-2026-11-20"  # what answered, not asked
    from core.cover_view import AI_PROMPT_VERSION
    assert stored["prompt_version"] == AI_PROMPT_VERSION  # stamped with the version checked now (#537: 7, #122: 8)
    sent = fake.requests_to("/codex/responses")[-1].content.decode()
    for personal in ("Thandi", "8001015009087", "082 123 4567", "thandi@example.com", "AW000001"):
        assert personal not in sent, personal


def test_answers_in_the_wrong_shape_are_not_stored(monkeypatch, fake):
    async def scenario(api, tokens, db):
        await connect(api, tokens, fake, db)
        await choose(api, tokens, db, provider="chatgpt")
        await db.submissions.insert_one({"id": "sub-v", "dealership_id": "DA", "dealer_id": "ua", "make_name": "VW",
                                         "model_name": "Polo", "year": 2020})
        admin = auth(tokens["admin"])
        out = {}
        for name, body, path in (
                ("decimal comma", {"retail_price_estimate_zar": "199999,00"}, "market-analysis"),
                ("negative", {"retail_price_estimate_zar": -5}, "market-analysis"),
                ("not json", None, "ad-blurb")):
            fake.responses = lambda req, b=body: answer(json.dumps(b) if b is not None else "Here is your advert!")
            out[name] = await api.post(f"/api/submissions/sub-v/{path}", headers=admin)
        fake.responses = lambda req: answer(json.dumps({"retail_price_estimate_zar": "R 199 000", "recon_impact_zar": 1e12}))
        out["good"] = await api.post("/api/submissions/sub-v/market-analysis", headers=admin)
        doc = await db.submissions.find_one({"id": "sub-v"})
        return out, doc

    out, doc = run(monkeypatch, scenario)
    for name in ("decimal comma", "negative", "not json"):
        assert out[name].status_code == 502, name
    assert "ad_blurb" not in doc
    assert out["good"].status_code == 200, out["good"].text
    analysis = out["good"].json()["analysis"]
    assert analysis["retail_price_estimate_zar"] == 199000 and "recon_impact_zar" not in analysis


def test_a_result_is_not_saved_if_access_changed_during_the_call(monkeypatch, fake):
    async def scenario(api, tokens, db):
        await db.submissions.insert_one({"id": "sub-t", "dealership_id": "DA", "dealer_id": "ua", "make_name": "VW",
                                         "model_name": "Polo", "derivative_name": "1.0 TSI", "year": 2020})

        async def transferred():  # the car moves to another dealership while the AI answers
            await db.submissions.update_one({"id": "sub-t"}, {"$set": {"dealership_id": "DB", "dealer_id": "ub"}})

        fake_api(monkeypatch, [], on_call=transferred)
        res = await api.post("/api/submissions/sub-t/vehicle-insights", headers=auth(tokens["a"]))
        return res, await db.submissions.find_one({"id": "sub-t"})

    res, doc = run(monkeypatch, scenario)
    assert res.status_code == 403 and "vehicle_insights" not in doc


def test_refused_empty_and_cut_off_answers_are_errors(monkeypatch, fake):
    from llm_compat import UserMessage

    endings = {
        "declined": sse({"type": "response.refusal.delta", "delta": "no"}, {"type": "response.completed", "response": {}}),
        "empty answer": sse({"type": "response.completed", "response": {"output": []}}),
        "cut off": sse({"type": "response.output_text.delta", "delta": "{\"retail"}),
    }

    async def scenario(api, tokens, db):
        await connect(api, tokens, fake, db)
        await choose(api, tokens, db, provider="chatgpt")
        out = {}
        for name, body in endings.items():
            fake.responses = lambda req, b=body: httpx.Response(200, text=b)
            with pytest.raises(RuntimeError) as e:
                await chat().send_message(UserMessage(text="hi"))
            out[name] = str(e.value)
        return out

    for name, err in run(monkeypatch, scenario).items():
        assert name in err, (name, err)


def test_status_says_when_a_renewal_is_due_or_the_sign_in_cannot_be_read(monkeypatch, fake):
    from cryptography.fernet import Fernet

    async def scenario(api, tokens, db):
        admin = auth(tokens["admin"])
        await connect(api, tokens, fake, db)
        await db.ai_settings.update_one({"id": "ai"}, {"$set": {"chatgpt.expires_ts": time.time() - 60}})
        due = (await api.get("/api/admin/ai", headers=admin)).json()["chatgpt"]["state"]
        await db.ai_settings.update_one({"id": "ai"}, {"$set": {"chatgpt.expires_ts": time.time() + 3600}})
        old = __import__("os").environ["AI_TOKEN_ENCRYPTION_KEY"]
        monkeypatch.setenv("AI_TOKEN_ENCRYPTION_KEY", f"{Fernet.generate_key().decode()},{old}")
        rotated = (await api.get("/api/admin/ai", headers=admin)).json()["chatgpt"]["state"]
        monkeypatch.setenv("AI_TOKEN_ENCRYPTION_KEY", Fernet.generate_key().decode())
        lost = (await api.get("/api/admin/ai", headers=admin)).json()["chatgpt"]["state"]
        return due, rotated, lost

    due, rotated, lost = run(monkeypatch, scenario)
    assert due == "renewal_due" and rotated == "connected" and lost == "unreadable"


def test_inspection_hourly_quota_is_isolated(monkeypatch):
    from services import ai_guard
    from services.ai_settings import AiUnavailable

    async def scenario(api, tokens, db):
        monkeypatch.setenv("AI_LIMIT_USER_HOUR", "1")
        monkeypatch.setitem(ai_guard.INSPECTION_LIMITS, "inspection_api", (2, 3, 4))
        monkeypatch.setitem(ai_guard.INSPECTION_LIMITS, "inspection_voice", (1, 2, 3))
        hour = int(time.time() // 3600)
        # Exercise atomic reservations on the real test database; no provider calls.
        for _ in range(2):
            await ai_guard._reserve("quota-u", "quota-d", hour, "inspection_api")
        with pytest.raises(AiUnavailable):
            await ai_guard._reserve("quota-u", "quota-d", hour, "inspection_api")
        await ai_guard._reserve("quota-u", "quota-d", hour, "inspection_voice")
        with pytest.raises(AiUnavailable):
            await ai_guard._reserve("quota-u", "quota-d", hour, "inspection_voice")
        await ai_guard._reserve("quota-u", "quota-d", hour, "chatgpt")
        with pytest.raises(AiUnavailable):
            await ai_guard._reserve("quota-u", "quota-d", hour, "openai_api")
        for prefix, expected in (("inspection_api:", 2), ("inspection_voice:", 1), ("", 1)):
            for scope in ("user:quota-u", "dealership:quota-d", "total:all"):
                row = await db.ai_usage.find_one({"id": f"{prefix}{scope}:{hour}"})
                assert row["n"] == expected

    run(monkeypatch, scenario)
