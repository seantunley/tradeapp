"""Development cost controls. Never changes APP_ENV or security policy."""
import os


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
