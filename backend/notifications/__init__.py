"""The notification layer (#866): one way to send email and SMS, built to take more channels later.
Design: docs/architecture/notifications-architecture.md.

Stage 1 (this package): the queue handler, the outgoing mail (SMTP) and BulkSMS adapters, settings installed in the
cockpit, and the delivery log. It is switched off: NOTIFICATIONS_ENABLED (default false) gates every producer, and no
existing sender has moved yet. Only the cockpit's test message is sent, so an admin can prove the settings first.

`notify()` writes the outbox row and its delivery row in one transaction; core/notify_outbox.py delivers it through
notifications.dispatch. No address goes into the queue: the destination is read again when the message is sent.
"""
from __future__ import annotations

import os
from datetime import datetime, timedelta, timezone
from typing import Optional

import docstore
from core import notify_outbox
from core.db import db
from notifications import catalogue, deliveries, dispatch, recipients, settings

CHANNEL = dispatch.CHANNEL
TABLES = (notify_outbox.COLL, deliveries.COLL)


class NotSendable(ValueError):
    """The recipient has no address for this channel."""


def enabled() -> bool:
    return os.environ.get("NOTIFICATIONS_ENABLED", "").strip().lower() == "true"


async def notify(event: str, *, user_id: Optional[str] = None, channel: str, key: str, data: Optional[dict] = None,
                 actor_id: Optional[str] = None, pinned: Optional[str] = None,
                 provider: Optional[str] = None, application_id: Optional[str] = None,
                 dealership_id: Optional[str] = None, expires_at: Optional[str] = None) -> Optional[str]:
    """Queue one message to a user, or to an applicant without an account (`application_id`). Returns its delivery
    id (the same one again for a repeated key), or None while the layer is switched off. The cockpit's test message
    is always allowed: it is how an admin proves the settings. Inside a caller's transaction this joins it (as a
    savepoint), so the message is queued only if the caller's change commits; prepare the outbox and delivery
    tables before that transaction opens (TABLES).

    `dealership_id`: the dealership whose trading the message is about. It is kept with the recipient, and the user
    must still reach it when queued and when sent (recipients.reaches), else NotSendable. `expires_at`: an earlier
    end than the event's own, for news that is stale after a known moment (the car leaving the live feed)."""
    spec = catalogue.EVENTS[event]
    if channel not in spec["channels"]:
        raise ValueError(f"{event} is not sent by {channel}")
    if bool(user_id) == bool(application_id):
        raise ValueError("name one recipient: a user or an application")
    if not spec.get("required") and not enabled():  # tests prove settings before the layer is switched on
        return None
    target = {"application": application_id} if application_id else {"user": user_id}
    if spec.get("scoped") and not dealership_id:
        raise NotSendable(channel)  # trading news names its dealership, or is not queued (catalogue.TRADING)
    if dealership_id:
        if application_id or not await recipients.reaches(user_id, dealership_id):
            raise NotSendable(channel)
        target["dealership"] = dealership_id
    to = await recipients.address(target, channel)
    if not to:
        raise NotSendable(channel)
    if provider is None:  # the channel's provider now; a pinned test names its own. Sending reads it again.
        row = await db[settings.COLL].find_one({"id": settings.ID}, {"_id": 0, "channels": 1, "providers": 1})
        provider = settings.provider_for(channel, row or {})
    elif settings.PROVIDERS.get(provider) != channel:
        raise ValueError(f"{provider} does not send {channel}")
    expires = (datetime.now(timezone.utc) + timedelta(seconds=spec["expires_s"])).isoformat()
    if expires_at and datetime.fromisoformat(expires_at) < datetime.fromisoformat(expires):
        expires = datetime.fromisoformat(expires_at).astimezone(timezone.utc).isoformat()
    await docstore.prepare(db, TABLES)  # tables before the transaction (#105)
    async with docstore.transaction(db):
        if await notify_outbox.enqueue(key, CHANNEL, target,
                                       {"delivery_id": key, "event": event, "data": data or {}}):
            await deliveries.create(delivery_id=key, event=event, channel=channel,
                                    provider=provider, recipient_ref=recipients.ref(target), to=to,
                                    expires_at=expires, actor_id=actor_id, pinned=pinned)
    return key


_SWITCHES = {"_id": 0, "id": 1, "notification_preferences": 1, "notification_email": 1}


def _switched_on(user: dict, pref: Optional[str]) -> bool:
    """The dealer's email switch for this item (#1130 part E): their own email choice (`notification_email`) if they
    made one, else the item's main switch (`notification_preferences`), as before separate email choices. Only an
    explicit off stops it, as for push (core/notifications.filter_recipients_by_pref)."""
    if not pref:
        return True
    own = (user.get("notification_email") or {}).get(pref)
    if isinstance(own, bool):
        return own
    return (user.get("notification_preferences") or {}).get(pref) is not False


async def wants(event: str, user_id: str) -> bool:
    """Whether the dealer still wants this email (read again when it is sent). Events without a switch always go."""
    pref = catalogue.EVENTS[event].get("pref")
    if not pref:
        return True
    return _switched_on(await db.users.find_one({"id": user_id}, _SWITCHES) or {}, pref)


async def email(event: str, *, user_id: Optional[str], dealership_id: Optional[str], key: str, data: dict,
                expires_at: Optional[str] = None) -> Optional[str]:
    """Queue a dealer email beside an existing push, in the caller's transaction (#1130 part C). Nothing while the
    layer is switched off, when the dealer switched the event's email off, or when they have no address: the push
    still goes. The tables must be prepared before the caller's transaction opens (TABLES).

    `dealership_id` is required: the dealership the news is about (the car's for its owner, the cover's for the
    covering dealer). The body carries trading details a sign-in can't protect, so a dealer who no longer reaches it
    gets nothing, now or when it is sent; a missing one sends nothing."""
    if not user_id or not dealership_id or not enabled():
        return None
    user = await db.users.find_one({"id": user_id}, {**_SWITCHES, "dealer_info": 1})
    if not user or not _switched_on(user, catalogue.EVENTS[event].get("pref")):
        return None
    data = {"name": ((user.get("dealer_info") or {}).get("first_name") or "there"), **data}
    try:
        # Own key space: callers reuse their push key, and the outbox treats a repeated key as already queued.
        return await notify(event, user_id=user_id, channel="email", key=f"email:{key}", data=data,
                            dealership_id=dealership_id, expires_at=expires_at)
    except NotSendable:
        return None


async def ready(channel: str) -> bool:
    """Whether a message queued now on this channel would go out: the layer is switched on, the channel is on, and
    its provider has readable settings and is not suspended. A feature with a manual fallback (accepting an
    application shows a one-time password instead) asks this first, so it never relies on a message that would only
    wait. Sending still checks everything again."""
    return enabled() and usable(channel, await settings.load()) is not None


def usable(channel: str, doc: dict):
    """(provider, settings) a message on this channel would go out with now, judged from one settings read `doc`, or
    None: sending paused, the channel off, its provider suspended, or no readable settings. A caller that sends itself
    (outside sales, #991) decides and sends from the same read, so a pause between the two can't slip through."""
    provider = settings.provider_for(channel, doc)  # the admin's choice now (#1127)
    if doc.get("dispatch_paused") or not ((doc.get("channels") or {}).get(channel) or {}).get("enabled"):
        return None
    if settings.suspended(provider, doc):
        return None
    cfg = settings.active(provider, doc)[0]
    return (provider, cfg) if cfg is not None else None
