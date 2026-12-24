"""What raises an incident on the operations console, and what confirms one has cleared, from one server's readings
(routes/operations.collect) at the critical levels in force (routes/operations_thresholds). Pure, so each rule is
tested on its own.

evaluate() returns two things: the failing conditions, and the services positively seen to be fine (enough fresh
data, inside their limits). A service with no data, or too little, is in neither: unknown is never recovery. Each
finding names the reading it came from (`observation`), so a figure that repeats (the API's last complete minute is
read twelve times) counts once.

Evidence then asks for CONFIRM distinct readings in a row, both to open (a single failed check pages nobody) and to
close (a single good reading after an outage isn't recovery). A rate needs MIN_CALLS requests or calls, or
MIN_FAILURES failures, so one failed request in a quiet minute isn't a 100% error rate but 19 of 19 is an outage.
A supplier with few calls never has MIN_TO_CLEAR of them in one block, so its good calls are added up over as many
blocks as it takes (good_calls); one failed call starts the count again."""
from __future__ import annotations

import time
from core.ops_jobs import JOB_PREFIX, assess

MIN_CALLS = 20  # requests (API) or calls (a provider) before an error rate counts on its own
MIN_FAILURES = 5  # ...or this many failures, however few the calls
MIN_FOR_LATENCY = 5  # requests before the slowest 5% counts
MIN_TO_CLEAR = 5  # requests or calls that must have succeeded before a rate is seen as fine
CONFIRM = 2  # distinct consecutive readings that must agree before an incident opens or closes
CERT_FRESH = 2 * 3600  # seconds a certificate reading stays usable
EVIDENCE_FRESH = 900  # seconds after which an unrepeated reading no longer counts towards opening or closing
FRESH_FOR = {"certificates": CERT_FRESH, **{
    "backup_" + k: 1800 for k in ("db", "ops", "billing", "redis", "web", "web_verify", "points")
}, "backup_preflight": 21900, "backup_kit": 7200, "backup_spend": 46800, "backup_storage": 46800, "backup_journal": 7200}  # measures read less often than every few minutes keep evidence longer


def api_problems(api: dict, crit: dict) -> list[str]:
    """What is wrong with one minute of API requests at the critical levels, worded; empty when nothing is."""
    n, errors, p95 = api.get("requests") or 0, api.get("errors") or 0, api.get("p95_ms")
    parts = []
    if (n >= MIN_CALLS or errors >= MIN_FAILURES) and n and errors / n > crit["api_error_rate"]:
        parts.append(f"{errors} of {n} requests failed (critical {crit['api_error_rate']:.0%})")
    if n >= MIN_FOR_LATENCY and p95 is not None and p95 > crit["api_p95_ms"] and not api.get("isolated_slow"):
        route = api.get('slowest_route')
        context = (f"; highest route p95: {route['key']} ({route['p95_ms']:g} ms, {route['requests']} requests)" if route else '')
        parts.append(f"the slowest 5% of {n} requests took {p95:g} ms (critical {crit['api_p95_ms']:g} ms){context}")
    return parts


def evaluate(*, db: dict, api: dict, probes: list[dict], jobs: list[dict], flows: list[dict], th: dict,
             pool_pct: float | None = None, disk_pct: float | None = None, certs: list[dict] = (),
             cert_hosts: list[str] = (), reading: str | None = None,
             minute: str | None = None) -> tuple[list[dict], dict[str, str]]:
    """(incidents, clear): incidents carry severity, service, message and observation; clear maps each service
    positively seen to be fine to the observation that showed it. `reading`: this collection (for figures read
    fresh every time: jobs, pool, disk); `minute`: the current minute (for providers' rolling 5-minute counts)."""
    reading = reading or str(time.monotonic())
    minute = minute or str(int(time.time() // 60))
    out: list[dict] = []
    clear: dict[str, str] = {}

    def add(severity: str, service: str, message: str, observation: str) -> None:
        out.append({"severity": severity, "service": service, "message": message, "observation": observation})

    crit = {k: v["crit"] for k, v in th.items()}
    probe_obs = str(db.get("observed_at") or reading)
    if db.get("status") == "failed":
        add("P1", "database", f"The database did not answer its test query (deadline {db.get('probe_timeout_seconds', 3):g} seconds)", probe_obs)
    elif db.get("latency_ms") is not None and db["latency_ms"] > crit["db_latency_ms"]:
        add("P2", "database", f"The database answered in {db['latency_ms']:g} ms (critical {crit['db_latency_ms']:g} ms)",
            probe_obs)
    elif db.get("latency_ms") is not None:
        clear["database"] = probe_obs

    tls = db.get('tls') or {}
    if tls.get('status') == 'fail':
        add('P1', 'database_tls', tls['detail'], probe_obs)
    elif tls.get('status') in ('ok', 'not_required'):
        # A measured policy exemption makes the old violation inapplicable;
        # an unknown reading still cannot close an incident.
        clear['database_tls'] = probe_obs

    n, errors, p95 = api.get("requests") or 0, api.get("errors") or 0, api.get("p95_ms")
    api_obs = str(api.get("minute") or minute)
    parts = api_problems(api, crit)
    if parts:
        add("P2", "api", "In the last minute " + " and ".join(parts), api_obs)
    elif (n >= MIN_TO_CLEAR and errors / n <= crit["api_error_rate"]
          and (p95 is None or p95 <= crit["api_p95_ms"])):  # enough requests, and both the rate and speed fine
        clear["api"] = api_obs

    for probe in probes:
        obs = str(probe.get("checked_at") or reading)
        if probe.get("status") == "failed":
            reason = probe["source"] if probe.get("recovery") else "Its configured health check failed"
            add("P2", probe["id"], reason, obs)
        elif probe.get("status") == "healthy":
            clear[probe["id"]] = obs
    # Service coverage still considers all tasks. Incident evidence belongs to one job.
    for job in jobs:
        status, reason = assess(job)
        key = JOB_PREFIX + job["id"]
        if status == "failed":
            add("P2", key, f"{job['id']} ({reason})", reading)
        elif status == "healthy":
            clear[key] = reading

    # Each provider on its own: a busy healthy one can't hide another that is down.
    for row in flows:
        calls, failures, service = row["requests"], row.get("failures", 0), "provider:" + row["key"]
        if (calls >= MIN_CALLS or failures >= MIN_FAILURES) and failures / calls >= crit["provider_error_rate"]:
            add("P2", service, f"{row['key']}: {failures} of {calls} calls failed in 5 minutes (critical "
                               f"{crit['provider_error_rate']:.0%})", minute)
        elif calls - failures >= MIN_TO_CLEAR and failures / calls < crit["provider_error_rate"]:
            clear[service] = minute

    if pool_pct is not None:  # read with the database check, so it is that check's reading
        if pool_pct >= crit["db_connections_pct"]:
            add("P2", "database_pool", f"This server's database connections are {pool_pct:.0f}% in use "
                                       f"(critical {crit['db_connections_pct']:g}%)", probe_obs)
        else:
            clear["database_pool"] = probe_obs
    if disk_pct is not None:
        if disk_pct >= crit["disk_pct"]:
            add("P2", "disk", f"The server's disk is {disk_pct:.0f}% full (critical {crit['disk_pct']:g}%)", reading)
        else:
            clear["disk"] = reading

    # Each configured host on its own: all must have a fresh valid reading before certificates count as fine; a
    # host never read, or read too long ago, is unknown.
    fresh = [c for c in certs if c.get("read_at") is not None and time.time() - c["read_at"] <= CERT_FRESH]
    invalid = [c for c in fresh if c.get("status") == "fail" and c.get("days_left") is None]
    expiring = [c for c in fresh if c.get("days_left") is not None and c["days_left"] <= crit["cert_days"]]
    cert_obs = "|".join(sorted(str(c.get("checked_at")) for c in fresh))
    valid_hosts = {c["host"] for c in fresh if c.get("days_left") is not None}
    if invalid:
        add("P1", "certificates", "Certificate failed validation: " + ", ".join(
            f"{c['host']} ({c.get('detail')})" for c in invalid), cert_obs)
    elif expiring:
        add("P2", "certificates", "Certificate expiring: " + ", ".join(
            f"{c['host']} in {c['days_left']} days" for c in expiring) + f" (critical {crit['cert_days']:g} days)",
            cert_obs)
    elif cert_hosts and set(cert_hosts) <= valid_hosts:
        clear["certificates"] = cert_obs
    return out, clear


def good_calls(flows: list[dict], minute: str) -> dict[str, tuple[str, int]]:
    """{service: (the block, its calls that worked)} for each supplier called in this block; 0 when any call failed."""
    return {"provider:" + row["key"]: (minute, 0 if row.get("failures", 0) else row["requests"])
            for row in flows if row["requests"]}


class Evidence:
    """Opens an incident only after CONFIRM distinct failing readings in a row, and confirms it cleared only after
    CONFIRM distinct good readings in a row. A reading seen again (the same observation) doesn't count twice; a
    service with no reading keeps its count except for jobs and frontend recovery checks."""

    def __init__(self, needed: int = CONFIRM) -> None:
        self.needed = needed
        self.state: dict[str, tuple[str, str, int, float]] = {}  # service: (kind, last observation, count, when)
        self.good: dict[str, tuple[str, int, int]] = {}  # supplier: (last block, blocks and good calls since a failure)

    def _recovered(self, calls: dict[str, tuple[str, int]]) -> list[str]:
        """Suppliers with MIN_TO_CLEAR good calls and none failed, over at least `needed` blocks, however far apart."""
        out = []
        for service, (block, worked) in calls.items():
            last, blocks, total = self.good.get(service, ("", 0, 0))
            if not worked:
                blocks = total = 0
            elif block != last:
                blocks, total = blocks + 1, total + worked
            self.good[service] = (block, blocks, total)
            if worked and blocks >= self.needed and total >= MIN_TO_CLEAR:
                out.append(service)
        return out

    def _see(self, service: str, kind: str, observation: str, now: float | None = None) -> int:
        now = time.monotonic() if now is None else now
        was_kind, last, count, when = self.state.get(service, ("", "", 0, now))
        expired = now - when > FRESH_FOR.get(service, EVIDENCE_FRESH)
        if was_kind == kind and observation == last:  # the same reading again: not new evidence, nor a fresher one
            return 0 if expired else count
        count = 1 if was_kind != kind or expired else count + 1  # changed, or too long since the last: start again
        self.state[service] = (kind, observation, count, now)
        return count

    def update(self, incidents: list[dict], clear: dict[str, str],
               calls: dict[str, tuple[str, int]] | None = None) -> tuple[list[dict], list[str]]:
        """(the incidents confirmed open, the services confirmed clear). `calls`: good_calls of this reading."""
        # Unknown or in-progress work cannot bridge two good samples.
        observed = clear.keys() | {i["service"] for i in incidents}
        for key in list(self.state):
            if (key.startswith(JOB_PREFIX) or key in ("backup_web", "backup_web_verify")) and key not in observed:
                del self.state[key]
        confirmed = [i for i in incidents if self._see(i["service"], "failing", i["observation"]) >= self.needed]
        cleared = [s for s, obs in clear.items() if self._see(s, "clear", obs) >= self.needed]
        return confirmed, cleared + [s for s in self._recovered(calls or {}) if s not in cleared]
