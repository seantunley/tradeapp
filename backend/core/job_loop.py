"""One way to run a repeating background job (#288, #298), so none can stop without it showing.

Each pass is timed and its outcome recorded (core/ops_jobs: last attempt, last success, last error, next run),
the task is registered with the operations cockpit (routes/operations.job_health, which marks a job overdue after
twice its interval and raises an incident for a failed one), and everything the pass writes is attributed on the
audit trail to the job by name instead of a bare "system".

A failed pass is logged with its stack and the loop carries on: one bad pass never ends the job.

How long a job waits between passes

Outside economy mode every job waits its own interval. In economy mode (core/economy.py: development, where the
database is meant to suspend when idle, #314) a job that polled on a fixed interval would keep the database awake
for nothing, so each job says what kind of wait it needs:

    "shared"    routine work: wait for the shared wake-up (economy.interval). The default.
    "activity"  work that follows writes (sealing audit entries, scanning the logs): nothing to do while nothing is
                written, so wait for the shared wake-up at the latest, and run soon after something is written
                (note_activity): within ACTIVITY_SETTLE_S, while the database is still awake from that write. An alert is then never held back for hours, and an idle system stays idle.
    "always"    its own interval even in economy mode: for work that touches the database only when it has something.

A job that knows its next deadline gives `next_wait` instead (the outbox: the next retry; cover expiry: the next
cover falling due). It may return None to fall back on its schedule for that wait. If it fails, the job is shown
as failing (not as a healthy pass) and waits its own interval. `wake` cuts any wait short (a notice was just queued).

The wait actually chosen is what is recorded as the job's next run, so the cockpit's "next run" and its overdue mark
are true in both modes."""
from __future__ import annotations

import asyncio
import logging
from typing import Awaitable, Callable, Optional

from core import economy, ops_jobs, ops_telemetry

SCHEDULES = ("shared", "activity", "always")
ACTIVITY_SETTLE_S = 60.0  # in economy mode: how soon after a write a job on the "activity" schedule looks


def settle_s(every_s: float) -> float:
    """How soon after a write a job on the "activity" schedule runs. In economy mode within a minute, while the
    database is still awake from that write (Neon suspends after five idle minutes), so following the write costs
    about a minute of extra awake time, not a fresh five. Outside economy mode, the job's own interval."""
    return min(every_s, ACTIVITY_SETTLE_S) if economy.enabled() else every_s
_activity = {"count": 0}
_listeners: set = set()  # the events of jobs waiting on activity


def note_activity() -> None:
    """Something was written (an audit entry, a system log line): jobs on the "activity" schedule have work to look
    at. Called on the event loop; cheap."""
    _activity["count"] += 1
    for event in _listeners:
        event.set()


def actor_name(name: str) -> str:
    return name.replace("_", "-")


async def _wait(seconds: float, *events: Optional[asyncio.Event]) -> bool:
    """Sleep `seconds`, or until one of the events is set. True when an event ended it."""
    waiting = [asyncio.ensure_future(e.wait()) for e in events if e is not None]
    if not waiting:
        await asyncio.sleep(seconds)
        return False
    try:
        done, _ = await asyncio.wait(waiting, timeout=seconds, return_when=asyncio.FIRST_COMPLETED)
        return bool(done)
    finally:
        for w in waiting:
            w.cancel()


async def stop(tasks, ask_again_s: float = 5.0) -> None:
    """Cancel background tasks and wait until they have ended. In Python 3.11 asyncio.wait_for returns its result and
    drops a cancel that arrives in the same instant, so the loop around it carries on, and waiting for it after one
    cancel never ends (#1539). A task still running after `ask_again_s` is asked again."""
    tasks = list(tasks)
    left = {t for t in tasks if not t.done()}
    while left:
        for task in left:
            task.cancel()
        _, left = await asyncio.wait(left, timeout=ask_again_s)
        if left:
            logging.getLogger(__name__).warning("Still running, asked to stop again: %s", sorted(t.get_name() for t in left))
    await asyncio.gather(*tasks, return_exceptions=True)  # all ended: collects what they raised


async def run_tracked(name: str, every_s: float, once: Callable[[], Awaitable], log: logging.Logger, *,
                      schedule: str = "shared", next_wait: Optional[Callable[[], Awaitable[float]]] = None,
                      wake: Optional[asyncio.Event] = None, stop: Optional[asyncio.Event] = None) -> None:
    """Run `once` for as long as the server runs: every `every_s` seconds, or as `schedule`, `next_wait` and `wake`
    say (see the module docstring). A stop request ends an idle wait but lets the current pass finish."""
    import governance
    if schedule not in SCHEDULES:
        raise ValueError(f"schedule must be one of {SCHEDULES}, not {schedule!r}")
    activity = asyncio.Event() if schedule == "activity" else None
    if activity is not None:
        _listeners.add(activity)
    token = ops_telemetry.db_workload.set(name)
    stop_wait = (stop,) if stop is not None else ()
    try:
        while stop is None or not stop.is_set():
            if wake is not None:
                wake.clear()  # anything that asks for a pass from here on ends the next wait
            if activity is not None:
                activity.clear()
            seen = _activity["count"]
            ops_jobs.start(name, every_s)
            error = None
            try:
                with governance.system_actor(actor_name(name)):
                    await once()
            except Exception as exc:
                error = type(exc).__name__  # the class only: messages can carry connection strings
                log.exception("%s failed; it runs again in %s s", actor_name(name), int(every_s))
            # written to while it ran (or after a failure): look again soon; in economy mode while the database is awake
            wait = settle_s(every_s) if schedule == "activity" and error is None else every_s
            listen, chosen = None, None
            if next_wait is not None:
                try:
                    chosen = await next_wait()  # None: the job has no deadline of its own this time; its schedule decides
                except Exception as exc:
                    # Not a success: the job does not know when it is next due. It says so in the cockpit (the error
                    # is shown and raises an incident like a failed pass) and tries again after its own interval.
                    error = error or f"next run unknown: {type(exc).__name__}"
                    log.exception("%s: its next due time could not be read; it runs again in %s s", actor_name(name), int(every_s))
                    chosen = every_s
            if chosen is not None:
                wait = float(chosen)
            elif economy.enabled() and schedule == "shared":
                wait = economy.interval(every_s)  # a daily job: once a day, on a shared wake-up (#559)
            elif economy.enabled() and schedule == "activity" and _activity["count"] == seen and error is None:
                # nothing was written while this pass ran: nothing new to look at until something is
                wait, listen = economy.until_shared_wake(), activity
            ops_jobs.finish(name, wait, error=error)  # the real next run
            woke = await _wait(wait, wake, listen, *stop_wait)
            if woke and listen is not None and listen.is_set():
                # something was written: look shortly after, so a burst of writes is one pass (settle_s)
                ops_jobs.finish(name, settle_s(every_s), error=error)
                await _wait(settle_s(every_s), wake, *stop_wait)
    finally:
        ops_telemetry.db_workload.reset(token)
        if activity is not None:
            _listeners.discard(activity)


def register(name: str, task: asyncio.Task) -> None:
    from routes.operations import register_job  # late: routes import core, not the other way round
    register_job(name, task)


def start(name: str, every_s: float, once: Callable[[], Awaitable], background: set, log: logging.Logger, *,
          schedule: str = "shared", next_wait: Optional[Callable[[], Awaitable[float]]] = None,
          wake: Optional[asyncio.Event] = None) -> asyncio.Task:
    """Start the job, keep a reference to it, and register it with the operations cockpit."""
    task = asyncio.create_task(run_tracked(name, every_s, once, log, schedule=schedule, next_wait=next_wait, wake=wake),
                               name=actor_name(name))
    background.add(task)
    task.add_done_callback(background.discard)
    register(name, task)
    return task
