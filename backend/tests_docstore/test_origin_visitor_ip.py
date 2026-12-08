"""#259 review: the visitor IP the origin gate trusts is the one every IP check reads (governance.request_ip feeds
sign-in limits, the public form, the partner allowlist; the audit ctx feeds threat scoring). Two Worker visitors
stay two identities; a spoofed header without the secret changes nothing."""
import asyncio
import os

from test_api_core import pytestmark  # noqa: F401  (skip without a database: governance needs the app's settings)

SECRET = b"unit-test-only-" + b"y" * 50


def test_request_ip_and_audit_ctx_use_the_authenticated_visitor():
    os.environ.setdefault("JWT_SECRET", "test-only")
    os.environ.setdefault("ADMIN_PASSWORD", "test-only")
    os.environ.setdefault("DB_NAME", "unused")
    import server  # noqa: F401  (loads the app's settings before governance)
    import governance
    from starlette.requests import Request
    from core.origin_guard import OriginGuardMiddleware, OriginGuardSettings

    seen = []

    async def app(scope, receive, send):
        ctx_ip = governance.client_ip(dict((k.decode(), v.decode()) for k, v in scope["headers"]),
                                      (scope.get("client") or ["?"])[0], scope=scope)
        seen.append((governance.request_ip(Request(scope)), ctx_ip))

    async def receive():
        return {"type": "http.request", "body": b"", "more_body": False}

    async def send(message):
        pass

    gate = OriginGuardMiddleware(app, OriginGuardSettings("off", SECRET))
    worker = [("x-forwarded-for", "198.51.100.1")]  # the Worker's own egress, as Railway's proxy adds it

    def through(headers):
        scope = {"type": "http", "method": "POST", "path": "/api/auth/login", "client": ("10.1.2.3", 443),
                 "headers": [(k.encode(), v.encode()) for k, v in headers]}
        asyncio.run(gate(scope, receive, send))
        return seen[-1]

    a = through([("x-tradeapp-origin-secret", SECRET.decode()), ("x-tradeapp-client-ip", "203.0.113.10")] + worker)
    b = through([("x-tradeapp-origin-secret", SECRET.decode()), ("x-tradeapp-client-ip", "203.0.113.11")] + worker)
    spoofed = through([("x-tradeapp-client-ip", "203.0.113.99")] + worker)
    assert a == ("203.0.113.10", "203.0.113.10") and b == ("203.0.113.11", "203.0.113.11")  # two visitors, two identities
    assert spoofed[0] == spoofed[1] != "203.0.113.99"  # no secret: the existing proxy-hop fallback, never the header
