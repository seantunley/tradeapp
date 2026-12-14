"""Small, read-only operator views of the existing bounded meters. No probes or extra event collection."""
from __future__ import annotations

import time

SIGN_IN = tuple("POST /api/auth/" + path for path in (
    "login", "passkey/options", "passkey/verify", "mfa/verify", "mfa/enrol/start", "mfa/enrol/confirm",
))
HOME = tuple(f"{platform}/screen/home/first/{outcome}"
             for platform in ("web", "ios", "android") for outcome in ("ok", "failed"))
ROUTES = {
    "sign_in": SIGN_IN,
    "home": HOME,
    "get_cover": ("POST /api/submissions",),
    "photos": ("POST /api/photo-uploads",),
    "trust_report": ("GET /api/cover/submissions/{sub_id}/trust-report.pdf",),
    "give_cover": ("POST /api/submissions/{sub_id}/covers",),
}

GROUPS = {key: name for name, keys in ROUTES.items() for key in keys}
PERIOD = 15


def severity(reading: dict, thresholds: dict, prefix: str = "provider") -> str:
    """A visual signal, separate from the collector's sample, confirmation and paging rules."""
    n = reading["requests"]
    if not n:
        return "unknown"
    rate = reading.get("failures", reading.get("server_errors", 0)) / n
    p95 = reading.get("p95_ms")
    for key, status in (("crit", "failed"), ("warn", "degraded")):
        if (rate >= thresholds[prefix + "_error_rate"][key]
                or (p95 is not None and p95 >= thresholds[prefix + "_p95_ms"][key])):
            return status
    return "healthy" if p95 is not None else "unknown"


def workflows(thresholds: dict, *, client=None, now: float | None = None) -> dict:
    """Two adjacent windows from the six fixed group counters. Home includes client work
    and has no server latency threshold. Exclude the currently running minute.
    """
    from core import ops_telemetry
    from core.ops_alerts import MIN_CALLS, MIN_FAILURES
    end = int((time.time() if now is None else now) // 60) * 60
    result = []
    for key, keys in ROUTES.items():
        screen = key == "home"
        meter = client if screen else ops_telemetry.endpoints
        if meter is None:
            continue
        meter = meter.trends
        if meter is None:
            continue
        current = meter.combined(PERIOD, end - 1, (key,))
        previous = meter.combined(PERIOD, end - PERIOD * 60 - 1, (key,))
        if current["requests"] < MIN_CALLS:
            current["p95_ms"] = None
        if screen or (current["requests"] < MIN_CALLS and current["server_errors"] < MIN_FAILURES):
            status = "degraded" if current["server_errors"] else "unknown"
        else:
            status = severity(current, thresholds, "api")
        if not current["complete"] and status == "healthy":
            status = "unknown"
        points = []
        for offset in range(PERIOD, 0, -1):
            minute = end - offset * 60
            point = meter.combined(1, minute, (key,))
            points.append({"at": minute, "requests": point["requests"] if point["complete"] else None,
                           "p95_ms": point["p95_ms"] if point["complete"] and point["requests"] >= MIN_CALLS else None})
        result.append({"key": key, **current, "status": status, "series": points,
                       "previous_ms": previous["p95_ms"] if current["complete"] and previous["complete"]
                       and previous["requests"] >= MIN_CALLS else None,
                       "route": None if screen else keys[0]})
    return {"end": end, "minutes": PERIOD, "rows": result}
