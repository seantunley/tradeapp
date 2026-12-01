"""The #108 review's findings, each as a test against the real app and a fake OpenAI (test_ai_provider.FakeOpenAI):
who may change the AI and finish a sign-in, the token lifecycle under concurrency and failure, limits on what a
call may cost, and what is logged, shown and stored."""
import asyncio
import json
import logging
import time

import httpx
import jwt as pyjwt
import pytest

from test_ai_provider import (ACCESS_1, PASSWORD, REFRESH_1, answer, chat, choose, connect, fake, sse)  # noqa: F401
from test_api_core import URL, auth, run

pytestmark = pytest.mark.skipif(not URL, reason="DATABASE_URL not set (run via `npm run test:backend`)")


def second_admin_token():
    import server
    return server.sign_token("adm2", "admin2@example.com", "admin", amr=("pwd", "otp"))  # admins have a factor (#80)


async def add_second_admin(db):
    import server
    pw = await asyncio.to_thread(server.hash_password, "Correct-Horse-1")
    await db.users.insert_one({"id": "adm2", "email": "admin2@example.com", "role": "admin", "password_hash": pw,
                               "active": True})


# ----------------------------------------------------------------------------- P1-2: who may act

def test_changes_need_the_password_and_wrong_ones_are_limited(monkeypatch, fake):
    async def scenario(api, tokens, db):
        admin = auth(tokens["admin"])
        wrong = [(await api.post("/api/admin/ai/chatgpt/start", json={"password": "nope"}, headers=admin)).status_code
                 for _ in range(5)]
        locked_out = await api.post("/api/admin/ai/chatgpt/start", json=PASSWORD, headers=admin)
        return wrong, locked_out.status_code

    wrong, locked_out = run(monkeypatch, scenario)
    assert wrong == [403] * 5 and locked_out == 429
    assert not fake.calls  # nothing reached OpenAI


def test_a_second_factor_session_must_have_checked_it_recently(monkeypatch, fake):
    from core.config import JWT_SECRET

    def session(age):
        now = time.time()
        return pyjwt.encode({"sub": "adm", "email": "admin@example.com", "role": "admin", "iat": now, "exp": now + 3600,
                             "amr": ["pwd", "otp"], "auth_time": now - age, "sv": 0}, JWT_SECRET, algorithm="HS256")

    async def scenario(api, tokens, db):
        old = await api.post("/api/admin/ai/chatgpt/start", json=PASSWORD, headers=auth(session(3600)))
        fresh = await api.post("/api/admin/ai/chatgpt/start", json=PASSWORD, headers=auth(session(60)))
        return old, fresh

    old, fresh = run(monkeypatch, scenario)
    assert old.status_code == 403 and "passkey or authenticator" in old.json()["detail"]
    assert fresh.status_code == 200


def test_a_sign_in_belongs_to_the_admin_and_session_that_started_it(monkeypatch, fake):
    async def scenario(api, tokens, db):
        await add_second_admin(db)
        mine, other = auth(tokens["admin"]), auth(second_admin_token())
        start = await api.post("/api/admin/ai/chatgpt/start", json=PASSWORD, headers=mine)
        code = start.json()["user_code"]
        seen_by_other = (await api.get("/api/admin/ai", headers=other)).json()["chatgpt"]["login"]
        seen_by_me = (await api.get("/api/admin/ai", headers=mine)).json()["chatgpt"]["login"]
        fake.approved = True
        stolen = await api.post("/api/admin/ai/chatgpt/complete", json={"user_code": code}, headers=other)
        cancelled = await api.post("/api/admin/ai/chatgpt/cancel", json=PASSWORD, headers=other)  # any admin may
        after = await api.post("/api/admin/ai/chatgpt/complete", json={"user_code": code}, headers=mine)
        return seen_by_other, seen_by_me, stolen, cancelled, after

    seen_by_other, seen_by_me, stolen, cancelled, after = run(monkeypatch, scenario)
    assert seen_by_other["mine"] is False and "user_code" not in seen_by_other
    assert seen_by_other["started_by"] == "admin@example.com"
    assert seen_by_me["mine"] is True and seen_by_me["user_code"] == "ABCD-1234"
    assert stolen.status_code == 403
    assert cancelled.json()["cancelled"] is True and after.json()["state"] == "expired"
    assert not fake.requests_to("/oauth/token")  # never exchanged


def test_a_demoted_admin_cannot_finish_their_sign_in(monkeypatch, fake):
    async def scenario(api, tokens, db):
        admin = auth(tokens["admin"])
        code = (await api.post("/api/admin/ai/chatgpt/start", json=PASSWORD, headers=admin)).json()["user_code"]
        fake.approved = True

        from services import chatgpt_auth
        real = chatgpt_auth._token_request

        async def demoted_meanwhile(form, previous=None):  # demoted while OpenAI answered
            await db.users.update_one({"id": "adm"}, {"$set": {"role": "dealer"}})
            return await real(form, previous)

        monkeypatch.setattr(chatgpt_auth, "_token_request", demoted_meanwhile)
        await api.post("/api/admin/ai/chatgpt/complete", json={"user_code": code}, headers=admin)
        return await db.ai_settings.find_one({"id": "ai"})

    doc = run(monkeypatch, scenario)
    assert not doc.get("chatgpt")  # not saved
    assert json.loads(fake.requests_to("/oauth/revoke")[0].content)["token"] == REFRESH_1  # and revoked


# ----------------------------------------------------------------------------- P1-3: token lifecycle

def test_two_completions_at_once_exchange_the_code_once(monkeypatch, fake):
    async def scenario(api, tokens, db):
        admin = auth(tokens["admin"])
        code = (await api.post("/api/admin/ai/chatgpt/start", json=PASSWORD, headers=admin)).json()["user_code"]
        fake.approved = True
        both = await asyncio.gather(*(api.post("/api/admin/ai/chatgpt/complete", json={"user_code": code},
                                               headers=admin) for _ in range(2)))
        return sorted(r.json()["state"] for r in both)

    states = run(monkeypatch, scenario)
    assert "connected" in states and states.count("connected") == 1
    exchanges = [r for r in fake.requests_to("/oauth/token") if b"authorization_code" in r.content]
    assert len(exchanges) == 1


def test_reconnecting_revokes_the_previous_sign_in(monkeypatch, fake):
    async def scenario(api, tokens, db):
        await connect(api, tokens, fake)
        await connect(api, tokens, fake)
        return await db.ai_settings.find_one({"id": "ai"})

    doc = run(monkeypatch, scenario)
    revoked = [json.loads(r.content)["token"] for r in fake.requests_to("/oauth/revoke")]
    assert revoked == [REFRESH_1] and not doc.get("revoke_backlog_enc")


def test_a_revoke_openai_does_not_confirm_is_kept_and_retried(monkeypatch, fake):
    async def scenario(api, tokens, db):
        admin = auth(tokens["admin"])
        await connect(api, tokens, fake)
        fake.revoke = "down"
        out = await api.post("/api/admin/ai/chatgpt/disconnect", json=PASSWORD, headers=admin)
        status = (await api.get("/api/admin/ai", headers=admin)).json()["chatgpt"]
        fake.revoke = "ok"
        retried = await api.post("/api/admin/ai/chatgpt/retry-revoke", headers=admin)
        return out.json(), status, retried.json()

    out, status, retried = run(monkeypatch, scenario)
    assert out["revoked"] is False and out["revoke_pending"] == 1
    assert status["state"] == "disconnected" and status["revoke_pending"] == 1
    assert retried["revoke_pending"] == 0


def test_two_workers_renewing_present_the_refresh_token_once(monkeypatch, fake):
    from services import chatgpt_tokens

    async def scenario(api, tokens, db):
        await connect(api, tokens, fake)
        await db.ai_settings.update_one({"id": "ai"}, {"$set": {"chatgpt.expires_ts": time.time() + 60}})
        return await asyncio.gather(chatgpt_tokens.access_token(), chatgpt_tokens.access_token())

    got = run(monkeypatch, scenario)
    refreshes = [r for r in fake.requests_to("/oauth/token") if b"refresh_token" in r.content
                 and b"grant_type=refresh_token" in r.content]
    assert len(refreshes) == 1
    assert {t for t, _ in got} <= {ACCESS_1, *[t for t, _ in got]}  # each got a working token


def test_a_renewal_finishing_after_a_disconnect_is_revoked_not_saved(monkeypatch, fake):
    from services import chatgpt_auth, chatgpt_tokens

    async def scenario(api, tokens, db):
        admin = auth(tokens["admin"])
        await connect(api, tokens, fake)
        real = chatgpt_auth._token_request

        async def disconnected_meanwhile(form, previous=None):
            out = await real(form, previous)
            await api.post("/api/admin/ai/chatgpt/disconnect", json=PASSWORD, headers=admin)
            return out

        monkeypatch.setattr(chatgpt_auth, "_token_request", disconnected_meanwhile)
        with pytest.raises(RuntimeError) as gone:
            await chatgpt_tokens.access_token(force_refresh=True)
        return gone.value, await db.ai_settings.find_one({"id": "ai"})

    gone, doc = run(monkeypatch, scenario)
    assert "disconnected" in str(gone) and doc["chatgpt"] is None
    assert "RT-SECRET-second-refresh-token" in [json.loads(r.content)["token"] for r in fake.requests_to("/oauth/revoke")]


# ----------------------------------------------------------------------------- P1-4: limits

def test_a_slow_trickle_hits_the_deadline_and_an_oversized_answer_is_dropped(monkeypatch, fake):
    from llm_compat import UserMessage
    from services import chatgpt_client

    async def trickle():
        for _ in range(100):
            await asyncio.sleep(0.05)
            yield b'data: {"type": "response.output_text.delta", "delta": "x"}\n\n'

    async def scenario(api, tokens, db):
        await connect(api, tokens, fake)
        await choose(api, tokens, provider="chatgpt")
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
    assert "did not answer within" in str(slow)
    assert "longer than allowed" in str(big)


def test_429_pauses_the_provider_and_calls_fail_fast_without_retrying(monkeypatch, fake):
    from llm_compat import UserMessage

    async def scenario(api, tokens, db):
        await connect(api, tokens, fake)
        await choose(api, tokens, provider="chatgpt")
        fake.responses = lambda req: httpx.Response(429, headers={"retry-after": "120"}, json={"error": "slow down"})
        with pytest.raises(RuntimeError) as limited:
            await chat().send_message(UserMessage(text="hi"))
        sent = len(fake.requests_to("/codex/responses"))
        with pytest.raises(RuntimeError) as paused:
            await chat().send_message(UserMessage(text="hi"))
        return limited.value, paused.value, sent, len(fake.requests_to("/codex/responses"))

    limited, paused, sent, sent_after = run(monkeypatch, scenario)
    assert "usage limit (429)" in str(limited) and "paused" in str(paused)
    assert sent == 1 and sent_after == 1  # one request, and none while paused


def test_hourly_quotas_are_per_user_and_dealership(monkeypatch, fake):
    from llm_compat import LlmChat, UserMessage

    async def scenario(api, tokens, db):
        monkeypatch.setenv("AI_LIMIT_USER_HOUR", "2")
        await connect(api, tokens, fake)
        await choose(api, tokens, provider="chatgpt")

        def dealer(uid):
            return LlmChat().with_model("openai", "gpt-5.2").for_purpose("ad_blurb", uid, "DA")

        ok = [await dealer("ua").send_message(UserMessage(text="hi")) for _ in range(2)]
        with pytest.raises(RuntimeError) as over:
            await dealer("ua").send_message(UserMessage(text="hi"))
        other = await dealer("ub").send_message(UserMessage(text="hi"))  # another user is unaffected
        return ok, over.value, other

    ok, over, other = run(monkeypatch, scenario)
    assert len(ok) == 2 and other and "hourly AI limit for this account" in str(over)


# ----------------------------------------------------------------------------- P1-5: privacy and provenance

def test_provider_text_is_never_logged_or_shown_and_purpose_is_required(monkeypatch, fake, caplog):
    from llm_compat import LlmChat, UserMessage

    async def scenario(api, tokens, db):
        await connect(api, tokens, fake)
        await choose(api, tokens, provider="chatgpt")
        fake.responses = lambda req: httpx.Response(400, json={"error": {"message": "ECHO seller ID 8001015009087"}})
        with caplog.at_level(logging.DEBUG):
            with pytest.raises(RuntimeError) as refused:
                await chat().send_message(UserMessage(text="hi"))
        with pytest.raises(RuntimeError) as no_purpose:
            await LlmChat().with_model("openai", "gpt-5.2").send_message(UserMessage(text="hi"))
        return refused.value, no_purpose.value

    refused, no_purpose = run(monkeypatch, scenario)
    assert "8001015009087" not in str(refused) and "8001015009087" not in caplog.text
    assert "refused the request (400)" in str(refused)
    assert "no approved purpose" in str(no_purpose)


def test_ai_results_record_what_produced_them_and_send_no_personal_data(monkeypatch, fake):
    async def scenario(api, tokens, db):
        await connect(api, tokens, fake)
        await choose(api, tokens, provider="chatgpt")
        fake.responses = lambda req: answer(json.dumps({"summary": "fine"}))
        await db.submissions.insert_one({
            "id": "sub-p", "dealership_id": "DA", "dealer_id": "ua", "make_name": "VW", "model_name": "Polo",
            "derivative_name": "1.0 TSI",
            "year": 2020, "seller_name": "Thandi Mokoena", "seller_phone": "+27821234567",
            "seller_email": "thandi@example.com", "seller_id_number": "8001015009087"})
        res = await api.post("/api/submissions/sub-p/vehicle-insights", headers=auth(tokens["a"]))
        stored = (await db.submissions.find_one({"id": "sub-p"}))["vehicle_insights"]
        return res, stored

    res, stored = run(monkeypatch, scenario)
    assert res.status_code == 200, res.text
    assert stored["provider"] == "chatgpt" and stored["model"] == "gpt-6-sol" and stored["prompt_version"] == "vehicle-only-2"
    sent = fake.requests_to("/codex/responses")[-1].content.decode()
    for personal in ("Thandi", "+27821234567", "thandi@example.com", "8001015009087"):
        assert personal not in sent


def test_a_valuation_without_a_believable_price_is_not_stored(monkeypatch, fake):
    async def scenario(api, tokens, db):
        await connect(api, tokens, fake)
        await choose(api, tokens, provider="chatgpt")
        await db.submissions.insert_one({"id": "sub-v", "dealership_id": "DA", "dealer_id": "ua", "make_name": "VW",
                                         "model_name": "Polo", "year": 2020})
        fake.responses = lambda req: answer(json.dumps({"retail_price_estimate_zar": -5, "confidence": "high"}))
        bad = await api.post("/api/submissions/sub-v/market-analysis", headers=auth(tokens["a"]))
        stored_bad = (await db.submissions.find_one({"id": "sub-v"})).get("market_analysis")
        fake.responses = lambda req: answer(json.dumps({"retail_price_estimate_zar": "R 199 000",
                                                        "recon_impact_zar": float("1e12")}))
        good = await api.post("/api/submissions/sub-v/market-analysis", headers=auth(tokens["a"]))
        return bad, stored_bad, good

    bad, stored_bad, good = run(monkeypatch, scenario)
    assert bad.status_code == 502 and "usable valuation" in bad.json()["detail"] and stored_bad is None
    analysis = good.json()["analysis"]
    assert analysis["retail_price_estimate_zar"] == 199000 and analysis["trade_price_estimate_zar"] == 169000
    assert "recon_impact_zar" not in analysis  # nonsense isn't shown as a figure


def test_refused_empty_and_cut_off_answers_are_errors(monkeypatch, fake):
    from llm_compat import UserMessage

    endings = {
        "declined": sse({"type": "response.refusal.delta", "delta": "no"}, {"type": "response.completed", "response": {}}),
        "empty answer": sse({"type": "response.completed", "response": {"output": []}}),
        "cut off": sse({"type": "response.output_text.delta", "delta": "{\"retail"}),
    }

    async def scenario(api, tokens, db):
        await connect(api, tokens, fake)
        await choose(api, tokens, provider="chatgpt")
        out = {}
        for name, body in endings.items():
            fake.responses = lambda req, b=body: httpx.Response(200, text=b)
            with pytest.raises(RuntimeError) as e:
                await chat().send_message(UserMessage(text="hi"))
            out[name] = str(e.value)
        return out

    out = run(monkeypatch, scenario)
    for name, err in out.items():
        assert name in err, (name, err)


def test_an_older_key_still_reads_after_rotation_and_a_lost_key_shows_unreadable(monkeypatch, fake):
    from cryptography.fernet import Fernet

    async def scenario(api, tokens, db):
        admin = auth(tokens["admin"])
        await connect(api, tokens, fake)
        old = __import__("os").environ["AI_TOKEN_ENCRYPTION_KEY"]
        monkeypatch.setenv("AI_TOKEN_ENCRYPTION_KEY", f"{Fernet.generate_key().decode()},{old}")
        rotated = (await api.get("/api/admin/ai", headers=admin)).json()["chatgpt"]["state"]
        monkeypatch.setenv("AI_TOKEN_ENCRYPTION_KEY", Fernet.generate_key().decode())
        lost = (await api.get("/api/admin/ai", headers=admin)).json()["chatgpt"]["state"]
        return rotated, lost

    rotated, lost = run(monkeypatch, scenario)
    assert rotated == "connected" and lost == "unreadable"
