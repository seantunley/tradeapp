"""Validate the planned connection ceiling before creating pools in any application process."""
import os

from core import scale_store


def _number(name: str, value: str, minimum=1) -> int:
    raw = value.strip()
    if not raw.isascii() or not raw.isdecimal() or len(raw) > 6 or int(raw) < minimum:
        raise RuntimeError(f"{name} must be a whole number of at least {minimum}")
    return int(raw)


def validate_capacity() -> dict:
    """Count every API and dedicated process at the same configured pool ceiling, plus reserved slots."""
    processes = _number("TRADEAPP_API_PROCESSES", os.getenv("TRADEAPP_API_PROCESSES", "1"))
    workers = _number("TRADEAPP_WORKER_PROCESSES", os.getenv("TRADEAPP_WORKER_PROCESSES", "0"), 0)
    reserve = _number("TRADEAPP_DB_RESERVE", os.getenv("TRADEAPP_DB_RESERVE", "5"))
    pool = _number("DB_POOL_SIZE", os.getenv("DB_POOL_SIZE", "10"), 2)
    allocation = os.getenv("TRADEAPP_DB_BUDGET", "")
    budget = _number("TRADEAPP_DB_BUDGET", allocation) if allocation else None
    mode = os.getenv("TRADEAPP_NOTIFY_MODE", "embedded")
    market = os.getenv("MARKET_QUEUE_ENABLED", "0")
    snapshots = os.getenv("MARKET_LOCAL_READS", "0")
    if snapshots not in ("0", "1") or (snapshots == "1" and market != "1"):
        raise RuntimeError("MARKET_LOCAL_READS must be 0 or 1 and requires shared market dispatch when enabled")
    if market not in ("0", "1") or mode not in ("embedded", "external"):
        raise RuntimeError("Check MARKET_QUEUE_ENABLED (0 or 1) and TRADEAPP_NOTIFY_MODE (embedded or external)")
    if processes > 1 or market == "1" or scale_store.enabled() or os.getenv("TRADEAPP_SCALE_NAMESPACE"):
        if not scale_store.enabled():
            raise RuntimeError("Shared coordination requires TRADEAPP_SCALE_REDIS_URL")
        scale_store.key("config")
    flag = os.getenv("LIVE_LISTINGS_ENABLED", "").strip().lower()
    sites = flag in ("1", "true", "yes") if flag else os.getenv("APP_ENV", "production").strip().lower() != "production"
    if processes > 1 and market != "1" and sites:
        raise RuntimeError("Enable shared market dispatch before adding API processes")
    if workers < int(mode == "external") + int(market == "1"):
        raise RuntimeError("Include both dedicated services in TRADEAPP_WORKER_PROCESSES when enabled")
    if (processes + workers > 1) and budget is None:
        raise RuntimeError("Set TRADEAPP_DB_BUDGET for the whole deployment")
    total = (processes + workers) * pool + reserve
    if budget is not None and total > budget:
        raise RuntimeError(f"Planned database demand ({total}) exceeds the connection budget ({budget})")
    schedules = os.getenv("TRADEAPP_SCHEDULES", "owner" if processes == 1 else "")
    if schedules not in ("owner", "replica") or (processes == 1 and schedules != "owner"):
        raise RuntimeError("Set TRADEAPP_SCHEDULES to owner on one API and replica on the remaining APIs")
    if processes > 1 and mode != "external":
        raise RuntimeError("Use external notification delivery with multiple APIs")
    return {"api_processes": processes, "worker_processes": workers, "pool_size": pool, "reserved": reserve,
            "schedules": schedules,
            "planned": total, "budget": budget, "shared": scale_store.enabled(), "notifications": mode,
            "market_queue": market == "1", "market_local_reads": snapshots == "1"}
