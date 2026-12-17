"""DS-03 (5 December 2026 audit): log lines carry ids and status codes, not people's addresses, provider response
bodies or secret URLs. Two of these were seen in the development server's console on 5 December: an admin's e-mail
address on "created dealership", and httpx printing a web-push endpoint (a per-device secret) on every send."""
import asyncio
import logging
import re
from pathlib import Path

import httpx

BACKEND = Path(__file__).resolve().parents[1]
# A logging call whose arguments include a user's e-mail or a provider's response body. `[^)]*` keeps the match
# inside the call's first parenthesis, across lines.
LEAK = re.compile(r"\blog(?:ger)?\.(?:debug|info|warning|error|exception)\([^)]*"
                  r"(?:get\([\"']email[\"']\)|\[[\"']email[\"']\]|\.text\[)")


def test_no_log_call_passes_an_email_or_a_provider_body():
    found = []
    for path in BACKEND.rglob("*.py"):
        if "tests_docstore" in path.parts or ".venv" in path.parts:
            continue
        for m in LEAK.finditer(path.read_text(encoding="utf-8")):
            found.append(f"{path.relative_to(BACKEND)}: {m.group(0)[:80]}")
    assert not found, found


def test_outbound_request_urls_are_not_logged():
    import core.config  # noqa: F401  (sets the levels)
    for name in ("httpx", "httpcore"):
        assert not logging.getLogger(name).isEnabledFor(logging.INFO), name


def test_push_errors_log_only_documented_codes():
    from push_direct import _reason

    def reply(body):
        return httpx.Response(400, json=body) if not isinstance(body, str) else httpx.Response(400, text=body)

    assert _reason(reply({"reason": "BadDeviceToken"})) == "BadDeviceToken"                      # APNs
    assert _reason(reply({"error": {"code": 404, "status": "UNREGISTERED", "message": "x"}})) == "UNREGISTERED"  # FCM
    for hostile in ({"reason": "BadTopic\nINFO forged line"}, {"reason": "canary.person@example.com"},
                    {"reason": {"token": "abc"}}, {"reason": ["BadTopic"]}, {"error": {"status": {"nested": 1}}},
                    {"error": {"status": "x" * 500}}):
        assert _reason(reply(hostile)) == "unknown", hostile
    for no_code in ({}, {"error": "flat string"}, [1, 2], "not json"):
        assert _reason(reply(no_code)) == "", no_code


CANARY = "canary-secret-7f3a"


_REAL_CLIENT = httpx.AsyncClient  # taken once: a second patch must not wrap the first


def _replying(module, monkeypatch, handler):
    import core.config  # noqa: F401  (httpx's own request lines stay off, as on the server)
    monkeypatch.setattr(module.httpx, "AsyncClient",
                        lambda **kw: _REAL_CLIENT(transport=httpx.MockTransport(handler), **kw))


def test_bmw_options_failures_log_no_provider_reply(monkeypatch, caplog):
    """#389 review (DS-03): the BMW options service's auth and order replies never reach the log or the dealer."""
    from services import bimmervin_client as bc
    bad_token = lambda req: httpx.Response(401, text=f"bad client_secret {CANARY}")  # noqa: E731
    no_token = lambda req: httpx.Response(200, json={"detail": CANARY})  # noqa: E731
    not_json = lambda req: httpx.Response(200, text=f"<html>{CANARY}")  # noqa: E731

    def order_fails(req):
        if req.url.path.endswith("/auth/token"):
            return httpx.Response(200, json={"access_token": "t", "expires_in": 3600})
        return httpx.Response(200, text=f"not json {CANARY}")

    for handler, logged in ((bad_token, "auth failed: HTTP 401"), (no_token, "auth reply had no access token"),
                            (not_json, "auth reply was not JSON"), (order_fails, "Bimmervin reply was not JSON")):
        bc._TOKEN_CACHE.update(access_token=None, expires_at=0.0)
        _replying(bc, monkeypatch, handler)
        with caplog.at_level(logging.INFO):
            out = asyncio.run(bc.fetch_bimmer_spec("WBA12345678901234", client_id="id", client_secret="s"))
        assert out == {"status": "error", "error": bc.BMW_DOWN}
        assert logged in caplog.text, caplog.text  # each failure reached the path it tests
    assert CANARY not in caplog.text, caplog.text
    bc._TOKEN_CACHE.update(access_token=None, expires_at=0.0)


def test_mercedes_failures_log_no_provider_reply_or_key(monkeypatch, caplog):
    """#389 review (DS-03): the Mercedes data service's replies and its API key never reach the log or the dealer."""
    from services import mbtools_client as mb
    monkeypatch.setattr(mb, "MBTOOLS_API_KEY", f"key-{CANARY}")
    for status, body in ((403, f"denied {CANARY}"), (500, f"trace {CANARY}"), (418, CANARY), (200, f"<{CANARY}")):
        _replying(mb, monkeypatch, lambda req, s=status, b=body: httpx.Response(s, text=b))
        with caplog.at_level(logging.INFO):
            out = asyncio.run(mb.fetch_mb_datacard("WDD12345678901234"))
        assert out == {"status": "error", "error": mb.MB_DOWN}, out
        assert status == 200 or f" {status}" in caplog.text
    assert CANARY not in caplog.text, caplog.text


def test_a_failed_email_logs_neither_the_recipient_nor_the_body(monkeypatch, caplog):
    from types import SimpleNamespace
    from notifications import dispatch
    from notifications.channels.base import Message, Refused

    async def chosen(to, subject, html, text):
        return "postmark", object(), {"health": {"postmark": {"state": "ok"}}}, Message("d", to, "t", subject, html)

    async def refusing(cfg, msg):
        raise ValueError("validation_error: Invalid `to` field: canary.person@example.com")

    async def refused(cfg, msg):
        raise Refused("recipient_refused")

    monkeypatch.setattr(dispatch, "_prepare", chosen)
    for send, code in ((refusing, "ValueError"), (refused, "recipient_refused")):
        monkeypatch.setitem(dispatch.ADAPTERS, "postmark", SimpleNamespace(send=send))
        caplog.clear()
        with caplog.at_level(logging.WARNING):
            sent = asyncio.run(dispatch.send_email_now(to="canary.person@example.com", subject="s",
                                                       html="<p>canary body</p>"))
        assert sent is False and code in caplog.text
        assert "canary" not in caplog.text and "validation_error" not in caplog.text
