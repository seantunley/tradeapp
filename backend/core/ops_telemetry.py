"""Telemetry for the operations console (#96): every API route and every outbound call (the data flows), per
process, over the last 15 minutes in one-minute buckets. Counts and errors are exact. Latency goes into
log-scale buckets 4% wide and a percentile is reported at its bucket's geometric centre, so it is within 2% of the
true value (ACCURACY) with no stored samples; memory stays bounded however many requests arrive, and histograms
from several instances or minutes add up exactly.

A minute before this process started is unknown (None), never zero. Keys are route templates (never raw URLs or
ids) and provider names from an explicit host list, capped at MAX_KEYS.
ponytail: per process; a multi-replica view comes from the operations store, which merges instance minutes."""
from __future__ import annotations

import asyncio
import math
import time
from collections import Counter, deque
from contextlib import asynccontextmanager
from contextvars import ContextVar
from dataclasses import dataclass, field

from core.ops_workflows import GROUPS, PERIOD

RATIO = 1.04  # bucket width
ACCURACY = "percentiles within 2% (log buckets); counts exact"
OUTBOUND_SCOPE = ("HTTP client timings include the response body unless streaming. "
                  "File storage SDK timings cover whole operations including retries. "
                  "Server errors, no answer and refusals (401, 403, "
                  "429) count as failures, other 4xx such as 404 \"no data\" as answers. "
                  "Postmark sends require confirmed acceptance. Connection checks are separate.")
WINDOW = 15  # minutes kept
MAX_KEYS = 400
POSTMARK = "Postmark"
POSTMARK_CHECK = "Postmark check"

# Registered domain -> provider shown in the data flow view. A host matches its domain exactly or as a subdomain;
# anything else is "Other" (no hostname is kept).
PROVIDERS = {
    "kredo.co.za": "Kredo", "transunion.co.za": "TransUnion", "cartrust.co.za": "CarTrust",
    "autotrader.co.za": "AutoTrader", "cars.co.za": "Cars.co.za", "outvin.com": "OutVIN",
    "osh.landrover.com": "Land Rover OSH", "mbtools.com": "MB Tools", "vinrequest.xyz": "VIN Request",
    "challenges.cloudflare.com": "Cloudflare Turnstile", "pwnedpasswords.com": "HIBP",
    "api.openai.com": "OpenAI", "api.anthropic.com": "Anthropic", "googleapis.com": "Google (FCM)",
    "push.apple.com": "Apple Push", "amazonaws.com": "Storage",
    "api.postmarkapp.com": POSTMARK,
    "r2.cloudflarestorage.com": "Storage", "railway.app": "Railway",
}


# Keep gateway and product identity until read time. A direct TransUnion or CarTrust
# request must never affect Kredo's incident threshold, even when the wall combines them.
_KREDO_PRODUCTS = {"/public/tu_values": "Kredo/TransUnion", "/public/cartrust_pdf": "Kredo/CarTrust"}
_GATEWAYS = {key: "Kredo" for key in _KREDO_PRODUCTS.values()}
_PRODUCTS = {key: key.split("/")[1] for key in _KREDO_PRODUCTS.values()}


def provider(host: str | None, path: str = "", status: int | None = None) -> str:
    parts = (host or "").lower().rstrip(".").split(".")
    for i in range(len(parts) - 1):  # the host itself, then each parent domain
        name = PROVIDERS.get(".".join(parts[i:]))
        if name == POSTMARK and path.rstrip("/") == "/server":
            return POSTMARK_CHECK
        # A gateway token rejection is an auth attempt. The client's retry is metered separately.
        if name == "Kredo" and status != 401:
            return _KREDO_PRODUCTS.get(path.rstrip("/"), name)
        if name:
            return name
    return "Other"


class Meter:
    def __init__(self, client_errors_fail: bool = False, *, track_workflows=False, window=WINDOW) -> None:
        self.window = window
        # Only six fixed names get longer retention. No additional route keys or individual samples.
        self.trends = Meter(window=2 * PERIOD + 1) if track_workflows else None
        self.minutes: dict[int, dict[str, list]] = {}
        self.since = int(time.time() // 60)  # the minute this process started counting
        # outbound: a refusal from a provider (401, 403, 429) is our failure; any other 4xx, such as 404 "no data for
        # this VIN", is an answer
        self.client_errors_fail = client_errors_fail
        self.last_success: dict[str, float] = {}

    def add(self, key: str, status: int, ms: float, now: float | None = None, *,
            unconfirmed: bool = False, message_refused: bool = False) -> None:
        now = time.time() if now is None else now
        if self.trends is not None and key in GROUPS:
            self.trends.add(GROUPS[key], status, ms, now)
        if message_refused:
            message_refused = key == POSTMARK and status == 422
        if key in (POSTMARK, POSTMARK_CHECK) and status != 200:
            unconfirmed = not message_refused
        if self.client_errors_fail and 200 <= status < 300 and not unconfirmed:
            product = _PRODUCTS.get(key, key)
            if product in _TRACKED_PROVIDERS:
                self.last_success[product] = now
        minute = int(now // 60)
        bucket = self.minutes.get(minute)
        if bucket is None:
            bucket = self.minutes[minute] = {}
            for old in [m for m in self.minutes if m <= minute - self.window]:
                del self.minutes[old]
        row = bucket.get(key)
        if row is None:
            if len(bucket) >= MAX_KEYS:
                key = "(other)"
            row = bucket.setdefault(key, [0, 0, 0, {}, None, 0, 0, 0])
        row[0] += 1
        if 400 <= status < 500:
            row[1] += 1
            row[5] += status == 429
        elif status >= 500:
            row[2] += 1
            row[4] = now or time.time()
        # Other refusals and unconfirmed submissions. Keep HTTP counts accurate and count each failure once.
        if status < 500 and status != 429 and (status in (401, 403) or unconfirmed):
            row[6] += 1
        if message_refused:
            row[7] += 1  # answered, but never an accepted send
        b = _bucket(ms)
        row[3][b] = row[3].get(b, 0) + 1

    def summary(self, minutes: int = 5, now: float | None = None, *, aliases: dict[str, str] | None = None) -> list[dict]:
        """One row per key over the `minutes` ending with the minute of `now`, busiest first."""
        end = int((now or time.time()) // 60)
        rows: dict[str, list] = {}
        for minute, bucket in self.minutes.items():
            if not end - minutes < minute <= end:
                continue
            for key, (n, e4, e5, hist, last, e429, refused, messages) in bucket.items():
                if aliases:
                    key = aliases.get(key, key)
                acc = rows.setdefault(key, [0, 0, 0, {}, None, 0, 0, 0])
                acc[0] += n
                acc[1] += e4
                acc[2] += e5
                _merge(acc[3], hist)
                acc[4] = max(filter(None, (acc[4], last)), default=None)
                acc[5] += e429
                acc[6] += refused
                acc[7] += messages
        out = [{"key": k, "requests": n, "per_minute": round(n / minutes, 1), "client_errors": e4, "server_errors": e5,
                "throttled": e429, "failures": e5 + (e429 + refused if self.client_errors_fail else 0),
                **({"message_refusals": messages} if k == POSTMARK else {}),
                "error_rate": round((e5 + (e429 + refused if self.client_errors_fail else 0)) / n, 4) if n else 0,
                "p50_ms": _pct(h, 50), "p95_ms": _pct(h, 95), "p99_ms": _pct(h, 99),
                "last_server_error": last and time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime(last))}
               for k, (n, e4, e5, h, last, e429, refused, messages) in rows.items()]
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

    def combined(self, minutes: int, now: float, keys: tuple[str, ...] | None = None) -> dict:
        """Merge histogram buckets, never percentiles. Keys are fixed server-side sets.
        A partial window is still useful for counts but must not be used as a baseline."""
        end = int(now // 60)
        hist: dict = {}
        n = errors = rejected = 0
        complete = end - minutes >= self.since
        for minute in range(end - minutes + 1, end + 1):
            bucket = self.minutes.get(minute, {})
            rows = bucket.values() if keys is None else (bucket[k] for k in keys if k in bucket)
            for r in rows:
                n += r[0]
                errors += r[2]
                rejected += r[1]
                _merge(hist, r[3])
            if "(other)" in bucket and keys is not None:
                complete = False
        return {"requests": n, "server_errors": errors, "client_errors": rejected,
                "per_minute": round(n / minutes, 1), "p95_ms": _pct(hist, 95) if hist else None,
                "complete": complete}

    def counts(self, keys: tuple[str, ...], minutes: int, now: float) -> list[int | None]:
        """Request counts aligned with series(), without merging unused latency histograms."""
        end = int(now // 60)
        values = []
        for minute in range(end - minutes + 1, end + 1):
            bucket = self.minutes.get(minute, {})
            values.append(sum(bucket[k][0] for k in keys if k in bucket) if minute > self.since else None)
        return values

    def series(self, key: str | None = None, now: float | None = None, *, minutes: int = WINDOW,
               aliases: dict[str, str] | None = None) -> list[dict]:
        """Per-minute requests, server errors and p95 for one key (or all keys), oldest first. A minute with no
        traffic is zero; one before this process started is None (unknown)."""
        end = int((now or time.time()) // 60)
        points = []
        for minute in range(end - minutes + 1, end + 1):
            known = minute > self.since  # the minute it started in is partial
            rows = [r for k, r in self.minutes.get(minute, {}).items()
                    if key is None or (aliases.get(k, k) if aliases else k) == key]
            hist: dict = {}
            for r in rows:
                _merge(hist, r[3])
            points.append({"at": time.strftime("%Y-%m-%dT%H:%M:00Z", time.gmtime(minute * 60)),
                           "requests": sum(r[0] for r in rows) if known else None,
                           "server_errors": sum(r[2] for r in rows) if known else None,
                           **({"failures": sum(r[2] + r[5] + r[6] for r in rows) if known else None}
                              if self.client_errors_fail else {}),
                           "p95_ms": _pct(hist, 95) if known and hist else None})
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


# Only fixed labels cross into these counters. Never retain a request, driver record, SQL,
# parameters, connection string, exception message or arbitrary task name.
db_workload = ContextVar("db_workload", default="background")
_WORKLOADS = frozenset({"api", "operations", "readiness", "audit_seal", "audit_seal_reconcile",
                        "audit_verify", "log_scan", "background"})
_DB_CALLS = frozenset({"connect", "acquire", "table_acquire", "query", "lookback", "reconcile"})


@dataclass(slots=True)
class _Durations:
    outcomes: Counter = field(default_factory=Counter)
    hist: dict = field(default_factory=dict)
    total_ms: float = 0
    maximum_ms: float = 0
    returned: int = 0
    last_at: float = 0


class DatabaseMeter:
    """One process. Time whole driver calls, including their failed and cancelled attempts.

    A new physical connection can be part of an acquisition. A seal scan is also a query.
    Timings overlap deliberately and must never be summed across operations.
    """
    def __init__(self):
        self.since = time.time()
        self.minutes: dict[int, dict[tuple[str, str], _Durations]] = {}
        self.connections = deque(maxlen=16)
        self.acquire_failures = deque(maxlen=16)
        self.dropped = 0

    async def wait(self, operation, pending):
        start = time.monotonic()
        outcome, returned = "ok", 0
        try:
            result = await pending
            if operation in ("lookback", "reconcile"):
                returned = len(result)
            return result
        except asyncio.CancelledError:
            outcome = "cancelled"
            raise
        except TimeoutError:
            outcome = "timeout"
            raise
        except Exception as exc:
            # A PostgreSQL cancellation need not have been a timeout. Keep it distinct
            # from a client deadline, a cancelled asyncio task and a busy lock.
            outcome = {"57014": "query_cancelled", "55P03": "lock_unavailable"}.get(getattr(exc, "sqlstate", None), "error")
            raise
        finally:
            try:
                self.add(operation, outcome, (time.monotonic() - start) * 1000, returned, time.time())
            except Exception:  # silent-ok: a failed reading must never mask a driver error or strand a connection
                self.dropped += 1

    def add(self, operation, outcome, ms, returned, now):
        workload = db_workload.get()
        if workload not in _WORKLOADS:
            workload = "background"
        if operation not in _DB_CALLS or outcome not in ("ok", "timeout", "error", "cancelled", "query_cancelled", "lock_unavailable"):
            self.dropped += 1
            return
        minute = int(now // 60)
        bucket = self.minutes.get(minute)
        if bucket is None:
            for old in [m for m in self.minutes if not minute - WINDOW < m <= minute]:
                del self.minutes[old]
            bucket = self.minutes[minute] = {}
        key = (workload, operation)
        row = bucket.get(key)
        if row is None:
            row = bucket[key] = _Durations()
        row.outcomes[outcome] += 1
        b = _bucket(ms)
        row.hist[b] = row.hist.get(b, 0) + 1
        row.total_ms += ms
        row.maximum_ms = max(row.maximum_ms, ms)
        row.returned += returned
        row.last_at = now
        if operation == "connect" or (operation in ("acquire", "table_acquire") and outcome != "ok"):
            recent = self.connections if operation == "connect" else self.acquire_failures
            recent.append({"at": now, "workload": workload, "call": operation, "outcome": outcome, "ms": round(ms, 2)})

    def summary(self, now=None):
        now = time.time() if now is None else now
        end = int(now // 60)
        totals = {}
        for minute, bucket in self.minutes.items():
            if not end - WINDOW < minute <= end:
                continue
            for key, row in bucket.items():
                acc = totals.setdefault(key, _Durations())
                acc.outcomes.update(row.outcomes)
                _merge(acc.hist, row.hist)
                acc.total_ms += row.total_ms
                acc.maximum_ms = max(acc.maximum_ms, row.maximum_ms)
                acc.returned += row.returned
                acc.last_at = max(acc.last_at, row.last_at)
        rows = [{"workload": workload, "call": op, "attempts": r.outcomes.total(),
                 "timeouts": r.outcomes["timeout"], "errors": r.outcomes["error"], "cancelled": r.outcomes["cancelled"],
                 "query_cancelled": r.outcomes["query_cancelled"], "lock_unavailable": r.outcomes["lock_unavailable"],
                 "p50_ms": _pct(r.hist, 50), "p95_ms": _pct(r.hist, 95), "p99_ms": _pct(r.hist, 99),
                 "max_ms": round(r.maximum_ms, 2), "total_ms": round(r.total_ms, 2), "last_at": r.last_at,
                 **({"returned_rows": r.returned} if op in ("lookback", "reconcile") else {})}
                for (workload, op), r in sorted(totals.items())]
        return {"scope": "local business database client, overlapping calls, current and preceding 14 minutes",
                "observed_at": now, "started_at": self.since, "dropped_since_start": self.dropped, "rows": rows,
                "recent_connections": list(self.connections), "recent_acquire_failures": list(self.acquire_failures)}


database = DatabaseMeter()


@asynccontextmanager
async def probe_connection(pool, *, timeout):
    """Time the existing business database probes with their own deadlines and timeout handling."""
    conn = await database.wait("acquire", pool.acquire(timeout=timeout))
    try:
        yield conn
    finally:
        await pool.release(conn)


endpoints = Meter(track_workflows=True)
modules = Meter()
outbound = Meter(client_errors_fail=True)
# SDK timings are for diagnostics only. Keep the alert collector's provider inputs unchanged.
STORAGE_KEY = "File storage SDK"
storage = Meter(client_errors_fail=True)
_TRACKED_PROVIDERS = frozenset(PROVIDERS.values()) | {STORAGE_KEY, POSTMARK_CHECK}


def provider_successes() -> dict[str, str]:
    """Process lifetime, independent of the rolling window. Never synthesize a traffic row."""
    return {key: time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime(at))
            for meter in (outbound, storage) for key, at in meter.last_success.items()}


def gateway_rows(minutes: int, now: float):
    """Preserve the original host-based alert and collector windows, including recovery counts."""
    return outbound.summary(minutes, now, aliases=_GATEWAYS)


def traffic_rows(minutes: int, now: float):
    rows = outbound.summary(minutes, now, aliases=_PRODUCTS) + storage.summary(minutes, now)
    return sorted(rows, key=lambda r: -r["requests"])


def traffic_series(key: str, now: float, minutes: int):
    meter = storage if key == STORAGE_KEY else outbound
    return meter.series(key, now, minutes=minutes, aliases=_PRODUCTS)


def install_outbound() -> None:
    """Count every outbound httpx.AsyncClient call by provider: rate, failures, latency. Wraps send once."""
    import httpx

    from core.running_costs import suppliers
    original = httpx.AsyncClient.send
    if getattr(original, "_ops_metered", False):
        return

    async def send(self, request, *args, **kwargs):
        # Some adapters measure through validation of the response, beyond HTTP status alone.
        extensions = getattr(request, "extensions", {})
        if extensions.get("ops_analytics") or extensions.get("ops_metered"):
            return await original(self, request, *args, **kwargs)
        start, status = time.monotonic(), 599  # 599: no response (timeout, refused, TLS failure)
        try:
            response = await original(self, request, *args, **kwargs)
            status = response.status_code
            return response
        finally:
            outbound.add(provider(request.url.host, request.url.path, status), status, (time.monotonic() - start) * 1000)
            suppliers.seen(request.url.host, request.url.path, status)  # paid calls, for the private cost page (#1465)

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
