"""Requests refused before the audit layer (#280): the origin gate, the request size limit and the session-cookie
check sit outside GovernanceMiddleware, so what they refuse has no audit entry and no request id. Nothing fails
silently: each refusal is counted here and one WARNING a minute per check (an hour in economy mode, so bots can't keep
the development database awake) reaches the system log, so a flood can't fill it. Only the check's name, the status and counts are kept: never a header, a cookie, an address or a path.

Per process, since start. The counts are shown by GET /api/admin/governance/health."""
from __future__ import annotations

import logging
import time

from core import economy

logger = logging.getLogger("edge")
WARN_EVERY = 60.0
CHECKS = ("origin_gate", "size_limit", "session_cookie")
_counts: dict[str, dict] = {}


def note(check: str, status: int) -> None:
    """One refusal by `check`. Never raises: it runs on the refusal path of the outermost middleware."""
    try:
        now = time.time()
        c = _counts.setdefault(check, {"count": 0, "first_at": now, "last_at": now, "status": status,
                                       "warned_at": 0.0, "since_warned": 0})
        c.update(count=c["count"] + 1, last_at=now, status=status, since_warned=c["since_warned"] + 1)
        if now - c["warned_at"] >= economy.warn_every(WARN_EVERY):  # hourly in economy mode
            logger.warning("%s refused %d request(s) with %s before the audit layer (%d since start)",
                           check, c["since_warned"], status, c["count"])
            c.update(warned_at=now, since_warned=0)
    except Exception:  # silent-ok: counting must never turn a refusal into a crash; the refusal itself still goes out
        pass


def snapshot() -> dict:
    return {k: {f: v[f] for f in ("count", "first_at", "last_at", "status")} for k, v in _counts.items()}


def reset() -> None:
    _counts.clear()
