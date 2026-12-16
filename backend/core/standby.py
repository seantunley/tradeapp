"""Opt-in development read server. Keep the edge and server allow-lists in lockstep."""
import hmac
import os
import re

from starlette.responses import Response

READS = frozenset({
    "/api/dealer/home-analytics", "/api/dealer/recent-submissions-ticker",
    "/api/stats/covers-30d", "/api/stats/deal-outcomes", "/api/stats/deal-outcomes/list",
})
HEALTH = {"/api/operations/live", "/api/operations/ready"}


def enabled():
    mode = os.getenv("TRADEAPP_SERVER_ROLE", "primary").strip().lower()
    if mode == "primary":
        return False
    if (mode != "read-standby" or os.getenv("APP_STAGE") != "development"
            or os.getenv("TRADEAPP_ORIGIN_MODE") != "enforce"
            or not re.fullmatch(r"[a-z0-9-]+\.up\.railway\.app", os.getenv("RAILWAY_PUBLIC_DOMAIN", ""))
            or not re.fullmatch("[a-f0-9]{40}", os.getenv("RAILWAY_GIT_COMMIT_SHA", ""))
            or not re.fullmatch("[a-f0-9]{64}", os.getenv("STANDBY_PROOF_KEY", ""))
            or os.getenv("STANDBY_PROOF_KEY") == os.getenv("TRADEAPP_ORIGIN_SECRET")):
        raise RuntimeError("Invalid development read standby configuration")
    return True


def proof(nonce: str) -> str:
    if not enabled() or not re.fullmatch("[a-f0-9]{32}", nonce):
        return ""
    payload = "\n".join(("read-standby-v1", os.environ["RAILWAY_PUBLIC_DOMAIN"],
                         os.environ["RAILWAY_GIT_COMMIT_SHA"], nonce))
    return hmac.digest(os.environ["STANDBY_PROOF_KEY"].encode(), payload.encode(), "sha256").hex()


class ReadGate:
    """Applied inside the origin guard, before session handling, route matching and redirects."""

    def __init__(self, app):
        self.app = app

    async def __call__(self, scope, receive, send):
        if scope["type"] == "websocket":
            return await send({"type": "websocket.close", "code": 1008})
        if scope["type"] == "http":
            method, path = scope["method"], scope["path"]
            if not ((method == "GET" and path in READS) or (method in {"GET", "HEAD"} and path in HEALTH)):
                return await Response(status_code=503, headers={"Cache-Control": "no-store"})(scope, receive, send)
        return await self.app(scope, receive, send)
