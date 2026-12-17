"""Email sent outside the queue (#1297: Resend removed) goes through the provider chosen in the cockpit, and only while
the layer is on, sending isn't paused and the email channel is switched on. No database needed."""
import asyncio
from types import SimpleNamespace

from notifications import dispatch, settings


def test_a_direct_email_uses_the_chosen_provider_and_obeys_the_switches(monkeypatch):
    doc = {"dispatch_paused": False, "channels": {"email": {"enabled": True, "provider": "postmark"}}}
    sent = []

    async def load():
        return doc

    async def send(cfg, msg):
        sent.append((cfg, msg))

    monkeypatch.setattr(settings, "load", load)
    monkeypatch.setattr(settings, "active", lambda provider, d: (f"{provider}-settings", "ok"))
    monkeypatch.setitem(dispatch.ADAPTERS, "postmark", SimpleNamespace(send=send))
    monkeypatch.setenv("NOTIFICATIONS_ENABLED", "true")

    def go():
        return asyncio.run(dispatch.send_email_now(to="a@example.com", subject="Hi", html="<p>Hello <b>you</b></p>"))

    assert go() is True and asyncio.run(dispatch.email_ready()) is True
    cfg, msg = sent[0]
    assert cfg == "postmark-settings" and msg.to == "a@example.com" and msg.subject == "Hi"
    assert msg.text == "Hello you\n\nKind regards,\nThe TradeApp Team"
    assert "Hello <b>you</b>" in msg.html and 'alt="TradeApp"' in msg.html and "The TradeApp Team" in msg.html

    for off in ({"dispatch_paused": True}, {"channels": {"email": {"enabled": False, "provider": "postmark"}}}):
        doc.update(off)
        assert go() is False and asyncio.run(dispatch.email_ready()) is False
        doc.update({"dispatch_paused": False, "channels": {"email": {"enabled": True, "provider": "postmark"}}})
    monkeypatch.setenv("NOTIFICATIONS_ENABLED", "false")
    assert go() is False
    monkeypatch.setenv("NOTIFICATIONS_ENABLED", "true")
    monkeypatch.setattr(settings, "active", lambda provider, d: (None, "not_configured"))
    assert go() is False
    assert len(sent) == 1


def test_direct_links_survive_plain_text_and_billing_gets_one_signature():
    from notifications import layout

    text, page = layout.direct("A & B <demo>", '<p><a href="https://app.example/?a=1&amp;b=2">Review</a></p>'
                              '<table><tr><td>A</td><td>B</td></tr></table><p>TradeAPP</p>')
    assert "A &amp; B &lt;demo&gt;" in page and "A  B" in text
    assert "Review (https://app.example/?a=1&b=2)" in text and "TradeAPP" not in text
    assert text.count("The TradeApp Team") == page.count("The TradeApp Team") == 1
