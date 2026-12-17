"""Dedicated notification delivery process. Run with python -m notification_worker.

Set TRADEAPP_NOTIFY_MODE=external on this process and on the API. Both roles
use the existing transactional outbox and its leases. No web server or business
schedulers are started here. Allow the current send to finish before hard stop.
"""
from __future__ import annotations

import asyncio
import os
import signal


def register_senders() -> None:
    # These modules normally register their handlers during web route imports.
    from core import business_events, notify_outbox, outside_sales, saved_searches, weekly_summary  # noqa: F401
    from notifications import dispatch
    from services import tu_valuation  # noqa: F401

    required = {"push", "email", "reward_award", outside_sales.CHANNEL, business_events.OWED_CHANNEL,
                "saved_search_scan", "search_push", "search_email", "search_whatsapp",
                "weekly_push", "weekly_email", dispatch.CHANNEL}
    if not required.issubset(notify_outbox.SENDERS) or dispatch.CHANNEL not in notify_outbox.ON_DEAD:
        raise RuntimeError("Notification worker has incomplete channel registration")


async def main() -> None:
    from core import config
    from core.capacity import validate_capacity
    from core.keyrings import validate_keys

    validate_capacity()
    validate_keys()

    from core import kill_switches, notify_outbox, scale_store, standby
    from core.db import client, db

    if notify_outbox.embedded() or standby.enabled():
        raise RuntimeError("Notification worker requires external delivery on a writable deployment")
    if config._HOSTED and (not config.IS_PRODUCTION or not db._runtime_only or os.getenv("AUDIT_GUARD_REQUIRED") != "true"):
        raise RuntimeError("Hosted delivery needs production settings, restricted runtime mode and audit guards")

    import governance

    register_senders()
    stop = asyncio.Event()
    loop = asyncio.get_running_loop()
    for sig in (signal.SIGINT, signal.SIGTERM):
        loop.add_signal_handler(sig, stop.set)
    tasks = []
    try:
        with governance.system_actor("notify-outbox"):
            tasks = await governance.start(db)
            tasks = list(tasks)
            if scale_store.enabled():
                tasks.append(asyncio.create_task(scale_store.heartbeat("notifications")))
            await kill_switches.load(db)
            await notify_outbox.run_forever(stop=stop)
    finally:
        try:
            await governance.flush()
        finally:
            for task in tasks:
                task.cancel()
            await asyncio.gather(*tasks, return_exceptions=True)
            try:
                await scale_store.close()
            finally:
                await client._pool.close()


if __name__ == "__main__":
    asyncio.run(main())
