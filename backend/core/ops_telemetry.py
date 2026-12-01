"""Telemetry for the operations console (#96): every API route and every outbound call (the data flows), per
process, over the last 15 minutes in one-minute buckets. Counts and errors are exact. Latency goes into
log-scale buckets 4% wide and a percentile is reported at its bucket's geometric centre, so it is within 2% of the
true value (ACCURACY) with no stored samples; memory stays bounded however many requests arrive, and histograms
from several instances or minutes add up exactly.

A minute before this process started is unknown (None), never zero. Keys are route templates (never raw URLs or
ids) and provider names from an explicit host list, capped at MAX_KEYS.
ponytail: per process; a multi-replica view comes from the operations store, which merges instance minutes."""
from __future__ import annotations

import math
import time

RATIO = 1.04  # bucket width
ACCURACY = "percentiles within 2% (log buckets); counts exact"
OUTBOUND_SCOPE = ("calls made with httpx.AsyncClient (every provider client in this app); timed to the response "
                  "headers, so a streamed body's transfer is not included; server errors, no answer and refusals (401, 403, "
                  "429) count as failures, other 4xx such as 404 \"no data\" as answers")
WINDOW = 15  # minutes kept
MAX_KEYS = 400

# Registered domain -> provider shown in the data flow view. A host matches its domain exactly or as a subdomain;
# anything else is "Other" (no hostname is kept).
PROVIDERS = {
    "kredo.co.za": "Kredo", "transunion.co.za": "TransUnion", "cartrust.co.za": "CarTrust",
    "autotrader.co.za": "AutoTrader", "cars.co.za": "Cars.co.za", "outvin.com": "OutVIN",
    "osh.landrover.com": "Land Rover OSH", "mbtools.com": "MB Tools", "vinrequest.xyz": "VIN Request",
    "challenges.cloudflare.com": "Cloudflare Turnstile", "pwnedpasswords.com": "HIBP",
    "api.openai.com": "OpenAI", "api.anthropic.com": "Anthropic", "googleapis.com": "Google (FCM)",
    "push.apple.com": "Apple Push", "resend.com": "E-mail", "amazonaws.com": "Storage",
    "r2.cloudflarestorage.com": "Storage", "api.vercel.com": "Vercel", "railway.app": "Railway",
}


def provider(host: str | None) -> str:
    parts = (host or "").lower().rstrip(".").split(".")
    for i in range(len(parts) - 1):  # the host itself, then each parent domain
        name = PROVIDERS.get(".".join(parts[i:]))
        if name:
            return name
    return "Other"


class Meter:
    def __init__(self, client_errors_fail: bool = False) -> None:
        self.minutes: dict[int, dict[str, list]] = {}
        self.since = int(time.time() // 60)  # the minute this process started counting
        # outbound: a refusal from a provider (401, 403, 429) is our failure; any other 4xx, such as 404 "no data for
        # this VIN", is an answer
        self.client_errors_fail = client_errors_fail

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
            row = bucket.setdefault(key, [0, 0, 0, {}, None, 0, 0])
        row[0] += 1
        if 400 <= status < 500:
            row[1] += 1
            row[5] += status == 429
            row[6] += status in (401, 403)
        elif status >= 500:
            row[2] += 1
            row[4] = now or time.time()
        b = _bucket(ms)
        row[3][b] = row[3].get(b, 0) + 1

    def summary(self, minutes: int = 5, now: float | None = None) -> list[dict]:
        """One row per key over the `minutes` ending with the minute of `now`, busiest first."""
        end = int((now or time.time()) // 60)
        rows: dict[str, list] = {}
        for minute, bucket in self.minutes.items():
            if not end - minutes < minute <= end:
                continue
            for key, (n, e4, e5, hist, last, e429, e403) in bucket.items():
                acc = rows.setdefault(key, [0, 0, 0, {}, None, 0, 0])
                acc[0] += n
                acc[1] += e4
                acc[2] += e5
                _merge(acc[3], hist)
                acc[4] = max(filter(None, (acc[4], last)), default=None)
                acc[5] += e429
                acc[6] += e403
        out = [{"key": k, "requests": n, "per_minute": round(n / minutes, 1), "client_errors": e4, "server_errors": e5,
                "throttled": e429, "failures": e5 + (e429 + e403 if self.client_errors_fail else 0),
                "error_rate": round((e5 + (e429 + e403 if self.client_errors_fail else 0)) / n, 4) if n else 0,
                "p50_ms": _pct(h, 50), "p95_ms": _pct(h, 95), "p99_ms": _pct(h, 99),
                "last_server_error": last and time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime(last))}
               for k, (n, e4, e5, h, last, e429, e403) in rows.items()]
        return sorted(out, key=lambda r: -r["requests"])

    def totals(self, minute: int) -> dict | None:
        """Every key added up for one minute (epoch minutes), with its merged latency histogram. None: this process
        was not running for the whole minute, so it is unknown (not zero)."""
        if minute <= self.since:
            return None
        rows = self.minutes.get(minute, {}).values()
        hist: dict = {}
        for r in rows:
            _merge(hist, r[3])
        return {"requests": sum(r[0] for r in rows), "client_errors": sum(r[1] for r in rows),
                "errors": sum(r[2] for r in rows), "hist": hist}

    def series(self, key: str | None = None, now: float | None = None) -> list[dict]:
        """Per-minute requests, server errors and p95 for one key (or all keys), oldest first. A minute with no
        traffic is zero; one before this process started is None (unknown)."""
        end = int((now or time.time()) // 60)
        points = []
        for minute in range(end - WINDOW + 1, end + 1):
            known = minute > self.since  # the minute it started in is partial
            rows = [r for k, r in self.minutes.get(minute, {}).items() if key is None or k == key]
            hist: dict = {}
            for r in rows:
                _merge(hist, r[3])
            points.append({"at": time.strftime("%Y-%m-%dT%H:%M:00Z", time.gmtime(minute * 60)),
                           "requests": sum(r[0] for r in rows) if known else None,
                           "server_errors": sum(r[2] for r in rows) if known else None,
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
            return bucket_ms(b)
    return None


def bucket_ms(b: int) -> float:
    return round(RATIO ** (b + 0.5), 1)


endpoints = Meter()
modules = Meter()
outbound = Meter(client_errors_fail=True)


def install_outbound() -> None:
    """Count every outbound httpx.AsyncClient call by provider: rate, failures, latency. Wraps send once."""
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
    m.since = int(t // 60) - 5
    for i in range(100):
        m.add("GET /api/x", 500 if i < 5 else 200, 30 if i < 90 else 700, now=t)
    m.add("GET /api/x", 404, 5, now=t - 20 * 60)  # outside the window: pruned on the next new minute
    m.add("GET /api/y", 200, 5, now=t + 60)
    rows = {r["key"]: r for r in m.summary(5, now=t + 60)}
    x = rows["GET /api/x"]
    assert x["requests"] == 100 and x["server_errors"] == 5 and x["client_errors"] == 0, x
    assert abs(x["p50_ms"] - 30) <= 0.6 and abs(x["p95_ms"] - 700) <= 14 and x["error_rate"] == 0.05, x
    assert [r["key"] for r in m.summary(1, now=t)] == ["GET /api/x"]  # a past minute only, not the one after it
    import random
    exact, h = sorted(random.uniform(1, 5000) for _ in range(20000)), {}
    for v in exact:
        _merge(h, {_bucket(v): 1})
    for q in (50, 95, 99):
        true = exact[math.ceil(len(exact) * q / 100) - 1]
        assert abs(_pct(h, q) - true) / true <= 0.021, (q, _pct(h, q), true)
    s = m.series(now=t + 60)
    assert len(s) == WINDOW and s[-1]["requests"] == 1 and s[0]["requests"] is None  # before start: unknown
    assert provider("api.kredo.co.za") == "Kredo" and provider("evil.example") == "Other"
    assert provider("kredo.co.za.evil.example") == "Other" and provider("notkredo.co.za") == "Other"
    print("ok")
