"""Optional server-to-server origin gate; never replaces user authentication.

Off until the Worker and every API consumer have been migrated. In enforce mode
only GET/HEAD to the two exact health paths bypass the gate. No Origin, Referer,
IP address or CORS header is accepted as proof that the request used the Worker.
"""
import hmac
import os
from dataclasses import dataclass, field


HEADER = b"x-tradeapp-origin-secret"
HEALTH_PATHS = frozenset(("/api/operations/live", "/api/operations/ready"))


@dataclass(frozen=True)
class OriginGuardSettings:
    mode: str
    secret: bytes = field(repr=False)

    @classmethod
    def from_env(cls):
        mode = os.environ.get("TRADEAPP_ORIGIN_MODE", "off").strip().lower()
        if mode not in ("off", "enforce"):
            raise RuntimeError("TRADEAPP_ORIGIN_MODE must be off or enforce.")
        value = os.environ.get("TRADEAPP_ORIGIN_SECRET", "")
        if mode == "enforce" and (
            not 32 <= len(value) <= 512
            or not value.isascii()
            or any(not 33 <= ord(c) <= 126 for c in value)
        ):
            raise RuntimeError(
                "TRADEAPP_ORIGIN_SECRET must contain 32-512 printable ASCII "
                "characters without spaces when origin enforcement is enabled."
            )
        # Off mode must tolerate an unconfigured secret. It is not consulted.
        return cls(mode, value.encode("utf-8"))


class OriginGuardMiddleware:
    def __init__(self, app, settings):
        self.app = app
        self.settings = settings

    async def __call__(self, scope, receive, send):
        if scope["type"] not in ("http", "websocket"):
            return await self.app(scope, receive, send)

        headers = scope.get("headers", [])
        values = [v for k, v in headers if k.lower() == HEADER]
        # The credential is consumed here, never exposed to downstream request
        # logging, exception handlers, route code or WebSocket handlers.
        clean_scope = dict(scope)
        clean_scope["headers"] = [(k, v) for k, v in headers if k.lower() != HEADER]

        health = (scope["type"] == "http"
                  and scope.get("method") in ("GET", "HEAD")
                  and scope.get("path") in HEALTH_PATHS)
        valid = (len(values) == 1
                 and hmac.compare_digest(values[0], self.settings.secret))
        if self.settings.mode == "enforce" and not health and not valid:
            if scope["type"] == "websocket":
                await send({"type": "websocket.close", "code": 1008})
                return
            body = b'{"detail":"Forbidden"}'
            await send({"type": "http.response.start", "status": 403, "headers": [
                (b"content-type", b"application/json"),
                (b"content-length", str(len(body)).encode()),
                (b"cache-control", b"no-store"),
                (b"x-content-type-options", b"nosniff"),
            ]})
            await send({"type": "http.response.body", "body": body})
            return
        await self.app(clean_scope, receive, send)
