"""SMS through BulkSMS (JSON API v1). Stage 1 of #866; design in docs/architecture/notifications-architecture.md.

One message per request, no `deduplication-id` yet (the design needs an account-level contract test first), so a
request that may have reached BulkSMS is Uncertain and never repeated automatically. The scan-link SMS
(routes/scan_links.py) is sent at once through this adapter too, outside the queue (#1610).
"""
from __future__ import annotations

import re
from dataclasses import dataclass
from typing import Optional

import httpx

from notifications.channels.base import ConfigError, Message, NotSubmitted, Outcome, Refused, Uncertain

API = "https://api.bulksms.com/v1"
TIMEOUT_S = 10


@dataclass(frozen=True)
class BulkSmsSettings:
    token_id: str
    token_secret: str


def problems(s: BulkSmsSettings) -> list[str]:
    out = []
    if not re.fullmatch(r"[A-Za-z0-9_-]{4,128}", s.token_id or ""):
        out.append("token_id_invalid")
    if not s.token_secret or len(s.token_secret) > 256 or any(c in s.token_secret for c in "\r\n"):
        out.append("token_secret_invalid")
    return out


def e164(phone: str) -> Optional[str]:
    """South African numbers in any common form ("082 555 0142", "+27 82 555 0142"); other countries need +."""
    raw = (phone or "").strip()
    digits = re.sub(r"\D", "", raw)
    if digits.startswith("0") and len(digits) == 10:
        digits = "27" + digits[1:]
    elif not (raw.startswith("+") or digits.startswith("27")):
        return None
    return "+" + digits if 8 <= len(digits) <= 15 else None


def _http() -> httpx.AsyncClient:
    """Replaced in tests."""
    return httpx.AsyncClient(timeout=httpx.Timeout(TIMEOUT_S, connect=5))


def _status(code: int, *, sending: bool) -> None:
    if code == 401:
        raise ConfigError("auth_failed")
    if code in (402, 403):
        raise ConfigError("account_refused")  # no credit, blocked or not allowed: an admin has to act
    if code == 429:
        raise NotSubmitted("rate_limited")
    if 400 <= code < 500:
        raise Refused("message_refused") if sending else ConfigError("account_refused")
    if code >= 500:
        raise (Uncertain("provider_error") if sending else NotSubmitted("provider_error"))
    raise Uncertain("unexpected_reply") if sending else NotSubmitted("unexpected_reply")


async def check(s: BulkSmsSettings) -> None:
    """Reads the account profile: proves the token works without sending (or paying for) a message."""
    try:
        async with _http() as client:
            r = await client.get(f"{API}/profile", auth=(s.token_id, s.token_secret))
    except httpx.HTTPError:
        raise NotSubmitted("server_unreachable") from None
    if r.status_code != 200:
        _status(r.status_code, sending=False)


async def send(s: BulkSmsSettings, msg: Message) -> Outcome:
    to = e164(msg.to)
    from core import aws_development
    if not aws_development.allowed("sms", to):
        raise Refused("recipient_invalid")
    if not to:
        raise Refused("recipient_invalid")
    try:
        async with _http() as client:
            r = await client.post(f"{API}/messages", auth=(s.token_id, s.token_secret), json={"to": to, "body": msg.text})
    except (httpx.ConnectError, httpx.ConnectTimeout, httpx.PoolTimeout):
        raise NotSubmitted("server_unreachable") from None  # the request never left
    except httpx.HTTPError:
        raise Uncertain("no_final_reply") from None  # it may have reached BulkSMS
    if r.status_code not in (200, 201):
        _status(r.status_code, sending=True)
    try:
        items = r.json()
        first = items[0] if isinstance(items, list) and items else {}
        mid = str(first.get("id"))[:64] if first.get("id") is not None else None
        parts = first.get("creditCost")
    except (ValueError, AttributeError, TypeError):
        mid, parts = None, None
    return Outcome(provider_message_id=mid, units=parts if isinstance(parts, int) else None)
