"""Named business events on the audit trail (#282).

Every database change is already recorded as `<collection>.<insert|update|delete>` with the changed fields. That
is complete, but nobody can report on "every cover that was reduced" from raw field changes. A named event says
what happened in one plain line, with the record, the dealership and the few values that matter.

`emit` writes the event with governance.record: inside a docstore.transaction() it commits with the change or
not at all; outside one it never raises (a failed write is kept in memory and written again, #286).

That second kind is best effort: the change itself is always on the trail (its own entry is written in the same
transaction as the change, by the data layer), but its named line could be lost if the server stopped before the
retry. Those events are NOT guaranteed (#326).

For changes to who can do what, that is not good enough. The events in SAME_TRANSACTION are guaranteed: each is
emitted inside `async with business_events.change():`, which opens the audit table and then the transaction, so the
event is written on the change's own connection and both commit or neither does. This is enforced when the code
runs, not only by reading it: `emit` raises for one of these events outside a transaction, or where the event could
only be written after the commit, and that rolls the change back. A test also reads every call site.

EVENTS is the whole list: the admin screen's filter is built from it (GET /api/admin/audit/events), and a test
fails if code emits a name that isn't here."""
from __future__ import annotations

import contextlib
import hashlib
import json
import logging
import time
from collections import OrderedDict
from typing import Optional

import docstore

from core.db import db

logger = logging.getLogger(__name__)

# name -> (group, what it means). Groups order the admin filter.
EVENTS: dict[str, tuple[str, str]] = {
    "cover.placed": ("Covers", "An agent placed a cover on a car"),
    "cover.raised": ("Covers", "An agent raised their cover"),
    "cover.reduced": ("Covers", "An agent reduced their cover"),
    "cover.renewed": ("Covers", "An agent renewed or re-saved a cover at the same price"),
    "cover.accepted": ("Covers", "The owner sold the car to this cover's dealer"),
    "cover.declined": ("Covers", "An agent declined to cover a car"),
    "submission.created": ("Submissions", "A dealer submitted a car"),
    "submission.resubmitted": ("Submissions", "A dealer withdrew a car, edited it and submitted it again"),
    "submission.declined": ("Submissions", "TradeAPP declined to price a car"),
    "submission.deleted": ("Submissions", "An admin moved a submission to the trash"),
    "submission.deal_recorded": ("Submissions", "The owner recorded the car's outcome"),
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
    "user.permissions_changed": ("Users and dealers", "A user's permissions or pricing-agent status changed"),
    "dealership.created": ("Users and dealers", "A dealership was created"),
    "dealership.changed": ("Users and dealers", "A dealership's details changed"),
    "account.deleted": ("Users and dealers", "A user deleted their own account"),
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
    "auth.logout": ("Sign-in", "A user signed out"),
    "audit.report_run": ("Audit and logs", "An admin ran an audit or log report"),
    "audit.exported": ("Audit and logs", "An admin exported audit entries or log lines"),
    # Reads of sensitive records (#283, owner's decision 5 December 2026: option 1, a short list only)
    "viewed.user_details": ("Views", "An admin opened a user's, dealer's or dealership's details"),
    "viewed.audit_trail": ("Views", "An admin read the audit trail"),
    "viewed.system_log": ("Views", "An admin read the system log"),
    "viewed.paid_report": ("Views", "Someone opened a paid vehicle report"),
}

VIEW_REPEAT_S = 600  # the same person opening the same thing again within this is one view, not one per refresh
VIEW_SEEN_MAX = 10_000  # views remembered per server (oldest dropped first): a bounded dict, not a table
VIEW_VALUE_MAX = 100  # characters of a filter value kept on a view's entry
FREE_TEXT_FILTERS = frozenset({"q"})  # typed search text: never kept, it can hold a name, e-mail or ID number
_SEEN: "OrderedDict[str, float]" = OrderedDict()  # view key -> when this server recorded it (time.monotonic)


# Changes to access, credentials, accounts and money-like balances: the named event commits with the change.
SAME_TRANSACTION = frozenset({
    "partner.client_created", "partner.key_rotated", "partner.client_revoked", "partner.client_changed",
    "user.created", "user.changed", "admin.dealer_password_reset", "user.activated", "user.deactivated", "user.archived",
    "user.restored", "user.deleted", "user.permissions_changed", "dealership.created", "dealership.changed",
    "account.deleted", "auth.password_reset",
    "rewards.granted", "rewards.redeemed", "rewards.fulfilled", "rewards.rejected",
})


@contextlib.asynccontextmanager
async def change():
    """A change that must be recorded with its named event: `async with business_events.change(): <write>; emit(...)`.
    The audit table is opened first (in a process that has not used it yet that needs a connection of its own, which
    a transaction already holding one could wait on forever), then one transaction holds the write and the event."""
    import governance
    await docstore.prepare(db, [governance.AUDIT_COLLECTION])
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


def view_key(actor_id: Optional[str], event: str, collection: str, entity_id: Optional[str], view: Optional[dict],
             reports: Optional[list]) -> str:
    """A view's identity: a digest of its parts as canonical JSON (keys sorted, every value quoted), so two different
    views never share a key whatever their filter text holds, and no filter value is kept in it (#372 review)."""
    parts = [actor_id or "", event, collection, entity_id or "", view or {}, sorted(str(r) for r in reports or ())]
    raw = json.dumps(parts, sort_keys=True, separators=(",", ":"), default=str)
    return hashlib.sha256(raw.encode("utf-8")).hexdigest()[:32]


def _claim(key: str) -> bool:
    """True the first time this server sees `key` within VIEW_REPEAT_S, and claimed in the same step: nothing is
    awaited between the check and the claim, so two requests at once on one server record one view."""
    now = time.monotonic()
    seen = _SEEN.get(key)
    if seen is not None and now - seen < VIEW_REPEAT_S:
        return False
    _SEEN[key] = now
    _SEEN.move_to_end(key)
    while len(_SEEN) > VIEW_SEEN_MAX:
        _SEEN.popitem(last=False)
    return True


def kept_filters(filters: dict) -> dict:
    """The filters a view keeps on the trail (#372 review): the names, and values that are record ids, dates or fixed
    choices, masked like log text (e-mail addresses, phone numbers, long tokens) and cut to VIEW_VALUE_MAX characters.
    Free text (FREE_TEXT_FILTERS) is never kept, only that it was used and how long it was."""
    import governance
    out = {}
    for name, value in filters.items():
        text = str(value)
        if name in FREE_TEXT_FILTERS:
            out[name] = f"[search text, {len(text)} characters]"
        else:
            out[name] = governance.redact_text(text, keep_ids=True)[:VIEW_VALUE_MAX]
    return out


async def viewed(event: str, summary: str, collection: str, entity_id: Optional[str], *, view: Optional[dict] = None,
                 reports: Optional[list] = None, dealership_id: Optional[str] = None, **details) -> None:
    """Record that someone read a sensitive record (#283): who, what, when, from the request. Called once the content
    is in hand (a PDF built, a record read) and never raises, so recording a view can't stop the person seeing it; a
    failed write takes governance.record's path (logged, counted, retried).

    One entry per person per thing per VIEW_REPEAT_S: a refresh or a poll is not a new view. The thing is the record,
    `view` (what was asked beyond it, such as a list's filters: a different question is a new view) and `reports`
    (the paid reports the answer carried, by type and order: another report is another view).

    Cost: a repeat on the same server is answered from memory (no database work at all). A first sighting reads the
    trail once, so a view already recorded by another server in the window isn't recorded again. That second check
    is best effort: two servers seeing the same view at the same moment can both record it (a duplicate entry, never
    a missed view)."""
    import governance
    from datetime import datetime, timedelta, timezone
    actor_id = governance._actor().get("id")
    key = view_key(actor_id, event, collection, entity_id, view, reports)
    if not _claim(key):
        return
    try:
        since = (datetime.now(timezone.utc) - timedelta(seconds=VIEW_REPEAT_S)).isoformat()
        if actor_id and await db[governance.AUDIT_COLLECTION].find_one(
                {"event": event, "actor_id": actor_id, "details.view_key": key, "at": {"$gte": since}}, {"_id": 0, "id": 1}):
            return
    except Exception:
        logger.exception("Could not check for a repeat of view %s; recording it anyway", event)
    try:
        await emit(event, summary, collection, entity_id, dealership_id=dealership_id, view_key=key,
                   **({"reports": sorted(str(r) for r in reports)} if reports else {}), **details)
    except Exception:  # emit outside a transaction does not raise; this is the last guard for a read
        logger.exception("Could not record view %s of %s %s", event, collection, entity_id)


def rand(value) -> str:
    """R12,345 for a summary line; '?' when there is no number."""
    try:
        return f"R{int(value):,}"
    except (TypeError, ValueError):
        return "?"
