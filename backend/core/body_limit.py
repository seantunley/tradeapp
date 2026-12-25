"""How large a request may be, decided from its headers before any of it is read (#162, #1508).

FastAPI reads and parses a whole body before it asks who sent it, and the API runs one worker: while a large body is
parsed, everyone waits. So the size allowed depends on what the endpoint is for and on whether the caller holds a
session. Only its signature, expiry and purpose are checked here, which costs no database read. The endpoint still
makes every real check.
"""
from __future__ import annotations

import json
import re

from core import jwt_keys

SIGNED_OUT = 64 * 1024  # a sign-in, a request for access or an error report: a few KB
SIGNED_IN = 1024 * 1024  # a form without pictures

# Photos and files, sent by someone signed in. These get the overall limit (MAX_REQUEST_BYTES in server.py).
UPLOADS = (
    "POST /api/submissions",
    "POST /api/submissions/{sub_id}/resubmit",
    "PATCH /api/submissions/{sub_id}/condition",
    "POST /api/submissions/{sub_id}/condition",
    "PATCH /api/submissions/{sub_id}/license-disk",
    "POST /api/drafts",
    "POST /api/drafts/checkpoint",
    "POST /api/photo-uploads",
    "POST /api/vehicles/license-disk/decode",
    "POST /api/inspection/photo/{slot}",
    "POST /api/inspection/recordings",
    "POST /api/recon/photo",
    "POST /api/helpdesk/tickets",
    "POST /api/helpdesk/tickets/{tid}",
    "PUT /api/admin/ads/{slot_number}",
    "POST /api/admin/dealers/{dealer_id}/photos",
    "POST /api/admin/vehicle-specs/upload-flatfile",
)
# Opened by a secret in the request, not a session. Each reads the body itself and stops at its own limit, except the
# public valuation, which is off unless PUBLIC_VALUATION_ENABLED is set.
OPEN = (
    "POST /api/access-requests/draft/documents",
    "POST /api/access-requests/reply/documents",
    "POST /api/kredo/cartrust/callback",
    "POST /api/billing/lago/webhook",
)
PUBLIC_VALUATION = ("POST /api/public/valuation", "POST /api/public/license-disk/decode")


def _pattern(routes) -> re.Pattern:
    return re.compile("|".join(re.sub(r"\{\w+\}", "[^/]+", route) for route in routes))


_UPLOADS, _OPEN, _PUBLIC = _pattern(UPLOADS), _pattern(OPEN), _pattern(PUBLIC_VALUATION)


def _signed_in(headers: dict) -> bool:
    from core.auth import is_session
    scheme, _, token = headers.get(b"authorization", b"").decode("latin-1").partition(" ")
    try:
        return scheme == "Bearer" and is_session(jwt_keys.decode(token))
    except Exception:  # silent-ok: any fault in the token means no session, so the smaller limit applies
        return False


async def refuse(send, status: int, detail: str) -> None:
    from core import edge_refusals
    edge_refusals.note("size_limit", status)  # outside the audit layer: counted, so it isn't silent (#280)
    body = json.dumps({"detail": detail}).encode()
    await send({"type": "http.response.start", "status": status,
                "headers": [(b"content-type", b"application/json"), (b"content-length", str(len(body)).encode()),
                            (b"connection", b"close")]})
    await send({"type": "http.response.body", "body": body})


class SessionBodyLimit:
    """Inside the session cookie layer, so a cookie session has become its Authorization header, and outside
    everything that reads a body. server.py's outer limit has already refused a body without a declared length."""

    def __init__(self, app):
        self.app = app

    async def __call__(self, scope, receive, send):
        if scope["type"] != "http":
            return await self.app(scope, receive, send)
        headers = dict(scope.get("headers") or [])
        declared = headers.get(b"content-length", b"")
        size = int(declared) if declared.isdigit() else 0
        if size <= SIGNED_OUT:
            return await self.app(scope, receive, send)
        route = f"{scope['method']} {scope['path'].rstrip('/')}"
        if _OPEN.fullmatch(route) or (_PUBLIC.fullmatch(route) and _public_valuation()):
            return await self.app(scope, receive, send)
        upload = _UPLOADS.fullmatch(route)
        if not _signed_in(headers):
            from core.auth import SESSION_ENDED
            # What the endpoint would say, so an app whose session has just ended signs in again and keeps its work.
            return await (refuse(send, 401, SESSION_ENDED) if upload else refuse(send, 413, "That request is too large."))
        if not upload and size > SIGNED_IN:
            return await refuse(send, 413, "That request is too large.")
        await self.app(scope, receive, send)


def _public_valuation() -> bool:
    from core.config import public_valuation_enabled
    return public_valuation_enabled()
