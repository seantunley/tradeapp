"""Process-local scheduler outcomes. Not durable job history; a restart resets readings."""
from datetime import datetime, timedelta, timezone

_readings: dict[str, dict] = {}


def _now():
    return datetime.now(timezone.utc)


def start(name):
    row = _readings.setdefault(name, {})
    row.update(last_attempt=_now().isoformat(), next_run=None, in_progress=True)


def finish(name, interval, *, error=None, backlog=None):
    now = _now()
    row = _readings.setdefault(name, {})
    row.update(last_finished=now.isoformat(), next_run=(now + timedelta(seconds=interval)).isoformat(),
               in_progress=False, last_error=error, backlog=backlog)
    if error is None:
        row["last_success"] = now.isoformat()


def reading(name):
    return dict(_readings.get(name, {}))
