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
# Lifetime counters are diagnostic history, never proof that the Worker is unhealthy.
# Anyone can send these headers directly to Railway; no credential means unknown source.
REFUSED = {"count": 0, "first": 0.0, "last": 0.0, "warned": 0.0, "reason": "",
           "unauthenticated": 0, "unauthenticated_monotonic": 0.0}
# Only authenticated Worker metadata can change the current health assessment.
# Fixed-size, per-process state; no addresses, credentials or request bodies retained.
VERIFIED = {"accepted": 0, "refused": 0, "state": "unseen", "updated": 0.0,
            "updated_monotonic": 0.0, "reason": ""}
HEALTH_WINDOW_SECONDS = 300.0


def strong_secret(secret: bytes) -> bool:
    """The one rule for an origin secret that can be trusted: 32-512 printable ASCII characters, no spaces."""
    return 32 <= len(secret) <= 512 and all(33 <= c <= 126 for c in secret)


def refused_client_ips() -> dict:
    """Historical refusals from all sources; unverified claims are not attributed to the Worker."""
    return dict(REFUSED)


def _verified_event(state: str, reason: str = "") -> None:
    VERIFIED[state] += 1
    VERIFIED.update(state=state, updated=time.time(), updated_monotonic=time.monotonic(), reason=reason)


def visitor_ip_health() -> dict:
    """Recent authenticated metadata health, distinct from historical/untrusted refusals."""
    untrusted = REFUSED["unauthenticated"]
    now = time.monotonic()
    recent_unauthenticated = bool(REFUSED["unauthenticated_monotonic"]) and \
        now - REFUSED["unauthenticated_monotonic"] < HEALTH_WINDOW_SECONDS
    counts = {"accepted": VERIFIED["accepted"], "authenticated_refusals": VERIFIED["refused"],
              "unauthenticated_refusals": untrusted, "scope": "this process, since start"}
    history = (f" Since start: {counts['accepted']} accepted, {counts['authenticated_refusals']} "
               f"authenticated refusals, {untrusted} unauthenticated claims refused. "
               "Unauthenticated claims may be direct traffic or a credential mismatch; their source is unknown.")
    fresh = VERIFIED["state"] != "unseen" and now - VERIFIED["updated_monotonic"] < HEALTH_WINDOW_SECONDS
    if not fresh:
        # No trusted sample lately. Claims without a valid secret, and none with one, is what a Worker whose secret no
        # longer matches Railway's looks like (every visitor then shares the Worker's address): warn, don't stay
        # neutral. A spoofer can only raise this while no trusted traffic flows; trusted samples always win.
        if recent_unauthenticated:
            return {"status": "warn", "detail": "Visitor-IP claims are arriving without a valid origin secret, and "
                    "none with one, in the last five minutes. If the Worker is live, its secret may not match Railway's "
                    "(visitors then share the Worker's address); otherwise this is direct traffic." + history,
                    "counts": counts}
        never = VERIFIED["state"] == "unseen"
        return {"status": "not_measured", "detail": ("No authenticated visitor-IP metadata observed." if never
                else "No authenticated visitor-IP metadata in the last five minutes.") + history, "counts": counts}
    if VERIFIED["state"] == "refused":
        return {"status": "fail", "detail": "The latest authenticated visitor-IP metadata was refused ("
                + VERIFIED["reason"] + "). Check the Worker's forwarded address." + history, "counts": counts}
    return {"status": "ok", "detail": "The latest authenticated visitor-IP metadata was accepted."
            + history, "counts": counts}


def _refuse(reason: str, *, authenticated: bool = False) -> None:
    now = time.time()
    REFUSED.update(count=REFUSED["count"] + 1, last=now, reason=reason, first=REFUSED["first"] or now)
    if authenticated:
        _verified_event("refused", reason)
    else:
        REFUSED.update(unauthenticated=REFUSED["unauthenticated"] + 1, unauthenticated_monotonic=time.monotonic())
    from core import economy
    if now - REFUSED["warned"] >= economy.warn_every(WARN_EVERY):  # hourly in economy mode: each warning wakes the database
        REFUSED["warned"] = now
        if authenticated:
            logger.warning("origin: authenticated visitor-IP metadata refused (%s); request uses the proxy-IP fallback",
                           reason)
        else:
            logger.warning("origin: unauthenticated visitor-IP claim refused; source unknown "
                           "(direct traffic or credential mismatch). %d total refusals since start", REFUSED["count"])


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
    recovery_secret: bytes = field(default=b"", repr=False)

    @classmethod
    def from_env(cls):
        mode = os.environ.get("TRADEAPP_ORIGIN_MODE", "off").strip().lower()
        if mode not in ("off", "enforce"):
            raise RuntimeError("TRADEAPP_ORIGIN_MODE must be off or enforce.")
        value = os.environ.get("TRADEAPP_ORIGIN_SECRET", "")
        if mode == "enforce" and not (value.isascii() and strong_secret(value.encode("ascii"))):
            raise RuntimeError(
                "TRADEAPP_ORIGIN_SECRET must contain 32-512 printable ASCII "
                "characters without spaces when origin enforcement is enabled."
            )
        # Off mode tolerates an unconfigured secret; a strong configured secret
        # can still authenticate Worker-provided visitor IPs during migration.
        recovery = os.environ.get("TRADEAPP_RECOVERY_ORIGIN_SECRET", "")
        if recovery:
            from core.config import APP_STAGE

            # Hosted development uses the same safety checks as the commercial service.
            if APP_STAGE != "development":
                raise RuntimeError("The recovery credential is restricted to the development API.")
            if mode != "enforce" or not recovery.isascii() or not strong_secret(recovery.encode("ascii")) or recovery == value:
                raise RuntimeError("Configure a separate strong recovery origin credential.")
        return cls(mode, value.encode("utf-8"), recovery.encode("utf-8"))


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
        valid = len(values) == 1 and (
            (strong_secret(self.settings.secret) and hmac.compare_digest(values[0], self.settings.secret))
            or (strong_secret(self.settings.recovery_secret)
                and hmac.compare_digest(values[0], self.settings.recovery_secret))
        )
        # Trust a single literal IP only when the server-to-server credential
        # verifies, including in off mode. Never infer this from CF-* or XFF.
        client_ips = [v for k, v in headers if k.lower() == CLIENT_IP_HEADER]
        if client_ips:  # anything not trusted keeps the existing proxy-IP fallback, and is counted (REFUSED)
            if not valid:
                _refuse("no valid origin secret")
            elif len(client_ips) != 1:
                _refuse("more than one visitor IP header", authenticated=True)
            else:
                ip, why = visitor_ip(client_ips[0])
                if ip:
                    clean_scope[CLIENT_IP_SCOPE_KEY] = ip
                    _verified_event("accepted")
                else:
                    _refuse(why, authenticated=True)
        if self.settings.mode == "enforce" and not health and not valid:
            if scope["type"] == "websocket":
                await send({"type": "websocket.close", "code": 1008})
                return
            from core import edge_refusals
            edge_refusals.note("origin_gate", 403)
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
