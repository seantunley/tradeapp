"""Claude as the AI provider (services/anthropic_client.py), through the real app against a fake Anthropic API
(httpx2.MockTransport: the real API is never called): the key is admin-only to load, checked before it is kept,
encrypted at rest, never returned or audited, Claude can't be chosen without it, removing it falls back to the
OpenAI API key, and llm_compat sends the chosen Claude model the masked text with the server-side fallback."""
import json

import anthropic
import httpx2
import pytest

from test_ai_provider import audited, chat, choose, fake, make_operator, raw_rows, setup_audit  # noqa: F401
from test_api_core import URL, auth, run

pytestmark = pytest.mark.skipif(not URL, reason="DATABASE_URL not set (run via `npm run test:backend`)")

GOOD = "sk-ant-api03-" + "A" * 40 + "wxyz"
BAD = "sk-ant-api03-" + "B" * 40 + "nope"


class FakeAnthropic:
    def __init__(self):
        self.calls: list[tuple[str, dict]] = []
        self.answer = {"stop_reason": "end_turn", "text": "a Claude answer"}

    def __call__(self, req: httpx2.Request) -> httpx2.Response:
        body = json.loads(req.content or b"{}")
        self.calls.append((req.url.path, {"headers": dict(req.headers), "body": body}))
        if req.headers.get("authorization", "").endswith(BAD):
            return httpx2.Response(401, json={"type": "error", "error": {"type": "authentication_error", "message": BAD}})
        if req.url.path == "/v1/models":
            return httpx2.Response(200, json={"data": [], "has_more": False, "first_id": None, "last_id": None})
        return httpx2.Response(200, json={
            "id": "msg_1", "type": "message", "role": "assistant", "model": body["model"],
            "content": [{"type": "thinking", "thinking": "", "signature": "s"},
                        {"type": "text", "text": self.answer["text"]}],
            "stop_reason": self.answer["stop_reason"], "stop_sequence": None,
            "usage": {"input_tokens": 1, "output_tokens": 1}})

    def messages(self) -> list[dict]:
        return [c["body"] for path, c in self.calls if path == "/v1/messages"]


@pytest.fixture
def claude(monkeypatch, fake):  # noqa: F811  (fake: the OpenAI side, encryption key, audit hook)
    from services import anthropic_client

    f = FakeAnthropic()
    monkeypatch.setattr(anthropic_client, "_client", lambda key, timeout: anthropic.AsyncAnthropic(
        api_key=key, timeout=timeout, max_retries=0,
        http_client=anthropic.DefaultAsyncHttpxClient(transport=httpx2.MockTransport(f))))
    monkeypatch.delenv("ANTHROPIC_API_KEY", raising=False)
    return f


def test_key_is_admin_only_checked_encrypted_and_never_returned(monkeypatch, claude):
    async def scenario(api, tokens, db):
        await setup_audit(monkeypatch, db)
        await make_operator(db)
        admin, dealer = auth(tokens["admin"]), auth(tokens["a"])
        refused = [await api.put("/api/admin/ai/anthropic/key", json={"key": GOOD}, headers=dealer),
                   await api.post("/api/admin/ai/anthropic/remove", headers=dealer)]
        malformed = await api.put("/api/admin/ai/anthropic/key", json={"key": "not-a-key"}, headers=admin)
        asked = len(claude.calls)  # by now: the refusals and the malformed key
        rejected = await api.put("/api/admin/ai/anthropic/key", json={"key": BAD}, headers=admin)
        before = (await api.get("/api/admin/ai", headers=admin)).json()
        loaded = await api.put("/api/admin/ai/anthropic/key", json={"key": f"  {GOOD}\n"}, headers=admin)
        stored = await raw_rows(db, "ai_settings")
        return refused, malformed, asked, rejected, before, loaded, stored, await audited(db)

    refused, malformed, asked, rejected, before, loaded, stored, trail = run(monkeypatch, scenario)
    assert [r.status_code for r in refused] == [403, 403]
    assert malformed.status_code == 422 and asked == 0  # refused, and malformed, before Anthropic is asked
    assert rejected.status_code == 400 and BAD not in rejected.text and "did not accept" in rejected.text
    assert before["anthropic_api"] == {"configured": False, "source": None, "unreadable": False}
    assert loaded.status_code == 200, loaded.text
    status = loaded.json()["anthropic_api"]
    assert status["configured"] and status["source"] == "cockpit" and status["last4"] == "wxyz"
    assert GOOD not in loaded.text and GOOD not in stored  # encrypted at rest, never returned
    assert GOOD not in json.dumps(trail, default=str)  # nor in the audit trail, even encrypted
    assert [e for e in trail if e.get("event") == "ai.anthropic_key_set"]


def test_claude_needs_a_key_then_runs_the_chosen_model(monkeypatch, claude):
    async def scenario(api, tokens, db):
        await make_operator(db)
        admin = auth(tokens["admin"])
        early = await choose(api, tokens, db, provider="anthropic_api")
        await api.put("/api/admin/ai/anthropic/key", json={"key": GOOD}, headers=admin)
        models = (await api.get("/api/admin/ai/models?provider=anthropic_api", headers=admin)).json()
        unknown = await choose(api, tokens, db, provider="anthropic_api", model="gpt-5.2")
        chosen = await choose(api, tokens, db, provider="anthropic_api", model="claude-sonnet-5-5")
        c = chat("system text, write to seller@example.com")
        reply = await c.send_message(__import__("llm_compat").UserMessage(text="VIN WDB1234561A123456 for 0821234567"))
        return early, models, unknown, chosen, reply, c

    early, models, unknown, chosen, reply, c = run(monkeypatch, scenario)
    assert early.status_code == 409 and "Anthropic API key" in early.text
    assert [m["id"] for m in models["models"]] == ["claude-opus-5-5", "claude-sonnet-5-5", "claude-haiku-5-5"]
    assert models["current"] == "claude-opus-5-5"  # the default
    assert unknown.status_code == 400
    assert chosen.status_code == 200 and chosen.json()["model"] == "claude-sonnet-5-5"
    assert reply == "a Claude answer" and (c.provider_used, c.model_used) == ("anthropic_api", "claude-sonnet-5-5")
    sent = claude.messages()[-1]
    assert sent["model"] == "claude-sonnet-5-5" and sent["fallbacks"] == "default"
    text = json.dumps(sent)
    assert "seller@example.com" not in text and "0821234567" not in text and "123456\"" not in text  # masked


def test_refusal_and_cut_off_are_reported_in_our_words(monkeypatch, claude):
    from llm_compat import UserMessage

    async def scenario(api, tokens, db):
        await make_operator(db)
        await api.put("/api/admin/ai/anthropic/key", json={"key": GOOD}, headers=auth(tokens["admin"]))
        await choose(api, tokens, db, provider="anthropic_api", model="claude-haiku-5-5")
        out = []
        for stop in ("refusal", "max_tokens"):
            claude.answer = {"stop_reason": stop, "text": "provider text"}
            try:
                await chat().send_message(UserMessage(text="hello"))
            except Exception as e:
                out.append(str(e))
        return out

    refused, cut = run(monkeypatch, scenario)
    assert refused == "AI unavailable: the AI declined to answer this request."
    assert cut == "AI unavailable: the AI's answer was cut off before it finished."
    assert "fallbacks" not in claude.messages()[-1]  # Haiku has no server-side fallback


def test_removing_the_key_falls_back_to_openai(monkeypatch, claude):
    async def scenario(api, tokens, db):
        await setup_audit(monkeypatch, db)
        await make_operator(db)
        admin = auth(tokens["admin"])
        await api.put("/api/admin/ai/anthropic/key", json={"key": GOOD}, headers=admin)
        await choose(api, tokens, db, provider="anthropic_api")
        removed = await api.post("/api/admin/ai/anthropic/remove", headers=admin)
        return removed, await audited(db)

    removed, trail = run(monkeypatch, scenario)
    body = removed.json()
    assert removed.status_code == 200 and body["provider"] == "openai_api"
    assert body["anthropic_api"]["configured"] is False
    assert [e for e in trail if e.get("event") == "ai.anthropic_key_removed"]
