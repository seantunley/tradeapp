"""Errors the phone and web app report (#290): nothing fails silently on the client either.

    POST /api/client-errors     one report: a crash, an unhandled rejection or a request that failed

A report becomes one WARNING in the system log (scope `client.<platform>`), so it gets the system log's masking
of e-mail addresses, phone numbers and long tokens, its 90-day retention, the admin screen's filters and the log
scans. Nothing else is stored.

Anyone can call it, signed in or not: the sign-in screen can fail too. So every field is short and typed, unknown
fields are refused, and reports are limited per address and for the whole server (in memory, per process). A report
over a limit is refused with 429 and counted; one line a minute says how many were dropped."""
from __future__ import annotations

import logging
import time
from collections import OrderedDict
from typing import Literal, Optional

from fastapi import APIRouter, Header, HTTPException, Request
from pydantic import BaseModel, ConfigDict, Field

import governance

router = APIRouter()
PER_ADDRESS_A_MINUTE = 10
PER_SERVER_A_MINUTE = 200
MAX_ADDRESSES = 5000
_by_address: OrderedDict = OrderedDict()  # address -> [minute, count]
_server = [0, 0]  # [minute, count]
_dropped = {"count": 0, "said_at": 0.0}
logger = logging.getLogger("client")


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


def _admit(address: str) -> bool:
    minute = int(time.time() // 60)
    if _server[0] != minute:
        _server[0], _server[1] = minute, 0
    row = _by_address.get(address)
    if row is None or row[0] != minute:
        row = _by_address[address] = [minute, 0]
        while len(_by_address) > MAX_ADDRESSES:
            _by_address.popitem(last=False)
    _by_address.move_to_end(address)
    if row[1] >= PER_ADDRESS_A_MINUTE or _server[1] >= PER_SERVER_A_MINUTE:
        return False
    row[1] += 1
    _server[1] += 1
    return True


def _note_dropped() -> None:
    _dropped["count"] += 1
    now = time.monotonic()
    if now - _dropped["said_at"] >= 60:
        logger.warning("Client error reports over the limit were refused (%d since start)", _dropped["count"])
        _dropped["said_at"] = now


@router.post("/client-errors", status_code=202)
async def report_client_error(body: ClientError, request: Request, authorization: Optional[str] = Header(None)):
    if not _admit(governance.request_ip(request) or "unknown"):
        _note_dropped()
        raise HTTPException(429, "Too many error reports. Try again in a minute.")
    if authorization and authorization.startswith("Bearer "):
        try:  # names the signed-in user on the log line; a report is accepted without one
            from core.auth import _user_from_token
            await _user_from_token(authorization[7:])
        except Exception:  # silent-ok: an expired or invalid session is often why the app is reporting an error
            pass
    line = (f"App {body.kind} on {body.platform} {body.app_version or '?'}"
            f"{' at ' + body.screen if body.screen else ''}"
            f"{' during ' + body.action if body.action else ''}"
            f"{' (HTTP ' + str(body.status) + ')' if body.status is not None else ''}"
            f"{' [request ' + body.request_id + ']' if body.request_id else ''}: {body.message}")
    logging.getLogger(f"client.{body.platform}").warning("%s%s", line, ("\n" + body.stack) if body.stack else "")
    return {"ok": True}
