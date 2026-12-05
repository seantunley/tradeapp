"""The AI layer's provider choice and the ChatGPT-subscription sign-in, through the real app against a fake OpenAI
(httpx.MockTransport: no real OpenAI or ChatGPT endpoint is ever called): admin-only, tokens encrypted at rest and
never returned, refresh before expiry, a dead sign-in reported clearly, model choice audited, and llm_compat
routing each call to the chosen provider and model. The #108 review's hardening is in test_ai_hardening.py."""
import base64
import json
import os
import time
import urllib.parse
from datetime import date

import httpx
import pytest
from cryptography.fernet import Fernet

from test_api_core import URL, auth, run

pytestmark = pytest.mark.skipif(not URL, reason="DATABASE_URL not set (run via `npm run test:backend`)")

REFRESH_1 = "RT-SECRET-first-refresh-token"
REFRESH_2 = "RT-SECRET-second-refresh-token"


def jwt(claims: dict) -> str:
    enc = lambda d: base64.urlsafe_b64encode(json.dumps(d).encode()).decode().rstrip("=")  # noqa: E731
    return f"{enc({'alg': 'none'})}.{enc(claims)}.sig"


AUTH_CLAIMS = {"https://api.openai.com/auth": {"chatgpt_account_id": "acct-123456789", "chatgpt_plan_type": "pro"}}
ACCESS_1 = jwt({**AUTH_CLAIMS, "n": 1})
ACCESS_2 = jwt({**AUTH_CLAIMS, "n": 2})
ID_TOKEN = jwt({**AUTH_CLAIMS, "email": "owner@example.com"})


def sse(*events) -> str:
    return "".join(f"data: {json.dumps(e)}\n\n" for e in events)


def answer(text: str) -> httpx.Response:
    return httpx.Response(200, text=sse({"type": "response.output_text.delta", "delta": text},
                                        {"type": "response.completed", "response": {"output": []}}))


class FakeOpenAI:
    """auth.openai.com and chatgpt.com/backend-api, as far as the app uses them."""

    def __init__(self):
        self.calls: list[httpx.Request] = []
        self.approved = False
        self.refresh = "ok"  # "ok" | "dead" | "down"
        self.revoke = "ok"  # "ok" | "down"
        self.refuse_models: set[str] = set()
        self.responses = None  # a function(request) -> Response, replacing the default answer
        self.issued = 0

    def __call__(self, req: httpx.Request) -> httpx.Response:
        self.calls.append(req)
        path = req.url.path
        if path.endswith("/deviceauth/usercode"):
            return httpx.Response(200, json={"device_auth_id": "dev-1", "user_code": "ABCD-1234", "interval": "1"})
        if path.endswith("/deviceauth/token"):
            if not self.approved:
                return httpx.Response(403, json={"error": "pending"})
            return httpx.Response(200, json={"authorization_code": "auth-code", "code_verifier": "verifier"})
        if path == "/oauth/token":
            form = dict(urllib.parse.parse_qsl(req.content.decode()))
            if form["grant_type"] == "authorization_code":
                self.issued += 1
                refresh = REFRESH_1 if self.issued == 1 else f"RT-SECRET-login-{self.issued}"
                return httpx.Response(200, json={"access_token": ACCESS_1, "refresh_token": refresh,
                                                 "id_token": ID_TOKEN, "expires_in": 3600})
            if self.refresh == "dead":
                return httpx.Response(400, json={"error": "invalid_grant", "error_description": "refresh_token_expired"})
            if self.refresh == "down":
                raise httpx.ConnectError("unreachable", request=req)
            return httpx.Response(200, json={"access_token": ACCESS_2, "refresh_token": REFRESH_2, "expires_in": 3600})
        if path == "/oauth/revoke":
            if self.revoke == "down":
                raise httpx.ConnectError("unreachable", request=req)
            return httpx.Response(200, json={})
        if path.endswith("/codex/responses"):
            if self.responses:
                return self.responses(req)
            body = json.loads(req.content)
            if body["model"] in self.refuse_models:
                return httpx.Response(400, json={"detail": f"The '{body['model']}' model is not supported when using Codex with a ChatGPT account."})
            return answer(json.dumps({"answer": body["model"], "auth": req.headers["authorization"][-6:]}))
        return httpx.Response(404)

    def requests_to(self, suffix: str) -> list[httpx.Request]:
        return [c for c in self.calls if c.url.path.endswith(suffix)]


@pytest.fixture
def fake(monkeypatch):
    for name in ("JWT_SECRET", "ADMIN_PASSWORD", "DB_NAME"):  # as test_api_core.run, before the app is imported
        os.environ.setdefault(name, "test-only")
    import server  # noqa: F401
    import governance
    import docstore
    from services import ai_guard, chatgpt_auth

    f = FakeOpenAI()
    monkeypatch.setattr(chatgpt_auth, "_transport", httpx.MockTransport(f))
    monkeypatch.setattr(chatgpt_auth, "MIN_POLL_SEC", 0)  # the tests poll back to back
    monkeypatch.setenv("CHATGPT_OAUTH_CLIENT_ID", "test-client-id")
    monkeypatch.setenv("AI_TOKEN_ENCRYPTION_KEY", Fernet.generate_key().decode())
    monkeypatch.delenv("OPENAI_API_KEY", raising=False)
    monkeypatch.delenv("AI_CHATGPT_SUBSCRIPTION", raising=False)
    monkeypatch.setattr(docstore, "AUDIT_HOOK", governance.change_entries)  # document writes audited too
    ai_guard.reset()
    return f


def audited(db):
    import governance
    return db[governance.AUDIT_COLLECTION].find({}, {"_id": 0}).to_list(None)


async def setup_audit(monkeypatch, db):
    import governance
    monkeypatch.setattr(governance, "_db", db)


async def make_operator(db, uid="adm"):
    """AI changes need a security operator (#85) with a recent second factor; the test tokens carry one (#80)."""
    await db.users.update_one({"id": uid}, {"$set": {"security_operator": True}})


async def connect(api, tokens, fake, db, who="admin"):
    await make_operator(db)
    admin = auth(tokens[who])
    start = await api.post("/api/admin/ai/chatgpt/start", headers=admin)
    assert start.status_code == 200, start.text
    code = start.json()["user_code"]
    waiting = await api.post("/api/admin/ai/chatgpt/complete", json={"user_code": code}, headers=admin)
    fake.approved = True
    done = await api.post("/api/admin/ai/chatgpt/complete", json={"user_code": code}, headers=admin)
    fake.approved = False
    return start, waiting, done


async def choose(api, tokens, db, **change):
    await make_operator(db)
    admin = auth(tokens["admin"])
    revision = (await api.get("/api/admin/ai", headers=admin)).json()["revision"]
    return await api.put("/api/admin/ai/settings", json={**change, "revision": revision}, headers=admin)


def chat(system: str = "", purpose: str = "vehicle_insights"):
    from llm_compat import LlmChat
    return LlmChat(system_message=system).with_model("openai", "gpt-5.2").for_purpose(purpose, "adm")


async def raw_rows(db, name):
    """Every stored row of a collection exactly as PostgreSQL holds it."""
    coll = db[name]
    pool = await coll._conn_pool()
    async with pool.acquire() as c:
        return " ".join(str(r["raw"]) for r in await c.fetch(f"SELECT raw FROM {coll._tbl}"))


def test_admin_only_and_never_cached(monkeypatch, fake):
    async def scenario(api, tokens, db):
        dealer = auth(tokens["a"])
        refused = [
            await api.get("/api/admin/ai", headers=dealer),
            await api.post("/api/admin/ai/chatgpt/start", headers=dealer),
            await api.post("/api/admin/ai/chatgpt/complete", json={"user_code": "X"}, headers=dealer),
            await api.post("/api/admin/ai/chatgpt/cancel", headers=dealer),
            await api.post("/api/admin/ai/chatgpt/disconnect", headers=dealer),
            await api.post("/api/admin/ai/chatgpt/retry-revoke", headers=dealer),
            await api.get("/api/admin/ai/models", headers=dealer),
            await api.put("/api/admin/ai/settings", json={"model": "gpt-5.2", "revision": 0}, headers=dealer),
        ]
        anonymous = await api.get("/api/admin/ai")
        ok = await api.get("/api/admin/ai", headers=auth(tokens["admin"]))
        models = await api.get("/api/admin/ai/models?provider=chatgpt", headers=auth(tokens["admin"]))
        return refused, anonymous, ok, models

    refused, anonymous, ok, models = run(monkeypatch, scenario)
    assert [r.status_code for r in refused] == [403] * 8
    assert anonymous.status_code == 401
    assert ok.status_code == 200 and "no-store" in ok.headers["cache-control"]
    assert "no-store" in models.headers["cache-control"]
    body = ok.json()
    assert body["provider"] == "openai_api" and body["model"] == "gpt-5.2" and body["revision"] == 0
    assert body["chatgpt"]["state"] == "disconnected" and body["openai_api"]["configured"] is False
    assert body["config"]["subscription_enabled"] is True  # not production
    assert [m["id"] for m in models.json()["models"]][0] == "gpt-6-sol"
    assert not fake.calls  # looking never talks to OpenAI


def test_sign_in_stores_tokens_encrypted_and_never_returns_them(monkeypatch, fake):
    async def scenario(api, tokens, db):
        await setup_audit(monkeypatch, db)
        admin = auth(tokens["admin"])
        start, waiting, done = await connect(api, tokens, fake, db)
        stale = await api.post("/api/admin/ai/chatgpt/complete", json={"user_code": "OTHER"}, headers=admin)
        status = await api.get("/api/admin/ai", headers=admin)
        stored = await raw_rows(db, "ai_settings") + await raw_rows(db, "audit_events")
        return start, waiting, done, stale, status, stored, await audited(db)

    start, waiting, done, stale, status, stored, events = run(monkeypatch, scenario)
    assert start.json()["verification_url"] == "https://auth.openai.com/codex/device"
    assert waiting.json()["state"] == "pending"
    assert done.json()["state"] == "connected"
    assert stale.json()["state"] == "expired"  # the sign-in is finished; nothing is pending any more
    chat_ = status.json()["chatgpt"]
    assert chat_["state"] == "connected" and chat_["email"] == "owner@example.com" and chat_["plan"] == "pro"
    assert chat_["account"] == "…456789" and chat_["expires_at"] and chat_["connected_at"]
    for secret in (ACCESS_1, REFRESH_1, "dev-1", "auth-code"):
        assert secret not in stored, f"{secret} stored in clear"
        for r in (start, waiting, done, status):
            assert secret not in r.text
    names = [e.get("event") for e in events]
    assert "ai.chatgpt_signin_started" in names and "ai.chatgpt_connected" in names


def test_production_refuses_the_subscription_whatever_the_setting(monkeypatch, fake):
    from core import config

    async def scenario(api, tokens, db):
        admin = auth(tokens["admin"])
        await make_operator(db)
        monkeypatch.setattr(config, "IS_PRODUCTION", True)
        monkeypatch.setenv("AI_CHATGPT_SUBSCRIPTION", "on")  # asked for, and still refused: production uses the API
        start = await api.post("/api/admin/ai/chatgpt/start", headers=admin)
        status = (await api.get("/api/admin/ai", headers=admin)).json()["config"]
        return start, status, await db.ai_settings.find_one({"id": "ai"})

    start, status, doc = run(monkeypatch, scenario)
    assert start.status_code == 503 and "switched off" in start.json()["detail"]
    assert status["subscription_enabled"] is False
    assert doc is None and not fake.calls  # refused before OpenAI was asked


def test_hosted_development_stage_allows_the_subscription(monkeypatch):
    """The hosted development server runs APP_ENV=production with APP_STAGE=development: the owner's subscription can
    be tested there, still switchable off, and never on the commercial service (APP_STAGE=production)."""
    from core import config
    from services import ai_settings

    monkeypatch.setattr(config, "IS_PRODUCTION", True)
    monkeypatch.delenv("AI_CHATGPT_SUBSCRIPTION", raising=False)
    monkeypatch.setattr(config, "APP_STAGE", "development")
    assert ai_settings.subscription_enabled() is True
    monkeypatch.setenv("AI_CHATGPT_SUBSCRIPTION", "off")
    assert ai_settings.subscription_enabled() is False
    monkeypatch.setenv("AI_CHATGPT_SUBSCRIPTION", "on")
    monkeypatch.setattr(config, "APP_STAGE", "production")
    assert ai_settings.subscription_enabled() is False


def test_the_startup_check_follows_the_stage(monkeypatch):
    """The development server may use the subscription, so its startup check doesn't call it refused (a false alarm
    on the operations dashboard); it says only that everyone else needs the API key. The commercial service refuses it."""
    import asyncio

    from core import config
    from services import ai_settings

    async def chatgpt():
        return {"provider": "chatgpt"}
    monkeypatch.setattr(ai_settings, "load", chatgpt)
    monkeypatch.setattr(config, "IS_PRODUCTION", True)
    monkeypatch.delenv("AI_CHATGPT_SUBSCRIPTION", raising=False)
    monkeypatch.delenv("OPENAI_API_KEY", raising=False)
    monkeypatch.setattr(config, "APP_STAGE", "development")
    dev = asyncio.run(ai_settings.check_deployment())
    assert "refuses" not in dev and "serves only the admin who connected it" in dev
    monkeypatch.setenv("OPENAI_API_KEY", "sk-test-only")
    assert asyncio.run(ai_settings.check_deployment()) is None  # nothing wrong on development
    monkeypatch.setattr(config, "APP_STAGE", "production")
    assert "production refuses" in asyncio.run(ai_settings.check_deployment())


def test_refreshes_before_expiry_and_reports_a_dead_sign_in(monkeypatch, fake):
    from llm_compat import UserMessage
    from services import ai_settings

    async def scenario(api, tokens, db):
        await setup_audit(monkeypatch, db)
        admin = auth(tokens["admin"])
        await connect(api, tokens, fake, db)
        chosen = await choose(api, tokens, db, provider="chatgpt")
        # Two minutes left: inside the renewal margin, so the next call renews first.
        await db.ai_settings.update_one({"id": "ai"}, {"$set": {"chatgpt.expires_ts": time.time() + 120}})
        reply = await chat("sys").send_message(UserMessage(text="hi"))
        renewed = ai_settings.decrypt((await db.ai_settings.find_one({"id": "ai"}))["chatgpt"]["token_enc"])

        # The login dies at OpenAI: the next renewal fails for good.
        fake.refresh = "dead"
        await db.ai_settings.update_one({"id": "ai"}, {"$set": {"chatgpt.expires_ts": time.time() - 1}})
        with pytest.raises(RuntimeError) as dead:
            await chat().send_message(UserMessage(text="hi"))
        await db.submissions.insert_one({"id": "sub-ai", "dealership_id": "DA", "dealer_id": "ua", "make_name": "VW",
                                         "model_name": "Polo", "derivative_name": "1.0 TSI", "year": 2020})
        endpoint = await api.post("/api/submissions/sub-ai/vehicle-insights", headers=admin)
        status = await api.get("/api/admin/ai", headers=admin)
        return chosen, reply, renewed, dead.value, endpoint, status, await audited(db)

    chosen, reply, renewed, dead, endpoint, status, events = run(monkeypatch, scenario)
    assert chosen.json()["provider"] == "chatgpt"
    assert json.loads(reply)["auth"] == ACCESS_2[-6:]  # the call went out on the renewed token
    assert renewed == {"access": ACCESS_2, "refresh": REFRESH_2}
    assert str(dead).startswith("AI unavailable: ChatGPT sign-in expired")
    assert endpoint.status_code == 502 and "AI unavailable: ChatGPT sign-in expired" in endpoint.json()["detail"]
    assert status.json()["chatgpt"]["state"] == "expired"
    assert "ai.chatgpt_signin_expired" in [e.get("event") for e in events]


def test_renewal_outage_keeps_a_still_valid_token(monkeypatch, fake):
    from llm_compat import UserMessage

    async def scenario(api, tokens, db):
        await connect(api, tokens, fake, db)
        await choose(api, tokens, db, provider="chatgpt")
        fake.refresh = "down"
        await db.ai_settings.update_one({"id": "ai"}, {"$set": {"chatgpt.expires_ts": time.time() + 60}})
        ok = await chat().send_message(UserMessage(text="hi"))
        await db.ai_settings.update_one({"id": "ai"}, {"$set": {"chatgpt.expires_ts": time.time() - 1}})
        with pytest.raises(RuntimeError) as down:
            await chat().send_message(UserMessage(text="hi"))
        lease = (await db.ai_settings.find_one({"id": "ai"}))["chatgpt"].get("refresh_lease")
        return ok, down.value, lease

    ok, down, lease = run(monkeypatch, scenario)
    assert json.loads(ok)["auth"] == ACCESS_1[-6:]
    assert str(down).startswith("AI unavailable: could not renew the ChatGPT sign-in")
    assert lease is None  # a failed renewal gives its lease back


def test_provider_and_model_choice_is_validated_revisioned_and_audited(monkeypatch, fake):
    async def scenario(api, tokens, db):
        await setup_audit(monkeypatch, db)
        admin = auth(tokens["admin"])
        too_early = await choose(api, tokens, db, provider="chatgpt")
        await connect(api, tokens, fake, db)
        unknown = await choose(api, tokens, db, provider="chatgpt", model="gpt-banana")
        chosen = await choose(api, tokens, db, provider="chatgpt", model="gpt-5.6-terra")
        stale = await api.put("/api/admin/ai/settings", json={"model": "gpt-6-luna", "revision": 0},
                              headers=admin)
        models = await api.get("/api/admin/ai/models", headers=admin)
        return too_early, unknown, chosen, stale, models, await audited(db)

    too_early, unknown, chosen, stale, models, events = run(monkeypatch, scenario)
    assert too_early.status_code == 409
    assert unknown.status_code == 400
    assert chosen.status_code == 200 and chosen.json()["model"] == "gpt-5.6-terra" and chosen.json()["revision"] == 1
    assert stale.status_code == 409 and "meanwhile" in stale.json()["detail"]  # made from an old revision
    assert models.json()["provider"] == "chatgpt" and models.json()["current"] == "gpt-5.6-terra"
    by_event = {e.get("event"): e for e in events}
    assert by_event["ai.provider_changed"]["details"] == {"from": "openai_api", "to": "chatgpt"}
    assert by_event["ai.model_changed"]["details"] == {"provider": "chatgpt", "from": "gpt-6-sol", "to": "gpt-5.6-terra"}
    assert by_event["ai.model_changed"]["actor_id"] == "adm"


def test_llm_compat_routes_to_the_chosen_provider_and_reports_a_refused_model(monkeypatch, fake):
    import openai
    from llm_compat import LlmChat, UserMessage

    used = []

    class FakeAsyncOpenAI:
        def __init__(self, api_key, **kw):
            self.chat = self
            self.completions = self

        async def create(self, model, messages, **kw):
            used.append((model, kw.get("max_completion_tokens")))
            msg = type("M", (), {"content": "from the api", "refusal": None})
            return type("R", (), {"choices": [type("C", (), {"message": msg, "finish_reason": "stop"})]})

    monkeypatch.setattr(openai, "AsyncOpenAI", FakeAsyncOpenAI)

    async def scenario(api, tokens, db):
        monkeypatch.setenv("OPENAI_API_KEY", "sk-test-placeholder")
        api_chat = chat()
        api_reply = await api_chat.send_message(UserMessage(text="hi"))
        await connect(api, tokens, fake, db)
        await choose(api, tokens, db, provider="chatgpt")
        sub_chat = chat("You value cars.")
        reply = await sub_chat.send_message(UserMessage(text="hi"))
        fake.refuse_models = {"gpt-6-sol"}  # not on this plan: reported, never swapped for another model
        with pytest.raises(RuntimeError) as refused:
            await chat().send_message(UserMessage(text="hi"))
        stored = await db.ai_settings.find_one({"id": "ai"})
        gemini = LlmChat().with_model("gemini", "gemini-2.5-flash")
        return (api_reply, api_chat.provider_used, reply, sub_chat.provider_used, sub_chat.model_used, refused.value,
                stored["models"], gemini.provider)

    api_reply, api_provider, reply, provider, model_used, refused, models, gemini_provider = run(monkeypatch, scenario)
    assert api_reply == "from the api" and api_provider == "openai_api" and used == [("gpt-5.2", 2000)]
    assert json.loads(reply)["answer"] == "gpt-6-sol" and provider == "chatgpt" and model_used == "gpt-6-sol"
    assert "can't use the chosen model" in str(refused)
    sent = [json.loads(r.content) for r in fake.requests_to("/codex/responses")]
    assert [b["model"] for b in sent] == ["gpt-6-sol", "gpt-6-sol"]  # no fallback to another model
    assert sent[0]["instructions"].startswith("You value cars.") and sent[0]["store"] is False
    assert fake.requests_to("/codex/responses")[-1].headers["chatgpt-account-id"] == "acct-123456789"
    assert models["chatgpt"] == "gpt-6-sol"  # the admin's choice is never changed behind their back
    assert gemini_provider == "gemini"  # licence-disc reading is untouched


def test_disconnect_revokes_and_returns_to_the_api_key(monkeypatch, fake):
    async def scenario(api, tokens, db):
        await setup_audit(monkeypatch, db)
        admin = auth(tokens["admin"])
        await connect(api, tokens, fake, db)
        await choose(api, tokens, db, provider="chatgpt")
        out = await api.post("/api/admin/ai/chatgpt/disconnect", headers=admin)
        return out, await db.ai_settings.find_one({"id": "ai"}), await audited(db)

    out, doc, events = run(monkeypatch, scenario)
    assert out.json()["revoked"] is True and out.json()["revoke_pending"] == 0
    assert out.json()["status"]["chatgpt"]["state"] == "disconnected" and out.json()["status"]["provider"] == "openai_api"
    assert doc["chatgpt"] is None and doc["provider"] == "openai_api" and not doc.get("revoke_backlog_enc")
    revoke = json.loads(fake.requests_to("/oauth/revoke")[0].content)
    assert revoke == {"token": REFRESH_1, "token_type_hint": "refresh_token", "client_id": "test-client-id"}
    gone = next(e for e in events if e.get("event") == "ai.chatgpt_disconnected")
    assert gone["details"]["provider_before"] == "chatgpt"
    assert "ai.chatgpt_revoked" in [e.get("event") for e in events]


def test_protocol_helpers():
    from services import chatgpt_protocol as p

    assert p.is_retired("gpt-5.4", today=date(2026, 12, 1)) and not p.is_retired("gpt-5.6-luna")
    assert p.is_model_rejection(400, "The model is not supported") and not p.is_model_rejection(429, "model not supported")
    cut = p.parse_stream(sse({"type": "response.output_text.delta", "delta": "half a sente"}))
    assert cut["text"] == "half a sente" and cut["incomplete"] and not cut["failed"]
    items = p.parse_stream(sse({"type": "response.output_item.done", "item": {"type": "message", "content": [
        {"type": "output_text", "text": "whole"}]}}, {"type": "response.completed", "response": {"output": []}}))
    assert items["text"] == "whole" and not items["incomplete"] and not items["refused"]
    refusal = p.parse_stream(sse({"type": "response.refusal.delta", "delta": "I can't"},
                                 {"type": "response.completed", "response": {"output": []}}))
    assert refusal["refused"]
    failed = p.parse_stream(sse({"type": "response.failed", "response": {"error": {
        "code": "server_error", "message": "echo: the seller's ID is 800101..."}}}))
    assert failed["failed"] == "server_error"  # the code only: never the message, which can echo the input
    long = p.parse_stream(sse({"type": "response.output_text.delta", "delta": "x" * 50}), max_chars=10)
    assert long["too_long"]
    assert p.account_info(ID_TOKEN, None) == {"account_id": "acct-123456789", "email": "owner@example.com", "plan": "pro"}
