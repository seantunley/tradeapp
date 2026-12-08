"""SEC-11 (#71): the web app's session in a cookie scripts can't read, instead of a token in browser storage.

Off unless WEB_SESSION_COOKIE is on. It needs the web app and the API on the same site (app.tradeapp.co.za and
api.tradeapp.co.za): browsers drop cookies between unrelated sites. Phones keep bearer tokens; nothing changes for them.

For a request that says `X-Session-Transport: cookie` (the web app in cookie mode):
- **Issuing.** A session token in an /api/auth/* JSON answer moves into `__Host-tradeapp_session` (Secure, HttpOnly,
  SameSite=Strict, Path=/, host-only, lasting as long as the token) and the body says `"token": null,
  "session": "cookie"`. The download grant (a short, path-bound link token) is left in the body.
- **Using.** With no Authorization header, the cookie becomes one, so every existing check (sessions, step-up,
  operators, audit attribution) works unchanged. A header always wins over the cookie.
- **CSRF.** A change (POST, PUT, PATCH, DELETE) authenticated by the cookie needs the custom header (which forces a
  CORS preflight) and an Origin on the CORS allowlist. SameSite=Strict already keeps the cookie off other sites.
- **Signing out** (POST /api/auth/logout) expires the cookie."""
from __future__ import annotations

import json
import os
import time
from http.cookies import SimpleCookie

import jwt

COOKIE = "__Host-tradeapp_session"
TRANSPORT = b"x-session-transport"
ISSUING = "/api/auth/"
NOT_A_SESSION = {"/api/auth/download-grant"}
SAFE = {"GET", "HEAD", "OPTIONS"}


def enabled() -> bool:
    return os.environ.get("WEB_SESSION_COOKIE", "").strip().lower() in ("1", "true", "yes", "on")


def set_cookie(token: str) -> bytes:
    try:
        exp = int(jwt.decode(token, options={"verify_signature": False}).get("exp", 0))
    except jwt.PyJWTError:
        exp = 0
    age = max(0, exp - int(time.time()))
    return f"{COOKIE}={token}; Max-Age={age}; Path=/; Secure; HttpOnly; SameSite=Strict".encode()


def clear_cookie() -> bytes:
    return f"{COOKIE}=; Max-Age=0; Path=/; Secure; HttpOnly; SameSite=Strict".encode()


async def _refuse(send, detail: str):
    from core import edge_refusals
    edge_refusals.note("session_cookie", 403)  # outside the audit layer: counted, so it isn't silent (#280)
    body = json.dumps({"detail": detail}).encode()
    await send({"type": "http.response.start", "status": 403,
                "headers": [(b"content-type", b"application/json"), (b"content-length", str(len(body)).encode())]})
    await send({"type": "http.response.body", "body": body})


class SessionCookieMiddleware:
    def __init__(self, app, origins: list[str]):
        self.app, self.origins = app, set(origins)  # the same allowlist CORS uses

    async def __call__(self, scope, receive, send):
        if scope["type"] != "http" or not enabled() or not scope["path"].startswith("/api/"):
            return await self.app(scope, receive, send)
        headers = dict(scope["headers"])
        cookie_mode = headers.get(TRANSPORT, b"").decode().lower() == "cookie"
        jar = SimpleCookie(headers.get(b"cookie", b"").decode("latin-1"))
        token = jar[COOKIE].value if COOKIE in jar else ""

        if token and b"authorization" not in headers:
            if scope["method"] not in SAFE:
                origin = headers.get(b"origin", b"").decode()
                if not cookie_mode or origin not in self.origins:
                    return await _refuse(send, "This request didn't come from the TradeAPP web app. Reload and try again.")
            scope = {**scope, "headers": [*scope["headers"], (b"authorization", f"Bearer {token}".encode())]}

        path = scope["path"]
        if path == "/api/auth/logout":
            return await self.app(scope, receive, _with_cookie(send, clear_cookie()))
        if cookie_mode and path.startswith(ISSUING) and path not in NOT_A_SESSION:
            return await self.app(scope, receive, _moving_token(send))
        return await self.app(scope, receive, send)


def _with_cookie(send, cookie: bytes):
    async def wrapped(message):
        if message["type"] == "http.response.start":
            message = {**message, "headers": [*message["headers"], (b"set-cookie", cookie)]}
        await send(message)
    return wrapped


def _moving_token(send):
    """Buffers one /api/auth/* answer; a 2xx JSON body with a session token gives the token to the cookie instead."""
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
            except ValueError:
                data = None
            if isinstance(data, dict) and isinstance(data.get("token"), str) and data["token"]:
                headers.append((b"set-cookie", set_cookie(data["token"])))
                data = {**data, "token": None, "session": "cookie"}
                body = json.dumps(data).encode()
                headers = [(k, v) for k, v in headers if k != b"content-length"]
                headers.append((b"content-length", str(len(body)).encode()))
        await send({**start, "headers": headers})
        await send({"type": "http.response.body", "body": body})

    return wrapped
