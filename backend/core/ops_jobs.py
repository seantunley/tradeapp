"""Process-local scheduler outcomes. Not durable job history; a restart resets readings."""
from datetime import datetime, timedelta, timezone

_readings: dict[str, dict] = {}


def _now():
    return datetime.now(timezone.utc)


def start(name, interval=None):
    row = _readings.setdefault(name, {})
    row.update(last_attempt=_now().isoformat(), next_run=None, in_progress=True)
    if interval is not None:
        row['interval_seconds'] = interval


def finish(name, interval, *, error=None, backlog=None):
    now = _now()
    row = _readings.setdefault(name, {})
    row.update(last_finished=now.isoformat(), next_run=(now + timedelta(seconds=interval)).isoformat(),
               in_progress=False, last_error=error, backlog=backlog, interval_seconds=interval)
    if error is None:
        row["last_success"] = now.isoformat()


def reading(name):
    return dict(_readings.get(name, {}))


def assess(row, now=None):
    """One shared health decision for service coverage, worker rows and incidents."""
    if row.get("status") == "disabled":
        return "disabled", None
    if row.get("status") == "failed":
        return "failed", row.get("error") or "TaskFailed"
    if row.get("status") != "running":
        return "unknown", None
    if row.get("last_error"):
        return "failed", row["last_error"]
    now = now or _now()
    interval = row.get("interval_seconds") or {"billing_scheduler": 900, "trash_retention": 86400}.get(row.get("id"))
    stamp = row.get("last_attempt") if row.get("in_progress") else row.get("next_run")
    if not interval or not stamp:
        return "unknown", None
    try:
        elapsed = (now - datetime.fromisoformat(stamp)).total_seconds()
    except (ValueError, TypeError):
        return "unknown", None
    # Monthly billing can legitimately take longer than its polling cadence.
    # Allow at least two hours for a running batch, but keep the existing
    # missed-next-check threshold. This is a monitoring bound, not cancellation.
    limit = 2 * interval
    if row.get("in_progress") and row.get("id") == "billing_scheduler":
        limit = max(limit, 2 * 3600)
    if elapsed > limit:
        return "failed", "RunOverdue" if row.get("in_progress") else "NextCheckOverdue"
    return ("healthy", None) if row.get("last_success") else ("unknown", None)


def service_health(jobs, now=None):
    states = [assess(j, now)[0] for j in jobs]
    if "failed" in states:
        return "failed"
    enabled = [s for s in states if s != "disabled"]
    return "healthy" if enabled and all(s == "healthy" for s in enabled) else "unknown"
