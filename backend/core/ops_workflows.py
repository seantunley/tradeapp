"""Small, read-only operator views of the existing bounded meters. No probes or extra event collection."""
from __future__ import annotations

import time

from core.ops_alerts import MIN_CALLS, MIN_FAILURES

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


def assess(reading: dict, thresholds: dict, *, screen: bool = False) -> dict:
    """Use the same sample rules for an API workflow and its map node."""
    n, errors = reading["requests"], reading["server_errors"]
    if n < MIN_CALLS:
        reading = {**reading, "p95_ms": None}
    if screen:
        # Sampled Home failures are a diagnostic hint. Never grade client latency as server latency.
        repeated = errors >= MIN_FAILURES and errors / n >= thresholds["api_error_rate"]["warn"]
        status = "degraded" if repeated else "unknown"
    elif n < MIN_CALLS and errors < MIN_FAILURES:
        status = "degraded" if errors else "unknown"
    else:
        status = severity(reading, thresholds, "api")
    if not reading["complete"] and status == "healthy":
        status = "unknown"
    return {**reading, "status": status}


def workflows(thresholds: dict, *, client=None, now: float | None = None, console: bool = True) -> dict:
    """Two adjacent windows from the six fixed group counters. Home includes client work
    and has no server latency threshold. Exclude the currently running minute.
    """
    from core import ops_telemetry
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
        levels = thresholds
        if console and not screen:
            levels = {f"api_{metric}": thresholds.get(f"workflow_{key}_{metric}", thresholds[f"api_{metric}"])
                      for metric in ("p95_ms", "error_rate")}
        current = assess(meter.combined(PERIOD, end - 1, (key,)), levels, screen=screen)
        if console and not screen:
            current["limits"] = {metric: {k: levels[f"api_{metric}"][k] for k in ("warn", "crit")}
                                 for metric in ("p95_ms", "error_rate")}
        previous = meter.combined(PERIOD, end - PERIOD * 60 - 1, (key,))
        points = []
        for offset in range(PERIOD, 0, -1):
            minute = end - offset * 60
            point = meter.combined(1, minute, (key,))
            points.append({"at": minute, "requests": point["requests"] if point["complete"] else None,
                           "p95_ms": point["p95_ms"] if point["complete"] and point["requests"] >= MIN_CALLS else None})
        result.append({"key": key, **current, "series": points,
                       "previous_ms": previous["p95_ms"] if current["complete"] and previous["complete"]
                       and previous["requests"] >= MIN_CALLS else None,
                       "route": None if screen else keys[0]})
    return {"end": end, "minutes": PERIOD, "rows": result}
