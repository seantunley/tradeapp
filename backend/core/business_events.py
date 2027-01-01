"""Named business events on the audit trail (#282).

Every database change is already recorded as `<collection>.<insert|update|delete>` with the changed fields. That
is complete, but nobody can report on "every cover that was reduced" from raw field changes. A named event says
what happened in one plain line, with the record, the dealership and the few values that matter.

`emit` writes the event with governance.record: inside a docstore.transaction() it commits with the change or
not at all; outside one it never raises (a failed write is kept in memory and written again, #286).

That second kind is best effort: a named line could be lost if the server stopped before the retry. Since #326 only
events that name no change are written that way (NO_CHANGE_TO_COMMIT_WITH: sign-outs, reports, exports, views).

Every event that names a change is in SAME_TRANSACTION and is guaranteed: it is emitted inside the transaction that
makes the change (`async with business_events.change():`, or a block that opens one, such as tenancy.write_guard),
with the audit table opened first, so the event is written on the change's own connection and both commit or neither
does. This is enforced when the code runs, not only by reading it: `emit` raises for one of these events outside a
transaction, or where the event could only be written after the commit, and that rolls the change back. A test also
reads every call site.

EVENTS is the whole list: the admin screen's filter is built from it (GET /api/admin/audit/events), and a test
fails if code emits a name that isn't here."""
from __future__ import annotations

import asyncio
import contextlib
import hashlib
import json
import logging
import re
import time
from collections import OrderedDict
from typing import Optional

import docstore

from core.db import db

logger = logging.getLogger(__name__)

# name -> (group, what it means). Groups order the admin filter.
EVENTS: dict[str, tuple[str, str]] = {
    "ava.settings": ("Ava", "An operator changed an Ava feature for all dealerships"),
    "cover.cancelled": ("Covers", "A vehicle condition change cancelled a standing cover"),
    "cover.placed": ("Covers", "An agent placed a cover on a car"),
    "cover.raised": ("Covers", "An agent raised their cover"),
    "cover.reduced": ("Covers", "An agent reduced their cover"),
    "cover.renewed": ("Covers", "An agent renewed or re-saved a cover at the same price"),
    "cover.accepted": ("Covers", "The owner sold the car to this cover's dealer"),
    "cover.declined": ("Covers", "An agent declined to cover a car"),
    "submission.created": ("Submissions", "A dealer submitted a car"),
    "submission.resubmitted": ("Submissions", "A dealer withdrew a car, edited it and submitted it again"),
    "submission.vin_mismatch": ("Submissions", "A car was submitted although its VIN points to another make, model or year"),
    "submission.deleted": ("Submissions", "An admin moved a submission to the trash"),
    "submission.deal_recorded": ("Submissions", "The owner recorded the car's outcome"),
    "submission.condition_updated": ("Submissions", "The submitting dealership updated condition or reconditioning"),
    "stock.transferred": ("Stock", "A car was moved into stock"),
    "stock.returned": ("Stock", "A car was moved out of stock"),
    "stock.sold": ("Stock", "A stock car was marked sold"),
    "report.ordered": ("Reports", "A paid vehicle report was ordered"),
    "user.created": ("Users and dealers", "A user account was created"),
    "user.changed": ("Users and dealers", "An admin changed a user's details"),
    "admin.dealer_password_reset": ("Users and dealers", "An admin reset a dealer's password"),
    "user.activated": ("Users and dealers", "A user was allowed to sign in"),
    "user.deactivated": ("Users and dealers", "A user was stopped from signing in"),
    "user.archived": ("Users and dealers", "A user was archived"),
    "user.restored": ("Users and dealers", "An archived user was restored"),
    "user.deleted": ("Users and dealers", "A user was moved to the trash"),
    "user.moved": ("Users and dealers", "An admin moved a user to another dealership"),
    "user.permissions_changed": ("Users and dealers", "A user's permissions or pricing-agent status changed"),
    "dealership.created": ("Users and dealers", "A dealership was created"),
    "dealership.changed": ("Users and dealers", "A dealership's details changed"),
    "dealership.document_removed": ("Users and dealers", "An admin removed a verification document from a dealership"),
    "account.deleted": ("Users and dealers", "A user deleted their own account"),
    "application.accepted": ("Users and dealers", "An admin accepted a dealer application and created its accounts"),
    "application.declined": ("Users and dealers", "An admin declined a dealer application"),
    "application.reopened": ("Users and dealers", "An admin reopened a declined dealer application"),
    "application.info_requested": ("Users and dealers", "An admin asked a dealer applicant for more information"),
    "application.info_received": ("Users and dealers", "A dealer applicant replied with the information asked for"),
    "partner.client_created": ("Partner API", "A partner API client was created"),
    "partner.key_rotated": ("Partner API", "A partner API key was replaced"),
    "partner.client_revoked": ("Partner API", "A partner API client was switched off"),
    "partner.client_changed": ("Partner API", "A partner API client's settings changed"),
    "rewards.granted": ("Rewards", "An admin granted reward points"),
    "rewards.redeemed": ("Rewards", "A dealer asked to redeem points"),
    "rewards.fulfilled": ("Rewards", "An admin fulfilled a redemption"),
    "rewards.rejected": ("Rewards", "An admin rejected a redemption"),
    "auth.password_reset_requested": ("Sign-in", "A password reset was requested"),
    "auth.password_reset": ("Sign-in", "A password was reset with an e-mailed link"),
    "auth.password_setup": ("Sign-in", "A new dealer set their first password with the welcome email's link"),
    "auth.logout": ("Sign-in", "A user signed out"),
    "audit.report_run": ("Audit and logs", "An admin ran an audit or log report"),
    "audit.exported": ("Audit and logs", "An admin exported audit entries or log lines"),
    # Reads of sensitive records (#283, owner's decision 5 December 2026: option 1, a short list only)
    "viewed.user_details": ("Views", "An admin opened a user's, dealer's or dealership's details"),
    "viewed.audit_trail": ("Views", "An admin read the audit trail"),
    "viewed.system_log": ("Views", "An admin read the system log"),
    "document.cover_certificate_downloaded": ("Reports", "A private cover certificate was downloaded"),
    "viewed.paid_report": ("Views", "Someone opened a paid vehicle report"),
}

VIEW_REPEAT_S = 600  # the same person opening the same thing again within this is one view, not one per refresh
VIEW_SEEN_MAX = 10_000  # views remembered per server (oldest dropped first): a bounded dict, not a table
_SEEN: "OrderedDict[str, float]" = OrderedDict()  # view key -> when its entry was written (time.monotonic), this server
_PENDING: dict = {}  # view key -> the write in flight for it (an asyncio.Future: True once the entry is written)
# The filters a view keeps, by name, and the shape each value must have to be kept (#372 review: an allowlist, not a
# redaction heuristic). Record ids must hold a letter, so an ID or phone number typed into one is never kept. Typed
# search text (`q`) is never kept. Any other name, or a value of another shape, is kept only as "[not kept: N characters]".
_ID = re.compile(r"(?=[^@\s]*[A-Za-z])[A-Za-z0-9][A-Za-z0-9_.:-]{0,63}")
_NAME = re.compile(r"[A-Za-z0-9_.:-]{1,64}")
_WHEN = re.compile(r"\d{4}-\d{2}-\d{2}(?:[T ][0-9:.+Z-]{0,25})?")
_FLAG = re.compile(r"(?i)true|false|1|0")
VIEW_FILTERS = {"entity_id": _ID, "actor_id": _ID, "dealership_id": _ID, "request_id": _ID,
                "collection": _NAME, "event": _NAME, "scope": _NAME, "level": _NAME,
                "since": _WHEN, "until": _WHEN, "errors_only": _FLAG}


# Events nothing emits any more, kept so older entries can still be found by action (#638, owner 8 Dec 2026). The
# filter lists them after the live events in their group, marked "retired". Never emitted: a test checks.
RETIRED: dict[str, tuple[str, str]] = {
    "submission.priced": ("Submissions", "TradeApp priced a car (retired: TradeApp no longer prices cars, #331)"),
    "submission.repriced": ("Submissions", "TradeApp changed a car's price (retired, #331)"),
    "submission.declined": ("Submissions", "TradeApp declined to price a car (retired: TradeApp no longer prices cars, #1614)"),
    "cover.expired": ("Covers", "A cover closed after 14 days (retired: covers no longer expire, #454)"),
}


# Every event that names a change: the named event commits with the change, or neither does. First for access,
# credentials, accounts and balances (#306); then stock, covers, submissions, outcomes and report orders (#326).
SAME_TRANSACTION = frozenset({
    "ava.settings",
    "partner.client_created", "partner.key_rotated", "partner.client_revoked", "partner.client_changed",
    "user.created", "user.changed", "admin.dealer_password_reset", "user.activated", "user.deactivated", "user.archived",
    "user.restored", "user.deleted", "user.moved", "user.permissions_changed", "dealership.created", "dealership.changed",
    "account.deleted", "auth.password_reset", "auth.password_setup", "submission.condition_updated", "cover.cancelled",
    "rewards.granted", "rewards.redeemed", "rewards.fulfilled", "rewards.rejected",
    "application.accepted", "application.declined", "application.reopened", "application.info_requested", "application.info_received",
    "dealership.document_removed",
    # #326
    "cover.placed", "cover.raised", "cover.reduced", "cover.renewed", "cover.accepted", "cover.declined",
    "submission.created", "submission.resubmitted", "submission.vin_mismatch",
    "submission.deleted", "submission.deal_recorded", "stock.transferred", "stock.returned", "stock.sold",
    "report.ordered", "auth.password_reset_requested",
})

# The events that are not written with a change, and why (#326). They stay best effort: a failed write is kept in
# memory and retried (governance.record), and a test checks that SAME_TRANSACTION and this list cover EVENTS.
NO_CHANGE_TO_COMMIT_WITH = {
    "auth.logout": "Named for every sign-out, also when there is nothing to change (no token, or an expired one). "
                   "The sign-in family's revocation is written on its own, strictly: a failure there is a 500.",
    "audit.report_run": "Running a report reads; it changes nothing.",
    "audit.exported": "An export reads; it changes nothing.",
    "viewed.user_details": "A view reads; it changes nothing.",
    "viewed.audit_trail": "A view reads; it changes nothing.",
    "viewed.system_log": "A view reads; it changes nothing.",
    "document.cover_certificate_downloaded": "A certificate download reads; it changes nothing.",
    "viewed.paid_report": "A view reads; it changes nothing.",
}


async def prepare(*collections: str) -> None:
    """Open, before any transaction, every table a change() block may touch: the audit table, the outbox an owed paid
    event goes to (emit_paid), and the caller's own (its records, `billing_capture.tables()`). A table a process has
    not used yet needs a connection of its own to open, which a transaction already holding one could wait on
    forever. A paid route calls this before it calls the supplier too (#326 review 3), so nothing after a paid answer
    has to open a table."""
    import governance
    await docstore.prepare(db, [governance.AUDIT_COLLECTION, "notify_outbox", *collections])


@contextlib.asynccontextmanager
async def change(*collections: str):
    """A change that must be recorded with its named event: `async with business_events.change(): <write>; emit(...)`.
    Name the tables the block writes besides the audit table and the outbox (a billing capture's included:
    `change("report_orders", *billing_capture.tables())`): they are opened first (prepare), then one transaction holds
    the write and the event."""
    await prepare(*collections)
    async with docstore.transaction(db):
        yield


async def emit(event: str, summary: str, collection: str, entity_id: Optional[str], *,
               dealership_id: Optional[str] = None, **details) -> None:
    """Record one named event about one record. `details` holds the few values worth reporting on (prices, the
    field that changed): never a secret, and it is sanitised like every audit entry."""
    import governance
    if event not in EVENTS:  # recorded anyway: losing the event would be worse than an unlisted name
        logger.error("Business event %s is not listed in core/business_events.EVENTS", event)
    # The app's own database, the one the change itself is written to: inside a transaction the event must ride on
    # that transaction's connection.
    await governance.record(event, summary[:300], entity_type=collection, entity_id=entity_id,
                            dealership_id=dealership_id, details=details, db=db,
                            must_commit_with_change=event in SAME_TRANSACTION)


async def emit_paid(event: str, summary: str, collection: str, entity_id: Optional[str], *,
                    dealership_id: Optional[str] = None, **details) -> None:
    """`emit` for a change that stores a paid supplier's answer, inside `change()` (#326 review). The event commits
    with the change when it can. If its own write fails, the paid answer is kept anyway: rolling it back would lose
    what the supplier was paid for, and a retry would pay again. The event is then owed, durably (#326 review 2): its
    entry, with its unique id, goes into the outbox (core.notify_outbox) in the same transaction as the answer, and
    the outbox worker writes it to the trail after the commit, also after a restart. A repeat finds the id already on
    the trail and is a no-op, so an owed event is written once."""
    import governance
    try:
        async with docstore.transaction(db):  # a savepoint: a failed insert rolls back only itself
            await emit(event, summary, collection, entity_id, dealership_id=dealership_id, **details)
        return
    except Exception as exc:  # noqa: BLE001  the paid answer must stay; the event is owed, never dropped
        logger.error("Audit event %s could not be written with its paid change (%s); owed through the outbox",
                     event, type(exc).__name__)
    entry = governance.event_entry(event, summary[:300], entity_type=collection, entity_id=entity_id,
                                   dealership_id=dealership_id, details={**details, "written_after_commit": True})
    from core import notify_outbox
    try:
        await notify_outbox.enqueue(f"audit-event:{entry['id']}", OWED_CHANNEL, None, {"entry": entry})
    except Exception as exc:  # noqa: BLE001  the outbox can't take it either: never at the cost of the paid answer
        logger.error("Owed audit event %s could not be queued in the outbox (%s); kept in memory instead",
                     event, type(exc).__name__)
        docstore.after_commit(lambda: governance.write_entry(entry, event))


OWED_CHANNEL = "audit_event"


async def _write_owed(_to, payload: dict) -> bool:
    """The outbox's sender for an owed event: write its entry to the trail. Already there (its unique id) is done."""
    from pymongo.errors import DuplicateKeyError
    import governance
    try:
        await db[governance.AUDIT_COLLECTION].insert_one(dict(payload["entry"]))
    except DuplicateKeyError:
        pass  # written before; only the outbox's own "sent" mark was lost
    return True


def _register_owed_sender() -> None:
    from core import notify_outbox
    notify_outbox.SENDERS[OWED_CHANNEL] = _write_owed


_register_owed_sender()  # on import, on every worker, as the other outbox channels are


def view_key(actor_id: Optional[str], event: str, collection: str, entity_id: Optional[str], view: Optional[dict],
             reports: Optional[list]) -> str:
    """A view's identity: a digest of its parts as canonical JSON (keys sorted, every value quoted), so two different
    views never share a key whatever their filter text holds (#372 review).

    This is pseudonymisation, not anonymisation: the parts are often guessable (a person's id, a short search), and
    anyone holding a guess can hash it and compare. The key is kept only to find a repeat; it is treated as personal
    data like the rest of the entry, and nothing is ever recovered from it."""
    parts = [actor_id or "", event, collection, entity_id or "", view or {}, sorted(str(r) for r in reports or ())]
    raw = json.dumps(parts, sort_keys=True, separators=(",", ":"), default=str)
    return hashlib.sha256(raw.encode("utf-8")).hexdigest()[:32]


def _recorded(key: str) -> bool:
    """This server wrote an entry for `key` within VIEW_REPEAT_S."""
    at = _SEEN.get(key)
    return at is not None and time.monotonic() - at < VIEW_REPEAT_S


def _remember(key: str) -> None:
    """`key`'s entry is written: repeats within VIEW_REPEAT_S are answered from memory. Bounded, oldest dropped."""
    _SEEN[key] = time.monotonic()
    _SEEN.move_to_end(key)
    while len(_SEEN) > VIEW_SEEN_MAX:
        _SEEN.popitem(last=False)


def kept_filters(filters: dict) -> dict:
    """The filters a view keeps on the trail (#372 review): each known filter whose value has the expected shape
    (VIEW_FILTERS), as given; anything else (typed search text, an unknown filter, a value of another shape such as an
    e-mail address or an ID number typed into a record id) only as its length."""
    out = {}
    for name, value in filters.items():
        text = str(value)
        rule = VIEW_FILTERS.get(name)
        if name == "q":
            out[name] = f"[search text, {len(text)} characters]"
        elif rule is not None and rule.fullmatch(text):
            out[name] = text
        else:
            out[name] = f"[not kept: {len(text)} characters]"
    return out


async def _write_view(event: str, summary: str, collection: str, entity_id: Optional[str], **fields) -> bool:
    """Write a view's entry and say whether it is on the trail. In its own small transaction, so a failure is seen
    here (outside one, a failed write is only queued). On failure the entry is still handed to the trail's retry
    queue (best effort, in memory), and False tells the caller not to treat the view as recorded."""
    try:
        async with change():
            await emit(event, summary, collection, entity_id, **fields)
        return True
    except Exception:
        logger.exception("Could not write view %s of %s %s; queued to try again, and the next request records it too",
                         event, collection, entity_id)
    try:
        await emit(event, summary, collection, entity_id, **fields)  # outside a transaction: queued, never raises
    except Exception:  # the last guard for a read: a view must never stop the person seeing the record
        logger.exception("Could not queue view %s of %s %s", event, collection, entity_id)
    return False


async def viewed(event: str, summary: str, collection: str, entity_id: Optional[str], *, view: Optional[dict] = None,
                 reports: Optional[list] = None, dealership_id: Optional[str] = None, **details) -> None:
    """Record that someone read a sensitive record (#283): who, what, when, from the request. Called once the content
    is in hand (a PDF built, a record read) and never raises, so recording a view can't stop the person seeing it.

    One entry per person per thing per VIEW_REPEAT_S: a refresh or a poll is not a new view. The thing is the record,
    `view` (what was asked beyond it, such as a list's filters: a different question is a new view) and `reports`
    (the paid reports the answer carried, by type and order: another report is another view).

    A view counts as recorded only once its entry is written (#372 review). While one request writes it, another for
    the same view waits for that write: written, it records nothing more; failed, it tries itself. A failed write
    leaves nothing remembered, so the next request records the view again (a duplicate is possible, a missing view
    is not).

    Cost: a repeat on the same server is answered from memory (no database work at all). A first sighting reads the
    trail once, so a view another server recorded in the window isn't recorded again; that check is best effort
    across servers (two at the same moment can both record it). Then one small transaction writes the entry."""
    import governance
    from datetime import datetime, timedelta, timezone
    actor_id = governance._actor().get("id")
    key = view_key(actor_id, event, collection, entity_id, view, reports)
    while not _recorded(key):
        other = _PENDING.get(key)
        if other is None:
            break
        if await asyncio.shield(other):  # the other request wrote it
            return
    else:
        return
    mine = asyncio.get_running_loop().create_future()
    _PENDING[key] = mine
    written = False
    try:
        try:
            since = (datetime.now(timezone.utc) - timedelta(seconds=VIEW_REPEAT_S)).isoformat()
            written = bool(actor_id and await db[governance.AUDIT_COLLECTION].find_one(
                {"event": event, "actor_id": actor_id, "details.view_key": key, "at": {"$gte": since}}, {"_id": 0, "id": 1}))
        except Exception:
            logger.exception("Could not check for a repeat of view %s; recording it anyway", event)
        if not written:
            written = await _write_view(event, summary, collection, entity_id, dealership_id=dealership_id, view_key=key,
                                        **({"reports": sorted(str(r) for r in reports)} if reports else {}), **details)
    finally:
        _PENDING.pop(key, None)
        if written:
            _remember(key)
        mine.set_result(written)


def rand(value) -> str:
    """R12,345 for a summary line; '?' when there is no number."""
    try:
        return f"R{int(value):,}"
    except (TypeError, ValueError):
        return "?"
