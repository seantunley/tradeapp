"""Email sent outside the notification queue (#1297: Resend removed) goes through the provider chosen in the cockpit,
only while the layer is on, sending isn't paused and email is switched on. Immediate callers get a boolean; the older
outbox gets the provider's outcome in its own terms, so an email that may have gone is never sent twice."""
import asyncio
import os
from datetime import datetime, timezone
from types import SimpleNamespace

import pytest

from core.notify_outbox import Failed, Retry
from notifications import dispatch, settings
from notifications.channels.base import ConfigError, NotSubmitted, Refused, Uncertain

ON = {"dispatch_paused": False, "channels": {"email": {"enabled": True, "provider": "postmark"}},
      "health": {"postmark": {"state": "ok"}}}


@pytest.fixture
def email(monkeypatch):
    """Email on, Postmark chosen; returns (settings row, adapter calls, health writes, alerts)."""
    doc = {k: (dict(v) if isinstance(v, dict) else v) for k, v in ON.items()}
    sent, health, alerts = [], [], []

    async def load():
        return doc

    async def record_health(provider, state, code=None):  # like the real one: True only on entering needs_attention
        moved = state == "needs_attention" and (provider, state, code) not in health
        health.append((provider, state, code))
        return moved

    async def alert(provider, code):
        alerts.append((provider, code))

    async def send(cfg, msg):
        sent.append((cfg, msg))

    monkeypatch.setenv("NOTIFICATIONS_ENABLED", "true")
    monkeypatch.setattr(settings, "load", load)
    monkeypatch.setattr(settings, "active", lambda provider, d: (f"{provider}-settings", "ok"))
    monkeypatch.setattr(settings, "record_health", record_health)
    monkeypatch.setattr(dispatch, "alert", alert)
    monkeypatch.setitem(dispatch.ADAPTERS, "postmark", SimpleNamespace(send=send))
    return doc, sent, health, alerts


def _now(**kw):
    return asyncio.run(dispatch.send_email_now(to="a@example.com", subject="Hi", html="<p>Hello <b>you</b></p>", **kw))


def test_a_direct_email_uses_the_chosen_provider_and_obeys_the_switches(monkeypatch, email):
    doc, sent, _, _ = email
    assert _now() is True and asyncio.run(dispatch.email_ready()) is True
    cfg, msg = sent[0]
    assert cfg == "postmark-settings" and msg.to == "a@example.com" and msg.subject == "Hi"
    assert msg.text == "Hello you\n\nKind regards,\nThe TradeApp Team"
    assert "Hello <b>you</b>" in msg.html and 'alt="TradeApp"' in msg.html and "The TradeApp Team" in msg.html

    for off in ({"dispatch_paused": True}, {"channels": {"email": {"enabled": False, "provider": "postmark"}}}):
        doc.update(off)
        assert _now() is False and asyncio.run(dispatch.email_ready()) is False
        doc.update({"dispatch_paused": False, "channels": {"email": {"enabled": True, "provider": "postmark"}}})
    monkeypatch.setenv("NOTIFICATIONS_ENABLED", "false")
    assert _now() is False
    monkeypatch.setenv("NOTIFICATIONS_ENABLED", "true")
    monkeypatch.setattr(settings, "active", lambda provider, d: (None, "not_configured"))
    assert _now() is False and asyncio.run(dispatch.email_ready()) is False
    assert len(sent) == 1


def test_direct_links_survive_plain_text_and_billing_gets_one_signature():
    from notifications import layout

    text, page = layout.direct("A & B <demo>", '<p><a href="https://app.example/?a=1&amp;b=2">Review</a></p>'
                              '<table><tr><td>A</td><td>B</td></tr></table><p>TradeApp</p>')
    assert "A &amp; B &lt;demo&gt;" in page and "A  B" in text
    assert "Review (https://app.example/?a=1&b=2)" in text and text.count("TradeApp") == 1  # the signature only
    assert text.count("The TradeApp Team") == page.count("The TradeApp Team") == 1


def test_unreadable_settings_never_escape(monkeypatch, email):
    """A settings read that fails gives False to an immediate caller, a plain retry to the outbox, and never raises."""
    async def broken():
        raise RuntimeError("settings store down")

    monkeypatch.setattr(settings, "load", broken)
    assert _now() is False and asyncio.run(dispatch.email_ready()) is False
    with pytest.raises(Retry, match="email_settings_unreadable"):
        asyncio.run(dispatch.send_email_queued(to="a@example.com", subject="s", html="h"))
    assert email[1] == []


@pytest.mark.parametrize("failure, outcome, match", [
    (NotSubmitted("connect_failed"), Retry, "connect_failed"),
    (ConfigError("auth_failed"), Retry, "auth_failed"),
    (Refused("recipient_refused"), Failed, "recipient_refused"),
    (Uncertain("no_reply"), Failed, "held: no_reply"),
])
def test_the_outbox_hears_the_providers_outcome(monkeypatch, email, failure, outcome, match):
    _, _, health, alerts = email

    async def failing(cfg, msg):
        raise failure

    monkeypatch.setitem(dispatch.ADAPTERS, "postmark", SimpleNamespace(send=failing))
    with pytest.raises(outcome, match=match):
        asyncio.run(dispatch.send_email_queued(to="a@example.com", subject="s", html="h"))
    assert _now() is False  # an immediate caller just hears False
    if isinstance(failure, ConfigError):  # suspended and alerted once, as for a queued message
        assert health[0] == ("postmark", "needs_attention", "auth_failed") and alerts == [("postmark", "auth_failed")]
    else:
        assert not alerts


def test_email_off_retries_rather_than_waiting(monkeypatch, email):
    """Off or paused: retried, so the row gives up after its attempts instead of going out days late."""
    email[0]["dispatch_paused"] = True
    with pytest.raises(Retry, match="email_unavailable"):
        asyncio.run(dispatch.send_email_queued(to="a@example.com", subject="s", html="h"))


def test_the_text_part_keeps_links_and_decodes_entities(email):
    from notifications import layout

    body = '<p>Hi &amp; welcome.</p><p><a href="https://x.example/r?token=T1&amp;a=1">Set your password</a></p>'
    text, _ = layout.direct("Hi", body)
    assert "Hi & welcome." in text and "Set your password (https://x.example/r?token=T1&a=1)" in text
    text, _ = layout.direct("Hi", '<p><a href="https://x.example/">https://x.example/</a></p>')
    assert text.startswith("https://x.example/\n") and "(https://x.example/)" not in text
    # A caller's own text part is kept, and signed once like the generated one; the page is still branded.
    assert _now(text="Use this link: https://x.example/") is True
    msg = email[1][-1][1]
    assert msg.text == "Use this link: https://x.example/\n\nKind regards,\nThe TradeApp Team"
    assert 'alt="TradeApp"' in msg.html


@pytest.mark.skipif(not os.environ.get("DATABASE_URL"), reason="DATABASE_URL not set")
def test_an_email_that_may_have_gone_is_never_sent_twice(monkeypatch, email):
    """Through the real outbox: an ambiguous answer and the worker deadline both hold the row; a known non-submission
    is retried."""
    from test_api_core import run
    from core import notify_outbox
    calls = []

    async def ambiguous(cfg, msg):
        calls.append("ambiguous")
        raise Uncertain("no_reply")

    async def slow(cfg, msg):
        calls.append("slow")
        await asyncio.sleep(5)

    async def not_sent(cfg, msg):
        calls.append("not_sent")
        raise NotSubmitted("connect_failed")

    async def scenario(api, tokens, db):
        async def due(key):
            await db.notify_outbox.update_one({"id": key}, {"$set": {"next_at": datetime.now(timezone.utc).isoformat()}})
            await notify_outbox.drain()
            return await db.notify_outbox.find_one({"id": key}, {"_id": 0})

        for key, adapter in (("e1", ambiguous), ("e2", slow), ("e3", not_sent)):
            monkeypatch.setitem(dispatch.ADAPTERS, "postmark", SimpleNamespace(send=adapter))
            await notify_outbox.enqueue(key, "email", "dealer@example.com", {"subject": "S", "html": "<p>H</p>"})
            await notify_outbox.drain()
            first = await db.notify_outbox.find_one({"id": key}, {"_id": 0})
            again = await due(key)  # due again: a held row is never claimed
            yield_ = (first, again)
            results[key] = yield_

    results = {}
    monkeypatch.setattr(notify_outbox, "SEND_TIMEOUT_S", 0.2)
    run(monkeypatch, scenario)
    (held, held_again), (timed, timed_again), (retry, retry_again) = results["e1"], results["e2"], results["e3"]
    assert held["status"] == "failed" and held["last_error"] == "held: no_reply" and held_again["status"] == "failed"
    assert timed["status"] == "failed" and timed["last_error"].startswith("held: ") and timed_again["status"] == "failed"
    assert retry["status"] == "pending" and retry["last_error"] == "connect_failed" and retry_again["attempts"] == 2
    assert calls == ["ambiguous", "slow", "not_sent", "not_sent"]
