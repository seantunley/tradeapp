"""Telemetry for the operations console (#96): every API route and every outbound call (the data flows), per
process, over the last 15 minutes in one-minute buckets. Counts and errors are exact. Latency goes into
log-scale buckets 4% wide and a percentile is reported at its bucket's geometric centre, so it is within 2% of the
true value (ACCURACY) with no stored samples; memory stays bounded however many requests arrive, and histograms
from several instances add up exactly.

Keys are route templates (never raw URLs or ids) and provider names derived from the host, capped at MAX_KEYS.
ponytail: per process; a multi-replica view comes from the operations store, which merges instance snapshots."""
from __future__ import annotations

import math
import time

RATIO = 1.04  # bucket width
ACCURACY = "percentiles within 2% (log buckets); counts exact"
WINDOW = 15  # minutes kept
MAX_KEYS = 400

# Host fragment -> provider shown in the data flow view. Unknown hosts count as "other" (no hostname is kept).
PROVIDERS = (
    ("kredo", "Kredo"), ("transunion", "TransUnion"), ("cartrust", "CarTrust"), ("autotrader", "AutoTrader"),
    ("cars.co.za", "Cars.co.za"), ("outvin", "OutVIN"), ("landrover", "Land Rover OSH"), ("mbtools", "MB Tools"),
    ("vinrequest", "VIN Request"), ("cloudflare", "Cloudflare Turnstile"), ("pwnedpasswords", "HIBP"),
    ("openai", "OpenAI"), ("anthropic", "Anthropic"), ("googleapis", "Google (FCM)"), ("push.apple", "Apple Push"),
    ("resend", "E-mail"), ("sendgrid", "E-mail"), ("mailgun", "E-mail"), ("amazonaws", "Storage"),
    ("r2.cloudflarestorage", "Storage"), ("vercel", "Vercel"), ("railway", "Railway"),
)


def provider(host: str | None) -> str:
    host = (host or "").lower()
    return next((name for frag, name in PROVIDERS if frag in host), "Other")


class Meter:
    def __init__(self) -> None:
        self.minutes: dict[int, dict[str, list]] = {}

    def add(self, key: str, status: int, ms: float, now: float | None = None) -> None:
        minute = int((now or time.time()) // 60)
        bucket = self.minutes.get(minute)
        if bucket is None:
            bucket = self.minutes[minute] = {}
            for old in [m for m in self.minutes if m <= minute - WINDOW]:
                del self.minutes[old]
        row = bucket.get(key)
        if row is None:
            if len(bucket) >= MAX_KEYS:
                key = "(other)"
            row = bucket.setdefault(key, [0, 0, 0, {}, None])
        row[0] += 1
        if 400 <= status < 500:
            row[1] += 1
        elif status >= 500:
            row[2] += 1
            row[4] = now or time.time()
        b = _bucket(ms)
        row[3][b] = row[3].get(b, 0) + 1

    def summary(self, minutes: int = 5, now: float | None = None) -> list[dict]:
        """One row per key over the last `minutes`, busiest first."""
        start = int((now or time.time()) // 60) - minutes + 1
        rows: dict[str, list] = {}
        for minute, bucket in self.minutes.items():
            if minute < start:
                continue
            for key, (n, e4, e5, hist, last) in bucket.items():
                acc = rows.setdefault(key, [0, 0, 0, {}, None])
                acc[0] += n
                acc[1] += e4
                acc[2] += e5
                _merge(acc[3], hist)
                acc[4] = max(filter(None, (acc[4], last)), default=None)
        out = [{"key": k, "requests": n, "per_minute": round(n / minutes, 1), "client_errors": e4, "server_errors": e5,
                "error_rate": round(e5 / n, 4) if n else 0, "p50_ms": _pct(h, 50), "p95_ms": _pct(h, 95),
                "p99_ms": _pct(h, 99), "last_server_error": last and time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime(last))}
               for k, (n, e4, e5, h, last) in rows.items()]
        return sorted(out, key=lambda r: -r["requests"])

    def series(self, key: str | None = None, now: float | None = None) -> list[dict]:
        """Per-minute requests, server errors and p95 for one key (or all keys), oldest first, gaps as zero."""
        end = int((now or time.time()) // 60)
        points = []
        for minute in range(end - WINDOW + 1, end + 1):
            rows = [r for k, r in self.minutes.get(minute, {}).items() if key is None or k == key]
            hist: dict = {}
            for r in rows:
                _merge(hist, r[3])
            points.append({"at": time.strftime("%Y-%m-%dT%H:%M:00Z", time.gmtime(minute * 60)),
                           "requests": sum(r[0] for r in rows), "server_errors": sum(r[2] for r in rows),
                           "p95_ms": _pct(hist, 95) if hist else None})
        return points


def _bucket(ms: float) -> int:
    return math.floor(math.log(max(ms, 0.01)) / math.log(RATIO))


def _merge(into: dict, other: dict) -> None:
    for b, n in other.items():
        into[b] = into.get(b, 0) + n


def _pct(hist: dict, p: int):
    """The p-th percentile (nearest rank), at the geometric centre of its bucket."""
    total = sum(hist.values())
    if not total:
        return None
    need, seen = math.ceil(total * p / 100), 0
    for b in sorted(hist):
        seen += hist[b]
        if seen >= need:
            return round(RATIO ** (b + 0.5), 1)
    return None


endpoints = Meter()
outbound = Meter()


def install_outbound() -> None:
    """Count every outbound httpx call by provider: rate, errors, latency. Wraps AsyncClient.send once."""
    import httpx
    original = httpx.AsyncClient.send
    if getattr(original, "_ops_metered", False):
        return

    async def send(self, request, *args, **kwargs):
        start, status = time.monotonic(), 599  # 599: no response (timeout, refused, TLS failure)
        try:
            response = await original(self, request, *args, **kwargs)
            status = response.status_code
            return response
        finally:
            outbound.add(provider(request.url.host), status, (time.monotonic() - start) * 1000)

    send._ops_metered = True
    httpx.AsyncClient.send = send


if __name__ == "__main__":  # self-check: python -m core.ops_telemetry
    m, t = Meter(), 1_000_000.0
    for i in range(100):
        m.add("GET /api/x", 500 if i < 5 else 200, 30 if i < 90 else 700, now=t)
    m.add("GET /api/x", 404, 5, now=t - 20 * 60)  # outside the window: pruned on the next new minute
    m.add("GET /api/y", 200, 5, now=t + 60)
    rows = {r["key"]: r for r in m.summary(5, now=t + 60)}
    x = rows["GET /api/x"]
    assert x["requests"] == 100 and x["server_errors"] == 5 and x["client_errors"] == 0, x
    assert abs(x["p50_ms"] - 30) <= 0.6 and abs(x["p95_ms"] - 700) <= 14 and x["error_rate"] == 0.05, x
    import random
    exact, h = sorted(random.uniform(1, 5000) for _ in range(20000)), {}
    for v in exact:
        _merge(h, {_bucket(v): 1})
    for q in (50, 95, 99):
        true = exact[math.ceil(len(exact) * q / 100) - 1]
        assert abs(_pct(h, q) - true) / true <= 0.021, (q, _pct(h, q), true)
    assert len(m.series(now=t + 60)) == WINDOW and m.series("GET /api/y", now=t + 60)[-1]["requests"] == 1
    assert provider("api.kredo.co.za") == "Kredo" and provider("evil.example") == "Other"
    print("ok")
