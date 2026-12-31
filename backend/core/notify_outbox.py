"""Durable notices to dealers (#231, review of #213): a notice is written to `notify_outbox` in the same transaction as
the change it reports, then delivered by a worker, so a crash between the two can't lose it.

- **One row per event:** the row id is the event's own key ("cover-accepted:<cover>:<deal version>"). Enqueueing the
  same key again is a no-op, through a savepoint, so the caller's transaction carries on.
- **At least once:** the worker claims a due row with a lease (compare-and-set on its token, the lease timed from the
  claim itself), sends it with no transaction open and within SEND_TIMEOUT_S (well inside the lease, so a slow send
  can't overlap a second worker's), and marks it sent under the same token. A failure backs off (30 s doubling, at
  most an hour); after MAX_ATTEMPTS the row is marked dead and kept, never dropped, and SUPPORT_EMAIL is emailed once with its
  key and last error (_tell_support, #241); no admin screen lists dead rows.
  Delivery is at least once, not exactly once: a worker that dies after a provider accepted a message but before
  marking the row sent sends it again when the lease runs out, and a push that times out may already have reached
  the provider and is still retried (push providers take no idempotency key). An email sender marks the point where
  the provider may have its message (may_have_sent, #1297): a timeout or unexpected error after it holds the row as
  failed ("held: ..."), so an email is never sent twice by a retry. A provider that refuses a notice for
  good (Failed) marks the row `failed`: kept for the console, not retried, never counted as delivered.
- **Channels** are registered by name (push and email here; the saved-search channels in core.saved_searches), each
  `async (to, payload) -> bool`. A sender returns False or raises to retry, or raises Retry to retry with a narrower
  payload (push: only the devices that failed, so the others aren't told twice). Nothing to send to (no device, the
  provider not configured) counts as done.
"""
from __future__ import annotations

import asyncio
import contextvars
import logging
import os
import uuid
from datetime import datetime, timedelta, timezone
from typing import Awaitable, Callable, Optional

from pymongo.errors import DuplicateKeyError

import docstore
from core.db import db

logger = logging.getLogger(__name__)
COLL = "notify_outbox"
BATCH, LEASE_S, SEND_TIMEOUT_S, MAX_ATTEMPTS, EVERY_S = 20, 120, 30, 10, 15
_PUSH_CHANNELS = frozenset({"push", "search_push", "weekly_push", "helpdesk_push"})
Sender = Callable[[object, dict], Awaitable[bool]]
SENDERS: dict[str, Sender] = {}
# Told once when a row of that channel is given up on (marked dead), so a channel that keeps its own record of the
# message (the notification delivery log, #1038) can close it too: `async (row, error) -> None`. The row carries the
# count the last try ended on.
ON_DEAD: dict[str, Callable[[dict, str], Awaitable[None]]] = {}
_BACKGROUND: set = set()
_ATTEMPT: contextvars.ContextVar[int] = contextvars.ContextVar("notify_outbox_attempt", default=0)
# One dict per try, shared with the send task wait_for starts (it copies the context, not the dict).
_SENDING: contextvars.ContextVar[Optional[dict]] = contextvars.ContextVar("notify_outbox_sending", default=None)


def may_have_sent() -> None:
    """Inside a sender, just before a provider may take the message. From then on the worker deadline or an
    unexpected error holds the row as failed ("held: ..."), never retried, so a message that may have gone isn't sent
    twice. Email senders call it (notifications.dispatch); push doesn't, its retries are by design (module note)."""
    state = _SENDING.get()
    if state is not None:
        state["started"] = True


def attempt() -> int:
    """Inside a sender: this try's attempt number, as the outbox counts it (1 for the first). 0 outside the worker.
    The outbox's count is the only one; a channel that records attempts copies it rather than keeping its own."""
    return _ATTEMPT.get()


class Retry(Exception):
    """Try again later, optionally with this payload instead (e.g. only the devices that failed)."""
    def __init__(self, reason: str, payload: Optional[dict] = None):
        super().__init__(reason)
        self.payload = payload


class Failed(Exception):
    """The provider refused the notice for good: record it, don't retry it."""


class Defer(Exception):
    """Not now, and not a failure (its module is switched off, #440): kept pending, looked at again after `seconds`,
    and no attempt is counted, so a pause never runs a notice out of attempts."""
    def __init__(self, reason: str, seconds: int = 3600):
        super().__init__(reason)
        self.seconds = seconds


def _now() -> datetime:
    return datetime.now(timezone.utc)


async def enqueue(key: str, channel: str, to, payload: dict) -> bool:
    """Queue one notice. Call inside the transaction that makes the change. False if `key` was already queued."""
    # The key is the row's primary key too: only _id is unique in the store, so that is what refuses a second copy.
    doc = {"_id": key, "id": key, "channel": channel, "to": to, "payload": payload, "status": "pending", "attempts": 0,
           "next_at": _now().isoformat(), "lease_token": None, "lease_until": None, "created_at": _now().isoformat()}
    from core import aws_development
    if aws_development.active():
        doc["aws_development_notice"] = True
    try:
        async with docstore.transaction(db):  # a savepoint inside the caller's transaction
            await db[COLL].insert_one(doc, join_transaction=True)
            if channel == "push":  # the alert centre keeps it whatever the dealer's switches say (#449)
                from core import alerts
                await alerts.record(to or [], payload, key, joined=True)
        docstore.after_commit(_nudge)  # the worker wakes once the caller's change (and this row) is committed
        return True
    except DuplicateKeyError:
        return False


async def _push(to, payload: dict) -> bool:
    import push_direct
    from core.notifications import filter_recipients_by_pref
    users = list(to or [])
    if payload.get("type") == "helpdesk":
        from core.helpdesk import push_allowed
        if not await push_allowed(users, payload.get("ticket_id")):
            return True
    if payload.get("pref"):
        users = await filter_recipients_by_pref(users, payload["pref"])
    if not users:
        return True
    if payload.get("ownership_cover_submission"):
        from services.ownership_notifications import still_covering
        users = [u for u in users if await still_covering(
            db, payload["ownership_cover_submission"], u, payload.get("dealership_id"))]
        if not users:
            return True
    data = {k: v for k, v in payload.items() if k not in ("pref", "tokens", "ownership_cover_submission")}
    result = await push_direct.send(db, users, data, tokens=payload.get("tokens"))
    if result and result.get("retry"):
        raise Retry(f"{len(result['retry'])} device(s) to try again", {**payload, "tokens": result["retry"]})
    if result and result.get("refused") and not result.get("delivered"):
        raise Failed(f"refused by the provider on {result['refused']} device(s)")
    return True


async def _email(to, payload: dict) -> bool:
    from core.util import send_email
    return await send_email(to=str(to), subject=payload["subject"], html=payload["html"], queued=True)


async def _helpdesk_email(to, payload: dict) -> bool:
    from core.helpdesk import send_notice
    return await send_notice(to, payload)


async def _helpdesk_push(to, payload: dict) -> bool:
    """To support staff (#1562). A channel of its own: "push" also keeps an alert, and staff have the queue instead."""
    from core.helpdesk import still_staff
    return await _push(await still_staff(to), payload)


SENDERS.update(push=_push, email=_email, helpdesk_email=_helpdesk_email, helpdesk_push=_helpdesk_push)


async def _deliver(row: dict, token: str) -> bool:
    """Send one claimed row and record the result under its lease token. True if it was sent."""
    ok, error, payload, refused = False, None, None, False
    attempts = int(row.get("attempts") or 0) + 1  # the claim counted this try; `row` was read before the claim
    marker = _ATTEMPT.set(attempts)  # copied into the send task that wait_for starts
    sending = {"started": False}
    sending_marker = _SENDING.set(sending)
    try:
        sender = SENDERS.get(row["channel"])
        if sender is None:
            raise RuntimeError(f"no sender for channel {row['channel']!r}")
        ok = bool(await asyncio.wait_for(sender(row["to"], row["payload"]), SEND_TIMEOUT_S))
    except Defer as d:  # the claim counted an attempt: given back, and the row waits
        await db[COLL].update_one({"id": row["id"], "lease_token": token}, {
            "$set": {"next_at": (_now() + timedelta(seconds=d.seconds)).isoformat(), "lease_until": None,
                     "last_error": f"deferred: {d}"},
            "$inc": {"attempts": -1}})
        return False
    except Retry as r:
        error, payload = str(r), r.payload
    except Failed as f:
        error, refused = str(f), True
    except Exception as e:  # noqa: BLE001 - any failure (a timeout too) is retried  # silent-ok: the error is kept on the outbox row; giving up is logged and e-mailed
        if sending["started"]:  # the provider may have it (may_have_sent): held, never sent twice
            error, refused = f"held: {type(e).__name__}", True
        else:
            error = f"{type(e).__name__}: {e}"[:300]
    finally:
        _SENDING.reset(sending_marker)
        _ATTEMPT.reset(marker)
    if ok:
        update = {"status": "sent", "sent_at": _now().isoformat(), "lease_until": None}
    elif refused:
        update = {"status": "failed", "failed_at": _now().isoformat(), "lease_until": None, "last_error": error}
        logger.error("notify_outbox: %s refused: %s", row["id"], error)
    elif attempts >= MAX_ATTEMPTS:
        update = {"status": "dead", "dead_at": _now().isoformat(), "lease_until": None, "last_error": error or "sender said no"}
        logger.error("notify_outbox: %s dead after %d attempts: %s", row["id"], attempts, error)
    else:
        wait = min(30 * 2 ** (attempts - 1), 3600)
        update = {"next_at": (_now() + timedelta(seconds=wait)).isoformat(), "lease_until": None,
                  "last_error": error or "sender said no"}
        if payload is not None:
            update["payload"] = payload
    res = await db[COLL].update_one({"id": row["id"], "lease_token": token}, {"$set": update})
    if update.get("status") == "dead" and res.modified_count:  # once: only the worker holding the lease gets here
        hook = ON_DEAD.get(row["channel"])
        if hook is not None:
            try:
                await hook({**row, "attempts": attempts}, update["last_error"])  # the count this try ended on
            except Exception:  # noqa: BLE001 - the row is already dead; support is told below either way  # silent-ok: logged with its traceback here
                logger.exception("notify_outbox: closing the channel's record of %s failed", row["id"])
        await _tell_support(row["id"], update["last_error"])
    return ok


async def _tell_support(key: str, error: str) -> None:
    """A notice given up on: email support its key and the last error (never its contents, which can hold personal
    details). Sent directly, not through the outbox, so a failure here can't queue another notice; it is only logged."""
    import html
    from core.config import SUPPORT_EMAIL
    from core.util import send_email
    try:
        sent = await asyncio.wait_for(send_email(
            to=SUPPORT_EMAIL, subject=f"TradeApp notice not delivered: {key}",
            html=f"<p>TradeApp gave up on a notice after {MAX_ATTEMPTS} attempts.</p>"
                 f"<p><b>Key:</b> {html.escape(key)}<br><b>Last error:</b> {html.escape(error)}</p>"
                 "<p>The notice is kept in notify_outbox with status \"dead\".</p>"), SEND_TIMEOUT_S)
    except Exception:  # noqa: BLE001 - logged below; the row is already recorded as dead  # silent-ok: logged just below when the notice wasn't sent
        sent = False
    if not sent:
        logger.error("notify_outbox: support could not be told that %s is dead", key)


async def _send_rows(due: list[dict], stop: Optional[asyncio.Event]) -> int:
    """Claim only when ready to send, in the order the due query returned."""
    sent = 0
    for row in due:
        if stop is not None and stop.is_set():
            break  # let the current lease finish on shutdown and claim no more
        token = uuid.uuid4().hex
        claim = await db[COLL].update_one(  # the lease runs from this claim, not from when the batch was read
            {"id": row["id"], "status": "pending", "lease_token": row.get("lease_token")},
            {"$set": {"lease_token": token, "lease_until": (_now() + timedelta(seconds=LEASE_S)).isoformat()},
             "$inc": {"attempts": 1}})
        if claim.modified_count and await _deliver(row, token):
            sent += 1
    return sent


async def drain(limit: int = BATCH, *, stop: Optional[asyncio.Event] = None) -> int:
    """Send what is due; returns how many were sent."""
    now = _now().isoformat()
    from core import aws_development
    due = await db[COLL].find(
        {**aws_development.queued(), "status": "pending", "next_at": {"$lte": now}, "$or": [{"lease_until": None}, {"lease_until": {"$lt": now}}]},
        {"_id": 0},
    ).sort("next_at", 1).limit(limit).to_list(limit)
    # A slow email must not hold a push in the same batch. Split only the registered
    # worker's pass, never the fallback kicks or reads sharing a transaction.
    pushes, others = [], []
    for row in due:
        (pushes if row.get("channel") in _PUSH_CHANNELS else others).append(row)
    if pushes and others and _wake is not None and docstore._TX_CONN.get() is None:
        # A storage failure must not abandon a sibling already delivering under lease.
        results = await asyncio.gather(_send_rows(pushes, stop), _send_rows(others, stop), return_exceptions=True)
        for result in results:
            if isinstance(result, BaseException):
                raise result
        sent = sum(results)
    else:
        sent = await _send_rows(due, stop)
    if limit > 0 and len(due) == limit:
        # A full batch may have a backlog. Ask the worker to check again without its idle wait.
        _nudge()
    return sent


def embedded() -> bool:
    """External delivery uses the same durable rows, with no local fallback sender."""
    mode = os.environ.get("TRADEAPP_NOTIFY_MODE", "embedded").strip().lower()
    if mode not in ("embedded", "external"):
        raise RuntimeError("TRADEAPP_NOTIFY_MODE must be embedded or external")
    return mode == "embedded"


def kick() -> None:
    """Deliver soon after a commit, without waiting for the next sweep (best effort; the sweep is the guarantee)."""
    if not embedded():
        return
    if _wake is not None:
        # Coalesce a burst of commits. The registered worker clears this event *before* each
        # pass, so even a notice committed during delivery will trigger another pass.
        _nudge()
        return
    try:
        task = asyncio.get_running_loop().create_task(drain())
    except RuntimeError:
        return
    _BACKGROUND.add(task)
    task.add_done_callback(_BACKGROUND.discard)


_wake: Optional[asyncio.Event] = None


def _nudge() -> None:
    """A notice was queued: the worker drains now instead of at its next sweep."""
    if _wake is not None:
        _wake.set()


async def _next_wait() -> float:
    """How long the worker sleeps: EVERY_S, or in economy mode until the earliest pending notice is due (a retry's
    back-off), else the shared wake-up. An idle outbox then never touches the database, so Neon can suspend; a new
    notice wakes the worker itself (_nudge)."""
    from core import economy
    if not economy.enabled():
        return EVERY_S
    wait = economy.until_shared_wake()
    from core import aws_development
    first = await db[COLL].find({**aws_development.queued(), "status": "pending"}, {"_id": 0, "next_at": 1}).sort("next_at", 1).limit(1).to_list(1)
    if first:
        due = (datetime.fromisoformat(first[0]["next_at"]) - _now()).total_seconds()
        wait = min(wait, max(EVERY_S, due))  # a backlog or a leased send: keep sweeping while there is work
    return wait


async def run_forever(*, stop: Optional[asyncio.Event] = None) -> None:
    """The API starts the embedded worker. A separate process supplies its own stop signal."""
    global _wake
    from core import job_loop
    _wake = asyncio.Event()  # a notice queued while a pass runs, or after it, wakes the next wait (_nudge)
    # A tracked job: a failed pass is logged and the worker lives on. The wait is _next_wait's answer.
    try:
        if stop is None:
            await job_loop.run_tracked("notify_outbox", EVERY_S, drain, logger, next_wait=_next_wait, wake=_wake)
        else:
            # API commits cannot nudge another process. Keep polling even on an idle system.
            await job_loop.run_tracked("notify_outbox", EVERY_S, lambda: drain(stop=stop), logger,
                                       schedule="always", wake=_wake, stop=stop)
    finally:
        _wake = None
