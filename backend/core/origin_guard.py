"""Optional server-to-server origin gate; never replaces user authentication.

Off until the Worker and every API consumer have been migrated. In enforce mode
only GET/HEAD to the two exact health paths bypass the gate. No Origin, Referer,
IP address or CORS header is accepted as proof that the request used the Worker.
"""
import hmac
import os
from ipaddress import ip_address
from dataclasses import dataclass, field


HEADER = b"x-tradeapp-origin-secret"
CLIENT_IP_HEADER = b"x-tradeapp-client-ip"
CLIENT_IP_SCOPE_KEY = "tradeapp.origin_client_ip"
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
        # Off mode tolerates an unconfigured secret; a strong configured secret
        # can still authenticate Worker-provided visitor IPs during migration.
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
        clean_scope["headers"] = [(k, v) for k, v in headers
                                  if k.lower() not in (HEADER, CLIENT_IP_HEADER)]
        clean_scope.pop(CLIENT_IP_SCOPE_KEY, None)

        health = (scope["type"] == "http"
                  and scope.get("method") in ("GET", "HEAD")
                  and scope.get("path") in HEALTH_PATHS)
        valid = (32 <= len(self.settings.secret) <= 512
                 and all(33 <= c <= 126 for c in self.settings.secret)
                 and len(values) == 1
                 and hmac.compare_digest(values[0], self.settings.secret))
        # Trust a single literal IP only when the server-to-server credential
        # verifies, including in off mode. Never infer this from CF-* or XFF.
        client_ips = [v for k, v in headers if k.lower() == CLIENT_IP_HEADER]
        if valid and len(client_ips) == 1 and len(client_ips[0]) <= 45:
            try:
                literal = client_ips[0].decode("ascii")
                if "%" not in literal:  # scoped IPv6 addresses are not public client identities
                    clean_scope[CLIENT_IP_SCOPE_KEY] = str(ip_address(literal))
            except (ValueError, UnicodeDecodeError):
                pass  # legacy/malformed requests retain the existing proxy-IP fallback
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
