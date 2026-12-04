"""One way to run a repeating background job (#288, #298), so none can stop without it showing.

Each pass is timed and its outcome recorded (core/ops_jobs: last attempt, last success, last error, next run),
the task is registered with the operations cockpit (routes/operations.job_health, which marks a job overdue after
twice its interval and raises an incident for a failed one), and everything the pass writes is attributed on the
audit trail to the job by name instead of a bare "system".

A failed pass is logged with its stack and the loop carries on: one bad pass never ends the job."""
from __future__ import annotations

import asyncio
import logging
from typing import Awaitable, Callable

from core import ops_jobs


def actor_name(name: str) -> str:
    return name.replace("_", "-")


async def run_tracked(name: str, every_s: float, once: Callable[[], Awaitable], log: logging.Logger) -> None:
    """Run `once` every `every_s` seconds for as long as the server runs."""
    import governance
    while True:
        ops_jobs.start(name, every_s)
        error = None
        try:
            with governance.system_actor(actor_name(name)):
                await once()
        except Exception as exc:
            error = type(exc).__name__  # the class only: messages can carry connection strings
            log.exception("%s failed; it runs again in %s s", actor_name(name), int(every_s))
        ops_jobs.finish(name, every_s, error=error)
        await asyncio.sleep(every_s)


def register(name: str, task: asyncio.Task) -> None:
    from routes.operations import register_job  # late: routes import core, not the other way round
    register_job(name, task)


def start(name: str, every_s: float, once: Callable[[], Awaitable], background: set, log: logging.Logger) -> asyncio.Task:
    """Start the job, keep a reference to it, and register it with the operations cockpit."""
    task = asyncio.create_task(run_tracked(name, every_s, once, log), name=actor_name(name))
    background.add(task)
    task.add_done_callback(background.discard)
    register(name, task)
    return task
