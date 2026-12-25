"""Notification settings and provider credentials (#866, owner's decision of 14 Dec 2026: installed in the cockpit,
sealed in Neon with core/field_crypto; Railway variables only as an explicit, audited switch).

One `notification_settings` row ("notifications") holds the switches, each provider's account and its health. Every
change compares and increments `revision`, so two admins can't overwrite each other. Health is not a setting: it is
written without a revision bump.

Where a provider's credentials come from (`source`):
- never configured (no source): the Railway variables, if they are a complete set;
- "cockpit": the sealed values. If they can't be opened the provider is blocked; it never quietly falls back;
- "environment": the Railway variables, chosen by an admin (audited);
- "removed": nothing; the provider is off until settings are installed again.
Secrets are write-only: the view never returns them, and they never enter a queue payload, a log or an audit diff
(audit sanitising redacts `*_enc`, password, secret and token keys).
"""
from __future__ import annotations

import logging
import os
from datetime import datetime, timezone
from typing import Optional, Union

from core import field_crypto
from core.db import db
from notifications.channels.email.postmark import PostmarkSettings
from notifications.channels.email.smtp import SmtpSettings
from notifications.channels.sms.bulksms import BulkSmsSettings

logger = logging.getLogger(__name__)
COLL = "notification_settings"
ID = "notifications"
PROVIDERS = {"postmark": "email", "smtp": "email", "bulksms": "sms"}  # provider -> channel
# Each channel sends through ONE provider at a time, chosen by an admin (`channels.<channel>.provider`); there is no
# automatic failover between them (owner, 14 Dec 2026). Email defaults to Postmark (owner, 15 Dec 2026, #1127):
# Railway blocks outbound SMTP below Pro, so the outgoing mail server is the alternative, not the default.
CHANNEL_PROVIDERS = {"email": ("postmark", "smtp"), "sms": ("bulksms",)}
DEFAULT_PROVIDER = {"email": "postmark", "sms": "bulksms"}
SECRET = {"postmark": "server_token", "smtp": "password", "bulksms": "token_secret"}
PUBLIC = {"postmark": ("from_address", "from_name", "reply_to", "message_stream"),
          "smtp": ("host", "port", "security", "username", "from_address", "from_name", "reply_to", "bounce_address"),
          "bulksms": ("token_id",)}
Settings = Union[PostmarkSettings, SmtpSettings, BulkSmsSettings]


def provider_for(channel: str, doc: dict) -> str:
    """The provider this channel sends through now: the admin's choice. A row from before #1127 has no choice; if it
    already had a mail server (installed in the cockpit, or a complete Railway set that was never replaced), it keeps
    sending through it until an admin switches, audited. Only an installation without one defaults to Postmark.
    `doc` needs `channels` and `providers`."""
    chosen = ((doc.get("channels") or {}).get(channel) or {}).get("provider")
    if chosen in CHANNEL_PROVIDERS[channel]:
        return chosen
    if channel == "email":
        source = ((doc.get("providers") or {}).get("smtp") or {}).get("source")
        if source == "cockpit" or (source in (None, "environment") and environment("smtp") is not None):
            return "smtp"  # legacy mail server: never switched away from without an admin's change
    return DEFAULT_PROVIDER[channel]


def _now() -> str:
    return datetime.now(timezone.utc).isoformat()


def default() -> dict:
    return {"_id": ID, "id": ID, "revision": 0, "dispatch_paused": False,
            "channels": {"email": {"enabled": False}, "sms": {"enabled": False}}, "providers": {}, "health": {}}


async def load() -> dict:
    doc = await db[COLL].find_one({"id": ID}, {"_id": 0})
    return doc or {k: v for k, v in default().items() if k != "_id"}


def _field(provider: str, generation: int) -> str:
    """The sealed value's context: a value can't be moved to another provider, purpose or generation."""
    return f"{COLL}:{provider}:{SECRET[provider]}:g{generation}"


def seal(provider: str, generation: int, secret: str) -> str:
    return field_crypto.seal(secret, _field(provider, generation))


def _build(provider: str, values: dict, secret: str) -> Settings:
    if provider == "smtp":
        return SmtpSettings(host=values["host"], port=int(values["port"]), security=values["security"],
                            username=values["username"], password=secret, from_address=values["from_address"],
                            from_name=values.get("from_name") or "TradeApp", reply_to=values.get("reply_to") or None,
                            bounce_address=values.get("bounce_address") or None)
    if provider == "postmark":
        return PostmarkSettings(server_token=secret, from_address=values["from_address"],
                                from_name=values.get("from_name") or "TradeApp", reply_to=values.get("reply_to") or None,
                                message_stream=values.get("message_stream") or "outbound")
    return BulkSmsSettings(token_id=values["token_id"], token_secret=secret)


def environment(provider: str) -> Optional[Settings]:
    """The Railway variables, only as a complete set (never mixed with cockpit values)."""
    try:
        if provider == "smtp":
            vals = {"host": os.environ.get("SMTP_HOST"), "port": os.environ.get("SMTP_PORT"),
                    "security": os.environ.get("SMTP_SECURITY"), "username": os.environ.get("SMTP_USERNAME"),
                    "from_address": os.environ.get("EMAIL_FROM_ADDRESS"), "from_name": os.environ.get("EMAIL_FROM_NAME"),
                    "reply_to": os.environ.get("SMTP_REPLY_TO"), "bounce_address": os.environ.get("SMTP_BOUNCE_ADDRESS")}
            secret = os.environ.get("SMTP_PASSWORD")
            required = ("host", "port", "security", "username", "from_address")
        elif provider == "postmark":
            vals = {"from_address": os.environ.get("EMAIL_FROM_ADDRESS"), "from_name": os.environ.get("EMAIL_FROM_NAME"),
                    "reply_to": os.environ.get("POSTMARK_REPLY_TO"),
                    "message_stream": os.environ.get("POSTMARK_MESSAGE_STREAM")}
            secret, required = os.environ.get("POSTMARK_SERVER_TOKEN"), ("from_address",)
        else:
            vals = {"token_id": os.environ.get("BULKSMS_TOKEN_ID")}
            secret, required = os.environ.get("BULKSMS_TOKEN_SECRET"), ("token_id",)
        if not secret or not all(vals.get(k) for k in required):
            return None
        return _build(provider, vals, secret)
    except (TypeError, ValueError):
        return None


def active(provider: str, doc: dict) -> tuple[Optional[Settings], str]:
    """(settings to send with, state). State is "ok", "not_configured" or "unreadable"."""
    p = (doc.get("providers") or {}).get(provider) or {}
    source = p.get("source")
    if source in (None, "environment"):
        s = environment(provider)
        return (s, "ok") if s else (None, "not_configured")
    if source != "cockpit":
        return None, "not_configured"
    secret = field_crypto.reveal(p.get(SECRET[provider] + "_enc"), _field(provider, int(p.get("generation") or 0)))
    if secret is None:
        logger.error("notifications: the installed %s credentials can't be opened; the provider is paused", provider)
        return None, "unreadable"
    try:
        return _build(provider, p, secret), "ok"
    except (KeyError, TypeError, ValueError):
        return None, "unreadable"


def source_of(provider: str, doc: dict) -> str:
    p = (doc.get("providers") or {}).get(provider) or {}
    return p.get("source") or ("environment" if environment(provider) else "none")


def view(doc: dict) -> dict:
    """What the cockpit may see: no secret, not even its length."""
    providers = {}
    for name in PROVIDERS:
        p = (doc.get("providers") or {}).get(name) or {}
        source = source_of(name, doc)
        shown = {k: p.get(k) for k in PUBLIC[name]} if source == "cockpit" else {}
        if source == "environment" and (env := environment(name)):
            shown = {k: getattr(env, k, None) for k in PUBLIC[name]}
        if "token_id" in shown and shown["token_id"]:
            shown["token_id"] = "•••• " + str(shown["token_id"])[-4:]
        _, state = active(name, doc)
        providers[name] = {"channel": PROVIDERS[name], "source": source, "state": state,
                           "secret_set": bool(p.get(SECRET[name] + "_enc")) if source == "cockpit" else state == "ok",
                           "installed_at": p.get("installed_at"), "checked_at": p.get("checked_at"),
                           "environment_available": environment(name) is not None,
                           "health": (doc.get("health") or {}).get(name) or {"state": "unknown"}, **shown}
    channels = {ch: {"enabled": bool(((doc.get("channels") or {}).get(ch) or {}).get("enabled")),
                     "provider": provider_for(ch, doc)} for ch in CHANNEL_PROVIDERS}
    return {"revision": int(doc.get("revision") or 0), "dispatch_paused": bool(doc.get("dispatch_paused")),
            "channels": channels, "providers": providers,
            "updated_at": doc.get("updated_at")}


async def write(expected_revision: int, changes: dict, actor_id: str) -> bool:
    """Compare-and-set the settings row. False when the revision moved (another admin saved first)."""
    stamp = {"updated_at": _now(), "updated_by": actor_id}
    if expected_revision == 0 and not await db[COLL].find_one({"id": ID}, {"_id": 0, "id": 1}):
        row = default()
        for path, value in {**changes, **stamp}.items():
            target = row
            *parents, leaf = path.split(".")
            for key in parents:
                target = target.setdefault(key, {})
            target[leaf] = value
        row["revision"] = 1
        from pymongo.errors import DuplicateKeyError
        try:
            await db[COLL].insert_one(row)
            return True
        except DuplicateKeyError:  # created at the same moment: the caller's revision is stale
            return False
    res = await db[COLL].update_one({"id": ID, "revision": expected_revision},
                                    {"$set": {**changes, **stamp}, "$inc": {"revision": 1}})
    return bool(res.modified_count)


async def record_health(provider: str, state: str, code: Optional[str] = None, *, checked: bool = False) -> bool:
    """Health after a check or a send. True when this call moved the provider into "needs_attention" (the caller
    raises the alert once). Not a settings change, so no revision bump. `at` is when this state began: a send that
    changes nothing writes nothing. `checked`: an admin asked for this check, so its time is kept too (#1499)."""
    doc = await db[COLL].find_one({"id": ID}, {"_id": 0, "health": 1})
    before = ((doc or {}).get("health") or {}).get(provider) or {}
    same, now = before.get("state") == state and before.get("code") == code, _now()
    if same and not checked:
        return False
    entry = {"state": state, "code": code, "at": (before.get("at") if same else None) or now}
    if checked:
        entry["checked_at"] = now
    elif before.get("checked_at"):
        entry["checked_at"] = before["checked_at"]
    if doc is None:
        row = default()
        row["health"][provider] = entry
        from pymongo.errors import DuplicateKeyError
        try:
            await db[COLL].insert_one(row)
        except DuplicateKeyError:
            await db[COLL].update_one({"id": ID}, {"$set": {f"health.{provider}": entry}})
    else:
        await db[COLL].update_one({"id": ID}, {"$set": {f"health.{provider}": entry}})
    return state == "needs_attention" and before.get("state") != "needs_attention"


def suspended(provider: str, doc: dict) -> bool:
    """A configuration error suspends the provider until corrected settings pass a check."""
    return ((doc.get("health") or {}).get(provider) or {}).get("state") == "needs_attention"


def identity(provider: str, doc: dict) -> str:
    """Which bundle a message would use now: its provider, source and generation. A test message is pinned to it, so
    a test proves the settings the admin was looking at, not ones saved after it was queued."""
    p = (doc.get("providers") or {}).get(provider) or {}
    generation = int(p.get("generation") or 0)
    return f"{provider}:{source_of(provider, doc)}:{generation}"
