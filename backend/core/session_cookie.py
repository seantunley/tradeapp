"""Web sessions (#71). A browser applies Set-Cookie before JavaScript can reject a late response.
Each credential therefore has a separate HttpOnly cookie. Only a reference accepted by the app can
select one. No reference, no cookie authentication, even on same-origin requests. Native and legacy
clients continue to use their explicit bearer header.
"""
from __future__ import annotations

import hashlib
import json
import os
import re
import time
from urllib.parse import parse_qs

from core import jwt_keys

COOKIE = "__Host-tradeapp_session_"
ACCESS = "__Host-tradeapp_access_"
REFRESH = "__Host-tradeapp_refresh_"
TRANSPORT = b"x-session-transport"
REFERENCE = b"x-session-reference"
REF_PATTERN = re.compile(r"web:([0-9a-f]{32}):([0-9a-f]{32})")
ATTRIBUTES = "Path=/; Secure; HttpOnly; SameSite=Strict"
SAFE = {"GET", "HEAD", "OPTIONS"}


def enabled() -> bool:
    return os.environ.get("WEB_SESSION_COOKIE", "").strip().lower() in ("1", "true", "yes", "on")


def _digest(value: str) -> str:
    return hashlib.sha256(value.encode()).hexdigest()[:32]


def _issue(token: str, previous: str, *, prefix: str = COOKIE) -> tuple[str, bytes]:
    """Only called on successful session responses. The reference has no authority without the matching cookie."""
    claims = jwt_keys.decode(token)
    family, key = _digest(claims["fid"]), _digest(claims["sid"])
    age = max(0, int(claims["exp"]) - int(time.time()))
    # Keep the predecessor while this answer is unconfirmed. When the app next rotates *this* credential it is
    # safe to retire that predecessor. A lost response can still retry within the family's normal grace period.
    cookie = f"{prefix}{family}{key}={previous}:{token}; Max-Age={age}; {ATTRIBUTES}"
    scheme = "web" if prefix == COOKIE else "web2"
    return f"{scheme}:{family}:{key}", cookie.encode()


def _clear(key: str, prefix: str = COOKIE) -> tuple[bytes, bytes]:
    return b"set-cookie", f"{prefix}{key}=; Max-Age=0; {ATTRIBUTES}".encode()


def _select(headers: list, key: str, prefix: str = COOKIE) -> tuple[str, str]:
    """Only parse the exact selected credential. Unrelated cookies can contain non-standard values."""
    if not key:
        return "", ""
    name = (prefix + key).encode("ascii")
    found = None
    for field, raw in headers:  # HTTP/2 permits more than one Cookie field
        if field != b"cookie":
            continue
        for pair in raw.split(b";"):
            candidate, _, value = pair.strip().partition(b"=")
            if candidate == name:
                if found is not None:
                    return "", ""  # Never guess between two copies of the selected credential.
                found = value
    if found is not None:
        previous, _, token = found.decode("latin-1").partition(":")
        if re.fullmatch(r"(?:[0-9a-f]{64})?", previous) and re.fullmatch(r"[A-Za-z0-9_.-]+", token):
            return previous, token
    return "", ""


async def _refuse(send, detail: str, status: int = 403):
    from core import edge_refusals
    edge_refusals.note("session_cookie", status)
    body = json.dumps({"detail": detail}).encode()
    await send({"type": "http.response.start", "status": status,
                "headers": [(b"content-type", b"application/json"), (b"content-length", str(len(body)).encode())]})
    await send({"type": "http.response.body", "body": body})


class SessionCookieMiddleware:
    def __init__(self, app, origins: list[str]):
        self.app, self.origins = app, set(origins) - {"*", "null"}

    async def __call__(self, scope, receive, send):
        if scope["type"] != "http" or not scope["path"].startswith("/api/"):
            return await self.app(scope, receive, send)
        path = scope["path"]
        auth_reply = path.startswith("/api/auth/") and path != "/api/auth/download-grant"
        split = auth_reply and parse_qs(scope.get("query_string", b"")).get(b"split") == [b"1"]
        headers = dict(scope["headers"])
        if headers.get(TRANSPORT, b"").lower() != b"cookie":
            if split:
                send = _moving_token(send, "", "", cookie_mode=False, split=True)
            return await self.app(scope, receive, send)
        if not enabled() or b"authorization" in headers:
            # A mismatched build must never fall back to a script-readable token.
            return await _refuse(send, "Web sign-in is unavailable. Reload and try again.", 409)
        origin = headers.get(b"origin", b"").decode("latin-1")
        if (scope["method"] not in SAFE or origin) and origin not in self.origins:
            # Includes initial sign-in and logout, even when the cookie jar is empty.
            return await _refuse(send, "This request didn't come from the TradeApp web app. Reload and try again.")
        reference = headers.get(REFERENCE, b"").decode("latin-1")
        paired = reference.startswith("web2:")
        selected = REF_PATTERN.fullmatch("web:" + reference[5:] if paired else reference)
        if reference and not selected:
            return await _refuse(send, "Invalid session reference.")
        key = "".join(selected.groups()) if selected else ""
        use_refresh = path in ("/api/auth/logout", "/api/auth/access", "/api/auth/renew")
        prefix = (REFRESH if use_refresh else ACCESS) if paired else COOKIE
        previous, token = _select(scope["headers"], key, prefix)
        if token:
            # All normal signature, expiry, family, generation and step-up checks still run in the application.
            scope = {**scope, "headers": [*scope["headers"], (b"authorization", f"Bearer {token}".encode())]}
        if path == "/api/auth/logout":
            return await self.app(scope, receive, _after_logout(send, key, previous, paired=paired))
        if auth_reply:
            return await self.app(scope, receive, _moving_token(send, key if token else "", previous,
                                                               split=paired or split, paired=paired))
        return await self.app(scope, receive, send)


def _after_logout(send, key: str, previous: str, *, paired: bool = False):
    async def wrapped(message):
        if message["type"] == "http.response.start" and 200 <= message["status"] < 300:
            # A failed revocation needs the original cookie for retry. A late success can clear only this sign-in.
            cookies = [_clear(k, prefix) for k in (key, previous) if k
                       for prefix in ((REFRESH, ACCESS) if paired else (COOKIE,))]
            message = {**message, "headers": [*message["headers"], *cookies]}
        await send(message)
    return wrapped


def _moving_token(send, key: str, previous: str, *, cookie_mode: bool = True,
                  split: bool = False, paired: bool = False):
    """Buffer a single auth response, excluding download grants. Replace the JWT before sending any bytes."""
    start: dict = {}
    chunks: list[bytes] = []

    async def wrapped(message):
        if message["type"] == "http.response.start":
            start.update(message)
            return
        if message["type"] != "http.response.body":
            return await send(message)
        chunks.append(message.get("body", b""))
        if message.get("more_body"):
            return
        body, headers = b"".join(chunks), list(start.get("headers", []))
        ctype = dict(headers).get(b"content-type", b"")
        if 200 <= start.get("status", 500) < 300 and ctype.startswith(b"application/json"):
            try:
                data = json.loads(body or b"null")
            except (ValueError, RecursionError):
                # A broken successful response could contain part of a credential. Never expose it to JS.
                return await _refuse(send, "The sign-in response was incomplete. Please try again.", 502)
            if isinstance(data, dict) and (data.get("token") or data.get("access_token")):
                from core.session_access import split_session
                if split and data.get("token") and not data.get("access_token"):
                    data.update(split_session(data["token"]))
                if cookie_mode:
                    access = data.pop("access_token", None)
                    if access:
                        # Access exchange never replaces the selected refresh cookie or advances its chain.
                        _, access_cookie = _issue(access, key if data.get("token") else previous, prefix=ACCESS)
                        headers.append((b"set-cookie", access_cookie))
                    if data.get("token"):
                        reference, cookie = _issue(data["token"], key, prefix=REFRESH if access else COOKIE)
                        headers.append((b"set-cookie", cookie))
                        if previous:
                            for prefix in ((REFRESH, ACCESS) if paired else (COOKIE,)):
                                headers.append(_clear(previous, prefix))
                        data.update(token=None, session="cookie", session_ref=reference)
                body = json.dumps(data).encode()
                headers = [(k, v) for k, v in headers if k != b"content-length"]
                headers.append((b"content-length", str(len(body)).encode()))
        await send({**start, "headers": headers})
        await send({"type": "http.response.body", "body": body})

    return wrapped
