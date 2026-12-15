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
from notifications import catalogue, deliveries, dispatch, settings

CHANNEL = dispatch.CHANNEL


class NotSendable(ValueError):
    """The recipient has no address for this channel."""


def enabled() -> bool:
    return os.environ.get("NOTIFICATIONS_ENABLED", "").strip().lower() == "true"


async def notify(event: str, *, user_id: str, channel: str, key: str, data: Optional[dict] = None,
                 actor_id: Optional[str] = None, pinned: Optional[str] = None,
                 provider: Optional[str] = None) -> Optional[str]:
    """Queue one message. Returns its delivery id (the same one again for a repeated key), or None while the layer
    is switched off. The cockpit's test message is always allowed: it is how an admin proves the settings."""
    spec = catalogue.EVENTS[event]
    if channel not in spec["channels"]:
        raise ValueError(f"{event} is not sent by {channel}")
    if event != "admin_test" and not enabled():
        return None
    user = await db.users.find_one({"id": user_id}, {"_id": 0, "email": 1, "dealer_info": 1})
    to = (user or {}).get("email") if channel == "email" else ((user or {}).get("dealer_info") or {}).get("phone")
    if not to:
        raise NotSendable(channel)
    if provider is None:  # the channel's provider now; a pinned test names its own. Sending reads it again.
        row = await db[settings.COLL].find_one({"id": settings.ID}, {"_id": 0, "channels": 1})  # only the choice
        provider = settings.provider_for(channel, row or {})
    elif settings.PROVIDERS.get(provider) != channel:
        raise ValueError(f"{provider} does not send {channel}")
    expires = (datetime.now(timezone.utc) + timedelta(seconds=spec["expires_s"])).isoformat()
    await docstore.prepare(db, [notify_outbox.COLL, deliveries.COLL])  # tables before the transaction (#105)
    async with docstore.transaction(db):
        if await notify_outbox.enqueue(key, CHANNEL, {"user": user_id},
                                       {"delivery_id": key, "event": event, "data": data or {}}):
            await deliveries.create(delivery_id=key, event=event, channel=channel,
                                    provider=provider, recipient_ref=user_id, to=to,
                                    expires_at=expires, actor_id=actor_id, pinned=pinned)
    return key
