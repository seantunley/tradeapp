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


def test_a_failed_email_logs_neither_the_recipient_nor_the_body(monkeypatch, caplog):
    import email_direct
    real = httpx.AsyncClient

    def refusing(**kwargs):
        body = {"name": "validation_error", "message": "Invalid `to` field: canary.person@example.com"}
        return real(transport=httpx.MockTransport(lambda req: httpx.Response(422, json=body)), **kwargs)

    monkeypatch.setattr(email_direct.httpx, "AsyncClient", refusing)
    monkeypatch.setenv("RESEND_API_KEY", "re_test")
    monkeypatch.setenv("EMAIL_FROM_ADDRESS", "noreply@example.com")
    with caplog.at_level(logging.WARNING):
        sent = asyncio.run(email_direct.send_via_resend(to="canary.person@example.com", subject="s", html="h",
                                                         from_name="TradeAPP"))
    assert sent is False and "422" in caplog.text
    assert "canary" not in caplog.text and "validation_error" not in caplog.text
