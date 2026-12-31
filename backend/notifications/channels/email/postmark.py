"""Email through Postmark's HTTPS API (#1127). Railway blocks outbound SMTP below its Pro plan, so the owner chose
Postmark (15 Dec 2026); the outgoing mail server (smtp.py) stays selectable. Design: docs/architecture/
notifications-architecture.md, sections 6 and 9.

- One `POST https://api.postmarkapp.com/email` per message, authenticated with the server token
  (`X-Postmark-Server-Token`). The host is fixed, so a stored token can only ever go to Postmark.
- The connection check reads the server record (`GET /server`): it proves the token without sending or paying for
  a message. Only the test email proves the from address (its sender signature or verified domain).
- Postmark has no idempotency key, so a request that may have reached Postmark is Uncertain and never repeated.
- Nothing Postmark says is kept: failures carry a fixed reason code only. The token, recipient and body are never
  logged. Postmark's MessageID is kept as the provider message id.
"""
from __future__ import annotations

import re
import time
from dataclasses import dataclass
from email.headerregistry import Address
from typing import Optional

import httpx

from core import ops_telemetry
from notifications import layout
from notifications.channels.base import ConfigError, Message, NotSubmitted, Outcome, Refused, Uncertain

API = "https://api.postmarkapp.com"
TIMEOUT_S = 10
_EMAIL = re.compile(r"^[^@\s<>\"\r\n,]{1,64}@[a-z0-9.-]{1,253}$", re.I)
_STREAM = re.compile(r"^[a-z0-9-]{1,100}$")
_MESSAGE_ID = re.compile(r"[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}")  # Postmark gives a UUID
_TOKEN = re.compile(r"^[A-Za-z0-9_-]{16,100}$")  # a UUID, or POSTMARK_API_TEST


@dataclass(frozen=True)
class PostmarkSettings:
    server_token: str
    from_address: str
    from_name: str = "TradeApp"
    reply_to: Optional[str] = None
    message_stream: str = "outbound"  # Postmark's default transactional stream


def problems(s: PostmarkSettings) -> list[str]:
    """Why these settings can't be used, as fixed codes. Empty when they pass the offline checks."""
    out = []
    if not _TOKEN.match(s.server_token or ""):
        out.append("server_token_invalid")
    if not _EMAIL.match(s.from_address or ""):
        out.append("from_invalid")
    if not s.from_name or len(s.from_name) > 80 or any(c in s.from_name for c in "\r\n<>\",;"):
        out.append("from_name_invalid")
    if s.reply_to and not _EMAIL.match(s.reply_to):
        out.append("reply_to_invalid")
    if not _STREAM.match(s.message_stream or ""):
        out.append("message_stream_invalid")
    return out


def _headers(s: PostmarkSettings) -> dict:
    return {"Accept": "application/json", "Content-Type": "application/json", "X-Postmark-Server-Token": s.server_token}


def _http() -> httpx.AsyncClient:
    """Replaced in tests."""
    return httpx.AsyncClient(timeout=httpx.Timeout(TIMEOUT_S, connect=5))


def _error_code(r: httpx.Response) -> Optional[int]:
    if r.status_code != 422:
        return None
    try:
        code = r.json().get("ErrorCode")
    except (ValueError, AttributeError):
        return None
    return code if isinstance(code, int) else None


# Postmark's ErrorCode on a 422 (https://postmarkapp.com/developer/api/overview#error-codes). Codes that mean the
# account or settings are wrong suspend email; the rest refuse this one message.
_CONFIG = {10: "auth_failed", 400: "sender_refused", 401: "sender_refused", 412: "account_pending",
           413: "account_refused", 422: "account_refused", 1235: "message_stream_invalid",
           1236: "message_stream_invalid", 1480: "account_refused"}
_REFUSED = {406: "recipient_inactive", 300: "message_refused", 402: "message_invalid", 403: "message_invalid"}


def _status(code: int, err: Optional[int], *, sending: bool) -> None:
    if code == 401:
        raise ConfigError("auth_failed")
    if code == 429:
        raise NotSubmitted("rate_limited")  # refused before it was taken
    if code == 503:
        raise NotSubmitted("provider_error")  # offline for maintenance: nothing was taken
    if code == 422:
        if err in _CONFIG:
            raise ConfigError(_CONFIG[err])
        if not sending:
            raise ConfigError("account_refused")
        raise Refused(_REFUSED.get(err, "message_refused"))
    if code in (413, 415) or 400 <= code < 500:
        raise (Refused("message_invalid") if sending else ConfigError("account_refused"))
    if code >= 500:
        raise (Uncertain("provider_error") if sending else NotSubmitted("provider_error"))
    raise Uncertain("unexpected_reply") if sending else NotSubmitted("unexpected_reply")


async def check(s: PostmarkSettings) -> None:
    """Reads the server record: proves the token works without sending (or paying for) a message. The answer, which
    lists the server's tokens, is never kept."""
    try:
        async with _http() as client:
            r = await client.get(f"{API}/server", headers=_headers(s))
    except httpx.HTTPError:
        raise NotSubmitted("server_unreachable") from None
    if r.status_code != 200:
        _status(r.status_code, _error_code(r), sending=False)


def body(s: PostmarkSettings, msg: Message) -> dict:
    out = {"From": str(Address(s.from_name, addr_spec=s.from_address)), "To": msg.to, "Subject": msg.subject,
           "TextBody": msg.text, "MessageStream": s.message_stream,
           "Metadata": {"delivery_id": msg.delivery_id[:80]},  # an operator matches Postmark's activity to the log
           "TrackOpens": False, "TrackLinks": "None"}
    if msg.html:
        out["HtmlBody"] = msg.html
        if layout.LOGO_SRC in msg.html:
            out["Attachments"] = [{"Name": "tradeapp.png", "ContentType": "image/png",
                                   "ContentID": layout.LOGO_SRC, "Content": layout.encoded_logo()}]
    if s.reply_to:
        out["ReplyTo"] = s.reply_to
    return out


async def send(s: PostmarkSettings, msg: Message) -> Outcome:
    from core import aws_development
    if not aws_development.allowed("email", msg.to):
        raise Refused("recipient_invalid")
    if not _EMAIL.match(msg.to or ""):
        raise Refused("recipient_invalid")  # one address only: never a comma-separated list
    try:
        payload = body(s, msg)
    except (ValueError, TypeError):
        raise Refused("message_invalid") from None
    # Count once, after validating the acknowledgement. HTTP 200 alone does not mean accepted.
    start, status, accepted = time.monotonic(), 599, False
    error_code = None
    try:
        async with _http() as client:
            r = await client.post(f"{API}/email", headers=_headers(s), json=payload, extensions={"ops_metered": True})
        status = r.status_code
        error_code = _error_code(r)
        outcome = _outcome(r, error_code)
        accepted = True
        return outcome
    except (httpx.ConnectError, httpx.ConnectTimeout, httpx.PoolTimeout):
        raise NotSubmitted("server_unreachable") from None  # the request never left
    except httpx.HTTPError:
        raise Uncertain("no_final_reply") from None  # it may have reached Postmark
    finally:
        try:
            # Only a known message-level 422 is a definitive answer. Unknown replies and
            # account errors must still reach the provider alarm. Never record the address.
            ops_telemetry.outbound.add(ops_telemetry.POSTMARK, status, (time.monotonic() - start) * 1000,
                                       unconfirmed=status == 200 and not accepted,
                                       message_refused=error_code in _REFUSED)
        except Exception:  # silent-ok: a meter failure must never change the send result or cause a retry
            pass


def _outcome(r: httpx.Response, error_code: Optional[int]) -> Outcome:
    if r.status_code != 200:
        _status(r.status_code, error_code, sending=True)
    # Accepted only on an explicit success: ErrorCode 0 and a well-formed MessageID. Anything else after a 200 may
    # still have been taken, so it is held (Uncertain), never recorded as accepted and never retried (#1128 review).
    try:
        data = r.json()
    except ValueError:
        raise Uncertain("unexpected_reply") from None
    code = data.get("ErrorCode") if isinstance(data, dict) else None
    mid = data.get("MessageID") if isinstance(data, dict) else None
    if type(code) is not int or code != 0 or not isinstance(mid, str) or not _MESSAGE_ID.fullmatch(mid):
        raise Uncertain("unexpected_reply")
    return Outcome(provider_message_id=mid)
