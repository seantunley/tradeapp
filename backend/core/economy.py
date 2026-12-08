"""Development cost controls. Never changes APP_ENV or security policy."""
import os
import time

# In economy mode the routine background jobs share one wake-up every six hours (00:00, 06:00, 12:00 and 18:00 UTC),
# so between them nothing touches the database and Neon can suspend (after five idle minutes). Work that can't wait
# (a notice just queued, a retry or a cover falling due) wakes it on its own schedule.
SHARED_WAKE_S = 6 * 3600


def enabled() -> bool:
    raw = os.getenv("APP_ECONOMY_MODE", "false").strip().lower()
    if raw not in ("true", "false"):
        raise RuntimeError("APP_ECONOMY_MODE must be true or false")
    return raw == "true"


def pool_options() -> dict:
    # Keep maximum capacity for nested operations and startup advisory locks.
    return {"min_size": 0, "max_inactive_connection_lifetime": 60} if enabled() else {"min_size": 1}


def connection_budget(normal: float) -> float:
    """Allow a bounded Neon cold start without changing production defaults."""
    return 10.0 if enabled() else normal


def diagnostic_budget(normal: float, cold: float = 15.0) -> float:
    return cold if enabled() else normal


QUIET_WARN_S = 3600  # in economy mode, warnings raised on a timer reach the system log at most hourly


def warn_every(normal_s: float) -> float:
    """How often a repeating warning about something outside the database (refused requests) may be written to the
    system log. Each one is a database write, so in economy mode a steady trickle of refusals (bots on a public
    development address) would keep Neon from ever suspending. The counts are kept in memory either way."""
    return QUIET_WARN_S if enabled() else normal_s


def until_shared_wake(now: float | None = None) -> float:
    """Seconds to the next shared wake-up: in (0, SHARED_WAKE_S]."""
    now = time.time() if now is None else now
    return SHARED_WAKE_S - (now % SHARED_WAKE_S)


def interval(normal_s: float, now: float | None = None) -> float:
    """How long a routine job waits before its next pass: `normal_s`, or in economy mode until the shared wake-up."""
    return until_shared_wake(now) if enabled() else normal_s
