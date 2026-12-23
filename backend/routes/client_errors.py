"""Errors the phone and web app report (#290): nothing fails silently on the client either.

    POST /api/client-errors     a crash, unhandled rejection, failed request or verification event

Anonymous verification signals go to the live security counters only. An error report becomes one WARNING in the system log (scope `client.<platform>`), so it gets the system log's masking
of e-mail addresses, phone numbers and long tokens, its 90-day retention, the admin screen's filters and the log
scans. Nothing else is stored.

Anyone can call it, signed in or not: the sign-in screen can fail too. So every field is short and typed, unknown
fields are refused, and reports are limited per address and for the whole server (in memory, per process). A report
over a limit is refused with 429 and counted; one line a minute says how many were dropped.

The caller's text is printed on one line and its stack as quoted lines (`    | ...`), so a report can't forge a
server line in the console. Calls here are left out of the audit trail's `api.request` record
(governance.NOT_ON_REQUEST_TRAIL): the trail can't be pruned and this endpoint is open; the system log line, or the
refusal count, is its record."""
from __future__ import annotations

import logging
import re
import time
from collections import OrderedDict
from typing import Literal, Optional

from fastapi import APIRouter, Header, HTTPException, Request
from pydantic import BaseModel, ConfigDict, Field, field_validator

import governance

router = APIRouter()
PER_ADDRESS_A_MINUTE = 10
PER_SERVER_A_MINUTE = 200
MAX_ADDRESSES = 5000
_by_address: OrderedDict = OrderedDict()  # address -> [minute, count]
_server = [0, 0]
# Do not let a widget outage consume the crash-reporting budget.
_verification_addresses: OrderedDict = OrderedDict()
_verification_server = [0, 0]  # [minute, count]
_dropped = {"count": 0, "said_at": float("-inf")}
logger = logging.getLogger("client")


class VerificationEvent(BaseModel):
    model_config = ConfigDict(extra="forbid")
    kind: Literal["verification"]
    surface: Literal["login", "access_request", "onboarding", "forgot_password", "support_request"]
    event: Literal["load", "timeout", "widget", "retry", "manual", "exhausted", "recovered"]


class ClientError(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)
    kind: Literal["crash", "unhandled", "request"]
    message: str = Field(min_length=1, max_length=500)
    platform: Literal["web", "ios", "android"]
    app_version: str = Field(default="", max_length=40)
    screen: str = Field(default="", max_length=120)
    action: str = Field(default="", max_length=120)  # for a request: "GET /api/..." (no query string)
    status: Optional[int] = Field(default=None, ge=0, le=599)  # for a request: the HTTP status, 0 when none came back
    request_id: str = Field(default="", max_length=64)
    stack: str = Field(default="", max_length=4000)

    @field_validator("*", mode="before")
    @classmethod
    def whole_characters(cls, value):
        """The app cuts long text, which can leave half an emoji at the end. That half becomes the replacement mark;
        as it is, the whole report would be refused (#1499)."""
        return governance._whole_text(value) if isinstance(value, str) else value


def _admit(address: str, verification: bool = False) -> bool:
    addresses = _verification_addresses if verification else _by_address
    server = _verification_server if verification else _server
    minute = int(time.time() // 60)
    if server[0] != minute:
        server[0], server[1] = minute, 0
    row = addresses.get(address)
    if row is None or row[0] != minute:
        row = addresses[address] = [minute, 0]
        while len(addresses) > MAX_ADDRESSES:
            addresses.popitem(last=False)
    addresses.move_to_end(address)
    if row[1] >= PER_ADDRESS_A_MINUTE or server[1] >= PER_SERVER_A_MINUTE:
        return False
    row[1] += 1
    server[1] += 1
    return True


def _note_dropped() -> None:
    _dropped["count"] += 1
    now = time.monotonic()
    if now - _dropped["said_at"] >= 60:
        logger.warning("Client error reports over the limit were refused (%d since start)", _dropped["count"])
        _dropped["said_at"] = now


_CONTROL = re.compile(r"[\x00-\x1f\x7f\u2028\u2029]")


def _one_line(text: str) -> str:
    """Caller-supplied text on one line: a line break or control character is shown as its escape, so a report
    can't print lines that look like the server's own in the hosting console."""
    return _CONTROL.sub(lambda m: "\\n" if m.group(0) in "\n\u2028\u2029" else "\\x%02x" % ord(m.group(0)), text)


def _quoted(stack: str) -> str:
    """The caller's stack, every line marked as quoted from the app."""
    if not stack:
        return ""
    return "".join("\n    | " + _one_line(part) for part in stack.splitlines() if part.strip())


@router.post("/client-errors", status_code=202)
async def report_client_error(body: ClientError | VerificationEvent, request: Request, authorization: Optional[str] = Header(None)):
    if not _admit(governance.request_limit_ip(request), isinstance(body, VerificationEvent)):
        _note_dropped()
        raise HTTPException(429, "Too many error reports. Try again in a minute.")
    if isinstance(body, VerificationEvent):
        from core import turnstile
        turnstile.record(body.surface, body.event)
        return {"ok": True}
    if authorization and authorization.startswith("Bearer "):
        try:  # names the signed-in user on the log line; a report is accepted without one
            from core.auth import _user_from_token
            await _user_from_token(authorization[7:])
        except Exception:  # silent-ok: an expired or invalid session is often why the app is reporting an error
            pass
    line = (f"App {body.kind} on {body.platform} {_one_line(body.app_version) or '?'}"
            f"{' at ' + _one_line(body.screen) if body.screen else ''}"
            f"{' during ' + _one_line(body.action) if body.action else ''}"
            f"{' (HTTP ' + str(body.status) + ')' if body.status is not None else ''}"
            f"{' [request ' + _one_line(body.request_id) + ']' if body.request_id else ''}: {_one_line(body.message)}")
    logging.getLogger(f"client.{body.platform}").warning("%s%s", line, _quoted(body.stack))
    return {"ok": True}
