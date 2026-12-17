"""Push notifications, filtered by each user's notification preferences."""
from __future__ import annotations

from typing import List

from core import alerts
from core.config import logger
from core.db import db


async def send_push(recipients: List[str], data: dict) -> None:
    """Keep it in the recipients' alert centre (#449), then push it."""
    if not recipients:
        return
    await _record(recipients, data)
    await _send(recipients, data)


async def _record(recipients: List[str], data: dict) -> None:
    try:
        await alerts.record(recipients, data)
    except Exception as e:
        logger.warning(f"Alert record error: {e}")


async def _send(recipients: List[str], data: dict) -> None:
    try:
        import push_direct  # Firebase (Android) / Apple (iOS)
        await push_direct.send(db, recipients, data)
    except Exception as e:
        logger.warning(f"Push send error: {e}")


async def filter_recipients_by_pref(user_ids: List[str], pref_key: str) -> List[str]:
    """Return the subset of user_ids that are opted-IN for `pref_key`.

    Defaults to opted-IN when the user has no explicit preference set
    (either the field is missing or the specific key is missing). Only
    an explicit `False` opts a user out. Non-existent users are dropped.
    """
    if not user_ids:
        return []
    users = await db.users.find(
        {"id": {"$in": list(set(user_ids))}},
        {"_id": 0, "id": 1, "notification_preferences": 1},
    ).to_list(len(user_ids) + 10)
    keep: List[str] = []
    for u in users:
        prefs = u.get("notification_preferences") or {}
        # Opt-out only when explicitly False. Missing / None / True → send.
        if prefs.get(pref_key) is False:
            continue
        keep.append(u["id"])
    return keep


async def send_push_gated(user_ids: List[str], pref_key: str, data: dict) -> None:
    """Record the alert for everyone, switch on or off (#449), then push only to those whose switch is on. If the
    switches can't be read, nobody is pushed: a dealer who turned this off is never pushed by mistake, and the alert
    is already in their alert centre (review of #1288)."""
    await _record(user_ids, data)
    try:
        allowed = await filter_recipients_by_pref(user_ids, pref_key)
    except Exception as e:
        logger.warning(f"Push preference lookup failed for '{pref_key}'; push skipped: {e}")
        return
    if not allowed:
        return
    await _send(allowed, data)
