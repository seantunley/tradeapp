"""The AI layer's provider choice and the ChatGPT-subscription sign-in, through the real app against a fake OpenAI
(httpx.MockTransport: no real OpenAI or ChatGPT endpoint is ever called): admin-only, tokens encrypted at rest and
never returned, refresh before expiry, a dead sign-in reported clearly, model choice audited, and llm_compat
routing each call to the chosen provider and model."""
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
    enc = lambda d: base64.urlsafe_b64encode(json.dumps(d).encode()).decode().rstrip("=")
    return f"{enc({'alg': 'none'})}.{enc(claims)}.sig"


AUTH_CLAIMS = {"https://api.openai.com/auth": {"chatgpt_account_id": "acct-123456789", "chatgpt_plan_type": "pro"}}
ACCESS_1 = jwt({**AUTH_CLAIMS, "n": 1})
ACCESS_2 = jwt({**AUTH_CLAIMS, "n": 2})
ID_TOKEN = jwt({**AUTH_CLAIMS, "email": "owner@example.com"})


def sse(*events) -> str:
    return "".join(f"data: {json.dumps(e)}\n\n" for e in events)


class FakeOpenAI:
    """auth.openai.com and chatgpt.com/backend-api, as far as the app uses them."""

    def __init__(self):
        self.calls: list[httpx.Request] = []
        self.approved = False
        self.refresh = "ok"  # "ok" | "dead" | "down"
        self.refuse_models: set[str] = set()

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
                return httpx.Response(200, json={"access_token": ACCESS_1, "refresh_token": REFRESH_1,
                                                 "id_token": ID_TOKEN, "expires_in": 3600})
            if self.refresh == "dead":
                return httpx.Response(400, json={"error": "invalid_grant", "error_description": "refresh_token_expired"})
            if self.refresh == "down":
                raise httpx.ConnectError("unreachable", request=req)
            return httpx.Response(200, json={"access_token": ACCESS_2, "refresh_token": REFRESH_2, "expires_in": 3600})
        if path == "/oauth/revoke":
            return httpx.Response(200, json={})
        if path.endswith("/codex/responses"):
            body = json.loads(req.content)
            if body["model"] in self.refuse_models:
                return httpx.Response(400, json={"detail": f"The '{body['model']}' model is not supported when using Codex with a ChatGPT account."})
            text = json.dumps({"answer": body["model"], "auth": req.headers["authorization"][-6:]})
            return httpx.Response(200, text=sse({"type": "response.output_text.delta", "delta": text},
                                                 {"type": "response.completed", "response": {"output": []}}))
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
    from services import chatgpt_auth

    f = FakeOpenAI()
    monkeypatch.setattr(chatgpt_auth, "_transport", httpx.MockTransport(f))
    monkeypatch.setenv("CHATGPT_OAUTH_CLIENT_ID", "test-client-id")
    monkeypatch.setenv("AI_TOKEN_ENCRYPTION_KEY", Fernet.generate_key().decode())
    monkeypatch.delenv("OPENAI_API_KEY", raising=False)
    monkeypatch.setattr(docstore, "AUDIT_HOOK", governance.change_entries)  # document writes audited too
    return f


def audited(db):
    import governance
    return db[governance.AUDIT_COLLECTION].find({}, {"_id": 0}).to_list(None)


async def setup_audit(monkeypatch, db):
    import governance
    monkeypatch.setattr(governance, "_db", db)


async def connect(api, tokens, fake):
    admin = auth(tokens["admin"])
    start = await api.post("/api/admin/ai/chatgpt/start", headers=admin)
    assert start.status_code == 200, start.text
    code = start.json()["user_code"]
    waiting = await api.post("/api/admin/ai/chatgpt/complete", json={"user_code": code}, headers=admin)
    fake.approved = True
    done = await api.post("/api/admin/ai/chatgpt/complete", json={"user_code": code}, headers=admin)
    return start, waiting, done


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
            await api.post("/api/admin/ai/chatgpt/disconnect", headers=dealer),
            await api.get("/api/admin/ai/models", headers=dealer),
            await api.put("/api/admin/ai/settings", json={"model": "gpt-5.2"}, headers=dealer),
        ]
        anonymous = await api.get("/api/admin/ai")
        ok = await api.get("/api/admin/ai", headers=auth(tokens["admin"]))
        models = await api.get("/api/admin/ai/models?provider=chatgpt", headers=auth(tokens["admin"]))
        return refused, anonymous, ok, models

    refused, anonymous, ok, models = run(monkeypatch, scenario)
    assert [r.status_code for r in refused] == [403] * 6
    assert anonymous.status_code == 401
    assert ok.status_code == 200 and "no-store" in ok.headers["cache-control"]
    assert "no-store" in models.headers["cache-control"]
    body = ok.json()
    assert body["provider"] == "openai_api" and body["model"] == "gpt-5.2"
    assert body["chatgpt"]["state"] == "disconnected" and body["openai_api"]["configured"] is False
    assert [m["id"] for m in models.json()["models"]][0] == "gpt-6-sol"
    assert not fake.calls  # looking never talks to OpenAI


def test_sign_in_stores_tokens_encrypted_and_never_returns_them(monkeypatch, fake):
    async def scenario(api, tokens, db):
        await setup_audit(monkeypatch, db)
        admin = auth(tokens["admin"])
        start, waiting, done = await connect(api, tokens, fake)
        stale = await api.post("/api/admin/ai/chatgpt/complete", json={"user_code": "OTHER"}, headers=admin)
        status = await api.get("/api/admin/ai", headers=admin)
        stored = await raw_rows(db, "ai_settings") + await raw_rows(db, "audit_events")
        return start, waiting, done, stale, status, stored, await audited(db)

    start, waiting, done, stale, status, stored, events = run(monkeypatch, scenario)
    assert start.json()["verification_url"] == "https://auth.openai.com/codex/device"
    assert waiting.json()["state"] == "pending"
    assert done.json()["state"] == "connected"
    assert stale.json()["state"] == "expired"  # the sign-in is finished; nothing is pending any more
    chat = status.json()["chatgpt"]
    assert chat["state"] == "connected" and chat["email"] == "owner@example.com" and chat["plan"] == "pro"
    assert chat["account"] == "…456789" and chat["expires_at"] and chat["connected_at"]
    for secret in (ACCESS_1, REFRESH_1, "dev-1", "auth-code"):
        assert secret not in stored, f"{secret} stored in clear"
        for r in (start, waiting, done, status):
            assert secret not in r.text
    names = [e.get("event") for e in events]
    assert "ai.chatgpt_signin_started" in names and "ai.chatgpt_connected" in names


def test_production_refuses_to_store_tokens_without_the_key(monkeypatch, fake):
    from core import config

    async def scenario(api, tokens, db):
        monkeypatch.setattr(config, "IS_PRODUCTION", True)
        monkeypatch.delenv("AI_TOKEN_ENCRYPTION_KEY")
        start = await api.post("/api/admin/ai/chatgpt/start", headers=auth(tokens["admin"]))
        status = await api.get("/api/admin/ai", headers=auth(tokens["admin"]))
        return start, status, await db.ai_settings.find_one({"id": "ai"})

    start, status, doc = run(monkeypatch, scenario)
    assert start.status_code == 503 and "AI_TOKEN_ENCRYPTION_KEY" in start.json()["detail"]
    assert status.json()["config"]["can_store_tokens"] is False
    assert doc is None and not fake.calls  # refused before OpenAI was asked


def test_refreshes_before_expiry_and_reports_a_dead_sign_in(monkeypatch, fake):
    from llm_compat import LlmChat, UserMessage
    from services import ai_settings

    async def scenario(api, tokens, db):
        await setup_audit(monkeypatch, db)
        admin = auth(tokens["admin"])
        await connect(api, tokens, fake)
        chosen = await api.put("/api/admin/ai/settings", json={"provider": "chatgpt"}, headers=admin)
        # Two minutes left: inside the renewal margin, so the next call renews first.
        await db.ai_settings.update_one({"id": "ai"}, {"$set": {"chatgpt.expires_ts": time.time() + 120}})
        reply = await LlmChat(system_message="sys").with_model("openai", "gpt-5.2").send_message(UserMessage(text="hi"))
        renewed = ai_settings.decrypt((await db.ai_settings.find_one({"id": "ai"}))["chatgpt"]["token_enc"])

        # The login dies at OpenAI: the next renewal fails for good.
        fake.refresh = "dead"
        await db.ai_settings.update_one({"id": "ai"}, {"$set": {"chatgpt.expires_ts": time.time() - 1}})
        with pytest.raises(RuntimeError) as dead:
            await LlmChat().with_model("openai", "gpt-5.2").send_message(UserMessage(text="hi"))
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
    from llm_compat import LlmChat, UserMessage

    async def scenario(api, tokens, db):
        await connect(api, tokens, fake)
        await api.put("/api/admin/ai/settings", json={"provider": "chatgpt"}, headers=auth(tokens["admin"]))
        fake.refresh = "down"
        await db.ai_settings.update_one({"id": "ai"}, {"$set": {"chatgpt.expires_ts": time.time() + 60}})
        ok = await LlmChat().send_message(UserMessage(text="hi"))
        await db.ai_settings.update_one({"id": "ai"}, {"$set": {"chatgpt.expires_ts": time.time() - 1}})
        with pytest.raises(RuntimeError) as down:
            await LlmChat().send_message(UserMessage(text="hi"))
        return ok, down.value

    ok, down = run(monkeypatch, scenario)
    assert json.loads(ok)["auth"] == ACCESS_1[-6:]
    assert str(down).startswith("AI unavailable: could not renew the ChatGPT sign-in")


def test_provider_and_model_choice_is_validated_and_audited(monkeypatch, fake):
    async def scenario(api, tokens, db):
        await setup_audit(monkeypatch, db)
        admin = auth(tokens["admin"])
        too_early = await api.put("/api/admin/ai/settings", json={"provider": "chatgpt"}, headers=admin)
        await connect(api, tokens, fake)
        unknown = await api.put("/api/admin/ai/settings", json={"provider": "chatgpt", "model": "gpt-banana"}, headers=admin)
        chosen = await api.put("/api/admin/ai/settings", json={"provider": "chatgpt", "model": "gpt-5.6-terra"}, headers=admin)
        models = await api.get("/api/admin/ai/models", headers=admin)
        return too_early, unknown, chosen, models, await audited(db)

    too_early, unknown, chosen, models, events = run(monkeypatch, scenario)
    assert too_early.status_code == 409
    assert unknown.status_code == 400
    assert chosen.status_code == 200 and chosen.json()["model"] == "gpt-5.6-terra"
    assert models.json()["provider"] == "chatgpt" and models.json()["current"] == "gpt-5.6-terra"
    by_event = {e.get("event"): e for e in events}
    assert by_event["ai.provider_changed"]["details"] == {"from": "openai_api", "to": "chatgpt"}
    assert by_event["ai.model_changed"]["details"] == {"provider": "chatgpt", "from": "gpt-6-sol", "to": "gpt-5.6-terra"}
    assert by_event["ai.model_changed"]["actor_id"] == "adm"


def test_llm_compat_routes_to_the_chosen_provider_and_model(monkeypatch, fake):
    import openai
    from llm_compat import LlmChat, UserMessage

    used = []

    class FakeAsyncOpenAI:
        def __init__(self, api_key):
            self.chat = self
            self.completions = self

        async def create(self, model, messages, **kw):
            used.append(model)
            msg = type("M", (), {"content": "from the api"})
            return type("R", (), {"choices": [type("C", (), {"message": msg})]})

    monkeypatch.setattr(openai, "AsyncOpenAI", FakeAsyncOpenAI)

    async def scenario(api, tokens, db):
        await setup_audit(monkeypatch, db)
        admin = auth(tokens["admin"])
        monkeypatch.setenv("OPENAI_API_KEY", "sk-test-placeholder")
        api_reply = await LlmChat().with_model("openai", "gpt-5.2").send_message(UserMessage(text="hi"))
        await connect(api, tokens, fake)
        await api.put("/api/admin/ai/settings", json={"provider": "chatgpt"}, headers=admin)
        fake.refuse_models = {"gpt-6-sol"}  # not on this plan: falls through to the next model
        chat = LlmChat(system_message="You value cars.").with_model("openai", "gpt-5.2")
        reply = await chat.send_message(UserMessage(text="hi"))
        stored = await db.ai_settings.find_one({"id": "ai"})
        gemini = LlmChat().with_model("gemini", "gemini-2.5-flash")
        return api_reply, reply, chat.model_used, stored["models"], gemini.provider, await audited(db)

    api_reply, reply, model_used, models, gemini_provider, events = run(monkeypatch, scenario)
    assert api_reply == "from the api" and used == ["gpt-5.2"]
    assert json.loads(reply)["answer"] == "gpt-5.6-terra" and model_used == "gpt-5.6-terra"
    sent = [json.loads(r.content) for r in fake.requests_to("/codex/responses")]
    assert [b["model"] for b in sent] == ["gpt-6-sol", "gpt-5.6-terra"]
    assert sent[-1]["instructions"].startswith("You value cars.") and sent[-1]["store"] is False
    assert fake.requests_to("/codex/responses")[-1].headers["chatgpt-account-id"] == "acct-123456789"
    assert models["chatgpt"] == "gpt-5.6-terra"  # the model that answered is kept
    assert "ai.model_switched" in [e.get("event") for e in events]
    assert gemini_provider == "gemini"  # licence-disc reading is untouched


def test_disconnect_revokes_and_returns_to_the_api_key(monkeypatch, fake):
    async def scenario(api, tokens, db):
        await setup_audit(monkeypatch, db)
        admin = auth(tokens["admin"])
        await connect(api, tokens, fake)
        await api.put("/api/admin/ai/settings", json={"provider": "chatgpt"}, headers=admin)
        out = await api.post("/api/admin/ai/chatgpt/disconnect", headers=admin)
        return out, await db.ai_settings.find_one({"id": "ai"}), await audited(db)

    out, doc, events = run(monkeypatch, scenario)
    assert out.json()["revoked"] is True
    assert out.json()["status"]["chatgpt"]["state"] == "disconnected" and out.json()["status"]["provider"] == "openai_api"
    assert doc["chatgpt"] is None and doc["provider"] == "openai_api"
    revoke = json.loads(fake.requests_to("/oauth/revoke")[0].content)
    assert revoke == {"token": REFRESH_1, "token_type_hint": "refresh_token", "client_id": "test-client-id"}
    gone = next(e for e in events if e.get("event") == "ai.chatgpt_disconnected")
    assert gone["details"]["revoked_at_openai"] is True and gone["details"]["provider_before"] == "chatgpt"


def test_protocol_helpers():
    from services import chatgpt_protocol as p

    assert p.model_candidates("gpt-5.4", today=date(2026, 12, 1))[0] == "gpt-6-sol"  # retired: skipped
    assert p.model_candidates("gpt-5.6-luna")[0] == "gpt-5.6-luna"
    assert p.is_model_rejection(400, "The model is not supported") and not p.is_model_rejection(429, "model not supported")
    cut = p.parse_stream(sse({"type": "response.output_text.delta", "delta": "half a sente"}))
    assert cut == {"text": "half a sente", "incomplete": True, "failed": None}
    items = p.parse_stream(sse({"type": "response.output_item.done", "item": {"type": "message", "content": [
        {"type": "output_text", "text": "whole"}]}}, {"type": "response.completed", "response": {"output": []}}))
    assert items == {"text": "whole", "incomplete": False, "failed": None}
    assert p.account_info(ID_TOKEN, None) == {"account_id": "acct-123456789", "email": "owner@example.com", "plan": "pro"}
