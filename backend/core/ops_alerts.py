"""What raises an incident on the operations console, from one server's readings (routes/operations.collect), at
the critical levels in force (routes/operations_thresholds). Pure, so each rule is tested on its own.

Noise rules: a rate needs MIN_CALLS requests or calls in its window, so one failed request in a quiet minute is not
a 100% error rate; and a condition must be seen in CONFIRM readings in a row (5 seconds apart) before it opens, so a
single failed check doesn't page anyone. Once open, an incident closes as soon as its condition no longer holds,
and the same problem back within 15 minutes reopens it (core/operations_store.publish)."""
from __future__ import annotations

MIN_CALLS = 20  # requests (API) or calls (a provider) before an error rate counts
MIN_FOR_LATENCY = 5  # requests before the slowest 5% counts
CONFIRM = 2  # consecutive readings that must show a condition before it opens


def evaluate(*, db: dict, api: dict, probes: list[dict], jobs: list[dict], flows: list[dict], th: dict,
             pool_pct: float | None = None, disk_pct: float | None = None, certs: list[dict] = ()) -> list[dict]:
    from core.operations_catalogue import CATALOGUE
    out: list[dict] = []

    def add(severity: str, service: str, message: str) -> None:
        out.append({"severity": severity, "service": service, "message": message})

    crit = {k: v["crit"] for k, v in th.items()}
    if db.get("status") == "failed":
        add("P1", "database", "The database did not answer its test query within 3 seconds")
    elif db.get("latency_ms") is not None and db["latency_ms"] > crit["db_latency_ms"]:
        add("P2", "database", f"The database answered in {db['latency_ms']:g} ms (critical {crit['db_latency_ms']:g} ms)")

    n, errors, p95 = api.get("requests") or 0, api.get("errors") or 0, api.get("p95_ms")
    parts = []
    if n >= MIN_CALLS and errors / n > crit["api_error_rate"]:
        parts.append(f"{errors} of {n} requests failed (critical {crit['api_error_rate']:.0%})")
    if n >= MIN_FOR_LATENCY and p95 is not None and p95 > crit["api_p95_ms"]:
        parts.append(f"the slowest 5% took {p95:g} ms (critical {crit['api_p95_ms']:g} ms)")
    if parts:
        add("P2", "api", "In the last minute " + " and ".join(parts))

    for probe in probes:
        if probe.get("status") == "failed":
            add("P2", probe["id"], "Its configured health check failed")
    failed = [j for j in jobs if j.get("status") == "failed"]
    if failed:
        add("P2", "background_jobs", "Stopped with an error: " + ", ".join(
            f"{j['id']} ({j.get('error') or 'error'})" for j in failed))

    for service in CATALOGUE:
        names = service.get("measured_by")
        rows = [r for r in flows if names and r["key"] in names]
        calls = sum(r["requests"] for r in rows)
        failures = sum(r.get("failures", 0) for r in rows)
        if calls >= MIN_CALLS and failures / calls >= crit["provider_error_rate"]:
            who = ", ".join(f"{r['key']} {r.get('failures', 0)} of {r['requests']}" for r in rows if r.get("failures"))
            add("P2", service["id"], f"{failures} of {calls} calls failed in 5 minutes ({who}; critical "
                                     f"{crit['provider_error_rate']:.0%})")

    if pool_pct is not None and pool_pct >= crit["db_connections_pct"]:
        add("P2", "database_pool", f"This server's database connections are {pool_pct:.0f}% in use "
                                   f"(critical {crit['db_connections_pct']:g}%)")
    if disk_pct is not None and disk_pct >= crit["disk_pct"]:
        add("P2", "disk", f"The server's disk is {disk_pct:.0f}% full (critical {crit['disk_pct']:g}%)")
    expiring = [c for c in certs if c.get("days_left") is not None and c["days_left"] <= crit["cert_days"]]
    if expiring:
        add("P2", "certificates", "Certificate expiring: " + ", ".join(
            f"{c['host']} in {c['days_left']} days" for c in expiring) + f" (critical {crit['cert_days']:g} days)")
    return out


class Confirmer:
    """Lets an incident through only once its service has been seen failing in CONFIRM readings in a row."""

    def __init__(self, needed: int = CONFIRM) -> None:
        self.needed = needed
        self.streak: dict[str, int] = {}

    def confirm(self, incidents: list[dict]) -> list[dict]:
        self.streak = {i["service"]: self.streak.get(i["service"], 0) + 1 for i in incidents}
        return [i for i in incidents if self.streak[i["service"]] >= self.needed]
