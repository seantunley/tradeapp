"""Optional server-to-server origin gate; never replaces user authentication.

Off until the Worker and every API consumer have been migrated. In enforce mode
only GET/HEAD to the two exact health paths bypass the gate. No Origin, Referer,
IP address or CORS header is accepted as proof that the request used the Worker.
"""
import hmac
import logging
import os
import time
from ipaddress import ip_address, ip_network
from dataclasses import dataclass, field

logger = logging.getLogger(__name__)


HEADER = b"x-tradeapp-origin-secret"
CLIENT_IP_HEADER = b"x-tradeapp-client-ip"
CLIENT_IP_SCOPE_KEY = "tradeapp.origin_client_ip"
HEALTH_PATHS = frozenset(("/api/operations/live", "/api/operations/ready"))
# Never a visitor's own address: a Worker that forwards one of these (its own, a private or a special address) would
# put every visitor under one identity, so it is refused and counted like a bad credential.
NOT_VISITORS = tuple(ip_network(n) for n in (
    "0.0.0.0/8", "10.0.0.0/8", "100.64.0.0/10", "127.0.0.0/8", "169.254.0.0/16", "172.16.0.0/12", "192.168.0.0/16",
    "224.0.0.0/4", "240.0.0.0/4", "::/128", "::1/128", "fc00::/7", "fe80::/10", "ff00::/8"))
WARN_EVERY = 60.0
# A visitor-IP header that isn't trusted is always a misconfiguration: a stale or mismatched secret on the Worker or
# Railway, or a Worker forwarding a non-visitor address. Those visitors fall back to the proxy address, so everyone
# shares the Worker's IP for sign-in limits and threat scoring, and in off mode nothing else would show it. Counted
# per process, warned at most once a minute, and shown in the operations console (Encryption checks).
REFUSED = {"count": 0, "first": 0.0, "last": 0.0, "warned": 0.0, "reason": ""}


def refused_client_ips() -> dict:
    """How often a visitor IP from the Worker was refused since this process started (the console's check)."""
    return dict(REFUSED)


def _refuse(reason: str) -> None:
    now = time.time()
    REFUSED.update(count=REFUSED["count"] + 1, last=now, reason=reason, first=REFUSED["first"] or now)
    if now - REFUSED["warned"] >= WARN_EVERY:
        REFUSED["warned"] = now
        logger.warning("origin: visitor IP from the Worker refused (%s); %d so far. Those visitors share the "
                       "proxy address for sign-in limits and threat scoring until the Worker and Railway agree.",
                       reason, REFUSED["count"])


def visitor_ip(raw: bytes):
    """The visitor address in one header value, normalised (IPv4-mapped IPv6 as IPv4), or None with the reason."""
    if len(raw) > 45:
        return None, "too long"
    try:
        literal = raw.decode("ascii")
        if "%" in literal:  # scoped IPv6 addresses are not public client identities
            return None, "scoped IPv6"
        addr = ip_address(literal)
    except (ValueError, UnicodeDecodeError):
        return None, "not an IP address"
    addr = getattr(addr, "ipv4_mapped", None) or addr
    if any(addr in net for net in NOT_VISITORS if net.version == addr.version):
        return None, "not a public address"
    return str(addr), ""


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
        if client_ips:  # anything not trusted keeps the existing proxy-IP fallback, and is counted (REFUSED)
            if not valid:
                _refuse("no valid origin secret")
            elif len(client_ips) != 1:
                _refuse("more than one visitor IP header")
            else:
                ip, why = visitor_ip(client_ips[0])
                if ip:
                    clean_scope[CLIENT_IP_SCOPE_KEY] = ip
                else:
                    _refuse(why)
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
