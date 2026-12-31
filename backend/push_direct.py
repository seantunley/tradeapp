"""
Push notifications sent straight to Firebase (Android) and Apple (iOS). Device tokens live in Postgres
(`push_tokens` collection) and delivery needs no third party besides Google/Apple.

Android (FCM HTTP v1) — set in backend/.env:
    FCM_SERVICE_ACCOUNT_FILE  path to the Firebase service-account JSON (Firebase console > Project settings >
                              Service accounts > Generate new private key)
Web (browsers, the PWA): see web_push.py.
iOS (APNs, token auth) — set in backend/.env:
    APNS_KEY_FILE   path to an APNs auth key .p8 (Apple Developer > Keys, with "Apple Push Notifications service")
    APNS_KEY_ID     the key's 10-character ID
    APNS_TEAM_ID    your Apple Developer Team ID
    APNS_BUNDLE_ID  the app's bundle id (mobile/app.json > expo.ios.bundleIdentifier)
    APNS_SANDBOX    "true" for development builds, otherwise production
A platform without credentials is skipped with a log line.
"""
from __future__ import annotations

import asyncio
import hashlib
import json
import logging
import os
import re
import secrets
import threading
import time
from datetime import datetime, timedelta, timezone

import httpx
import jwt

import web_push

logger = logging.getLogger(__name__)

_fcm: dict = {}   # cached OAuth token + project id
_fcm_lock = threading.Lock()  # devices are sent to at the same time: one of them fetches a new token, the rest wait
_apns: dict = {}  # cached provider JWT


def _secret_hash(secret: str) -> str:
    return hashlib.sha256(secret.encode()).hexdigest()


async def register(db, *, user_id: str, platform: str, device_token: str, session_handle: str | None = None) -> str:
    """One row per device; a device that signs in as another user moves to that user. Returns a new device secret
    (only its hash is stored): with it the device can release itself later without a session, e.g. after logging
    out while offline with a session that has since expired (#37 RR-7)."""
    secret = secrets.token_urlsafe(32)
    await db.push_tokens.update_one(
        {"device_token": device_token},
        {"$set": {"user_id": user_id, "platform": platform, "updated_at": datetime.now(timezone.utc).isoformat(),
                  "secret_hash": _secret_hash(secret), "session_handle": session_handle},
         "$setOnInsert": {"created_at": datetime.now(timezone.utc).isoformat()}},
        upsert=True,
    )
    return secret


async def release(db, *, device_token: str, device_secret: str) -> bool:
    """Stop all pushes to a device that proves it holds the secret it was given at registration."""
    res = await db.push_tokens.delete_one({"device_token": device_token, "secret_hash": _secret_hash(device_secret)})
    return bool(res.deleted_count)


def _fcm_token() -> tuple[str, str] | None:
    path = os.environ.get("FCM_SERVICE_ACCOUNT_FILE", "").strip()
    if not path:
        return None
    with _fcm_lock:  # runs in a thread (_send_fcm), never on the event loop
        if _fcm.get("expires", 0) - 60 > time.time():
            return _fcm["token"], _fcm["project"]
        from google.auth.transport.requests import Request
        from google.oauth2 import service_account

        creds = service_account.Credentials.from_service_account_file(
            path, scopes=["https://www.googleapis.com/auth/firebase.messaging"]
        )
        creds.refresh(Request())
        _fcm.update(token=creds.token, project=creds.project_id, expires=creds.expiry.replace(tzinfo=timezone.utc).timestamp())
        return _fcm["token"], _fcm["project"]


def _apns_jwt() -> str | None:
    key_file = os.environ.get("APNS_KEY_FILE", "").strip()
    key_id, team = os.environ.get("APNS_KEY_ID", "").strip(), os.environ.get("APNS_TEAM_ID", "").strip()
    if not (key_file and key_id and team and os.environ.get("APNS_BUNDLE_ID", "").strip()):
        return None
    if _apns.get("issued", 0) > time.time() - 50 * 60:  # Apple accepts a provider token for up to 60 min
        return _apns["token"]
    with open(key_file, encoding="utf-8") as fh:
        key = fh.read()
    _apns.update(token=jwt.encode({"iss": team, "iat": int(time.time())}, key, algorithm="ES256", headers={"kid": key_id}),
                 issued=time.time())
    return _apns["token"]


# Android paints the status-bar icon as a white silhouette (the app's notification-icon.png, app.json); the colour
# goes on the accent and, for the full-colour logo, the notification's image: shown as a thumbnail beside the text,
# larger when expanded. FCM has no large-icon field. The image must be a public https URL, so it is a setting of
# its own; unset, notifications carry no image.
ANDROID_ACCENT = "#22C78A"  # the brand green, as mobile/app.json (#1075)


def _push_image_url() -> str | None:
    url = (os.environ.get("PUSH_IMAGE_URL") or "").strip()
    return url if url.startswith("https://") and len(url) <= 500 else None


def _android(image: str | None) -> dict:
    notification = {"color": ANDROID_ACCENT, **({"image": image} if image else {})}
    return {"priority": "high", "notification": notification}


async def _send_fcm(client: httpx.AsyncClient, token: str, title: str, body: str, data: dict) -> bool | str | None:
    auth = await asyncio.to_thread(_fcm_token)
    if not auth:
        return None
    access, project = auth
    # Same shape Expo's own push service uses, so expo-notifications exposes `data.event_id` on tap.
    payload = {"message": {
        "token": token,
        "notification": {"title": title, "body": body},
        "data": {k: str(v) for k, v in {**data, "title": title, "message": body, "body": json.dumps(data)}.items()},
        "android": _android(_push_image_url()),
    }}
    r = await client.post(f"https://fcm.googleapis.com/v1/projects/{project}/messages:send",
                          headers={"Authorization": f"Bearer {access}"}, json=payload)
    if r.status_code in (404, 410) or (r.status_code == 400 and "registration token" in r.text.lower()):
        return False  # token no longer valid
    if _transient(r.status_code):
        logger.warning("FCM send to retry: %s %s", r.status_code, _reason(r))
        return "retry"
    if r.status_code >= 400:
        logger.warning("FCM send refused: %s %s", r.status_code, _reason(r))
        return "refused"
    return True


async def _send_apns(client: httpx.AsyncClient, token: str, title: str, body: str, data: dict) -> bool | str | None:
    provider = _apns_jwt()
    if not provider:
        return None
    host = "api.sandbox.push.apple.com" if os.environ.get("APNS_SANDBOX", "").lower() == "true" else "api.push.apple.com"
    # expo-notifications reads custom data from the "body" key on iOS; top-level copy for anything else.
    payload = {"aps": {"alert": {"title": title, "body": body}, "sound": "default"}, "body": data, **data}
    r = await client.post(f"https://{host}/3/device/{token}", json=payload, headers={
        "authorization": f"bearer {provider}",
        "apns-topic": os.environ["APNS_BUNDLE_ID"].strip(),
        "apns-push-type": "alert",
        "apns-priority": "10",
    })
    if r.status_code == 410 or (r.status_code == 400 and "BadDeviceToken" in r.text):
        return False
    if _transient(r.status_code):
        logger.warning("APNs send to retry: %s %s", r.status_code, _reason(r))
        return "retry"
    if r.status_code >= 400:
        logger.warning("APNs send refused: %s %s", r.status_code, _reason(r))
        return "refused"
    return True


def _transient(status: int) -> bool:
    """Worth trying again later: the provider is throttling us or failing itself (#231)."""
    return status == 429 or status >= 500


# The error codes the providers document: APNs `reason` and FCM `error.status`. Anything else is logged as "unknown",
# so nothing the provider sends (a value, a newline) reaches the log as it is (DS-03).
_APNS_REASONS = frozenset((
    "BadCollapseId", "BadDeviceToken", "BadExpirationDate", "BadMessageId", "BadPriority", "BadTopic",
    "DeviceTokenNotForTopic", "DuplicateHeaders", "IdleTimeout", "InvalidPushType", "MissingDeviceToken",
    "MissingTopic", "PayloadEmpty", "TopicDisallowed", "BadCertificate", "BadCertificateEnvironment",
    "ExpiredProviderToken", "Forbidden", "InvalidProviderToken", "MissingProviderToken", "UnrelatedKeyIdInToken",
    "BadPath", "MethodNotAllowed", "ExpiredToken", "Unregistered", "PayloadTooLarge", "TooManyProviderTokenUpdates",
    "TooManyRequests", "InternalServerError", "ServiceUnavailable", "Shutdown"))
_FCM_STATUSES = frozenset((
    "INVALID_ARGUMENT", "UNREGISTERED", "SENDER_ID_MISMATCH", "QUOTA_EXCEEDED", "UNAVAILABLE", "INTERNAL",
    "THIRD_PARTY_AUTH_ERROR", "PERMISSION_DENIED", "UNAUTHENTICATED", "NOT_FOUND", "RESOURCE_EXHAUSTED"))


def _reason(r: httpx.Response) -> str:
    """The provider's documented error code (APNs `reason`, FCM `error.status`), "unknown" for anything else, and
    never the body it came in (DS-03)."""
    try:
        j = r.json()
        error = j.get("error")
        code = j.get("reason") or (error.get("status") if isinstance(error, dict) else None)
    except Exception:  # silent-ok: no JSON body, the status is logged alone
        return ""
    if code is None:
        return ""
    return code if isinstance(code, str) and code in _APNS_REASONS | _FCM_STATUSES else "unknown"


# A device that hasn't re-registered (the app does so at every launch and sign-in) for this long no longer gets
# pushes: a phone that was handed over or left signed out stops receiving the old account's alerts.
PUSH_BINDING_DAYS = 30
# What a notification shows: what happened and the car's reference, no more (owner, 20 Dec 2026, #1399; before, a
# generic line only, PR #3 R3-2). "What happened" is one of the fixed labels below, never the event's own title, which
# may hold text a dealer typed (a saved search's name). The message (who, how much) and the link are stored as a push
# event; the app fetches them with its current session, so they reach only a signed-in recipient, never a lock screen,
# a notification log, or a phone now signed in as someone else (#37 RR-7).
NOTIFICATION_TITLE = "TradeApp"
LOCK_SCREEN_BODY = "You have a new update. Open TradeApp to see it."
EVENTS = "push_events"
SAFE_TITLES = frozenset({
    "New Cover Offer", "Cover raised", "Cover reduced", "New cover after a condition change",
    "New price on a cover you declined", "Your cover was declined", "Your cover was accepted",
    "Vehicle condition changed", "Vehicle details changed", "Valuation Update", "Outside sale", "Your week on TradeApp",
    "New Voucher Request", "Voucher issued", "Voucher Request Rejected",
    # To help desk staff (core/helpdesk.STAFF_PUSH)
    "New support ticket", "New sign-in help request", "A dealer replied", "Ticket reopened", "Ticket assigned to you",
    # The NOC panels, to administrators (core/noc_alerts.TITLES)
    "Operations: needs attention", "Operations: back to normal", "Security: needs attention", "Security: back to normal",
    "Billing: needs attention", "Billing: back to normal", "Running costs: needs attention",
    "Running costs: back to normal", "Backups: needs attention", "Backups: back to normal", "NOC alerts: test",
})
_SAFE_PREFIXES = {"New match · ": "New match"}  # the saved search's name after the dot is the dealer's own text
_CAR_LINK = re.compile(r"^/(?:vehicle|cover|submission)/([\w-]{1,64})$")
_REFERENCE = re.compile(r"^[A-Z]{1,3}-?\d{3,8}$")  # TA-000016, FB-000218


def safe_title(title: object) -> str | None:
    """The fixed label for an event's title, or None for anything else (shown as the generic line)."""
    if not isinstance(title, str):
        return None
    if title in SAFE_TITLES:
        return title
    return next((label for prefix, label in _SAFE_PREFIXES.items() if title.startswith(prefix)), None)


async def lock_screen(db, data: dict) -> tuple[str, str]:
    """(title, body) a notification shows: a fixed label for what happened, and the car's reference when the link
    names a car. Any other title gets the generic line."""
    title = safe_title(data.get("title"))
    if not title:
        return NOTIFICATION_TITLE, LOCK_SCREEN_BODY
    found = _CAR_LINK.match(str(data.get("action_url") or ""))
    car = await db.submissions.find_one({"id": found.group(1)}, {"_id": 0, "reference": 1}) if found else None
    ref = (car or {}).get("reference")
    return title, (f"On {ref}. Tap to see it." if isinstance(ref, str) and _REFERENCE.match(ref) else "Tap to see it.")


def _sender(row: dict):
    platform = (row.get("platform") or "").lower()
    return _send_apns if platform == "ios" else web_push.send if platform == "web" else _send_fcm


async def ring(rows: list[dict], title: str) -> int:
    """Only for when the database itself is down (core/noc_alerts): a fixed label to devices read earlier, all rung
    together, each once. No event can be stored, so a tap opens the app at its first page. Returns how many devices
    were reached."""
    answers = await _send_all(rows, safe_title(title) or NOTIFICATION_TITLE, LOCK_SCREEN_BODY, {})
    return sum(answer is True for answer in answers)


AT_ONCE = 20  # devices sent to at the same time
SEND_S = 20   # for all of them; under the outbox's own limit (notify_outbox.SEND_TIMEOUT_S), so what was sent is kept


async def _send_all(rows: list[dict], title: str, body: str, extra: dict) -> list:
    """Each device's answer, in the order of `rows`. One that hasn't answered within SEND_S is "retry": a slow provider
    never holds up the other devices, or makes the notice go to them again."""
    from core import aws_development
    if aws_development.selected():
        return [None for _ in rows]  # No approved push destinations on the new development site.
    turn = asyncio.Semaphore(AT_ONCE)

    async def one(client, row):
        platform = (row.get("platform") or "").lower()
        try:
            async with turn:
                return await _sender(row)(client, row["device_token"], title, body, extra)
        except httpx.HTTPStatusError as e:  # web push raises for its error statuses
            logger.warning("push to %s device failed: %s", platform, e)
            return "retry" if _transient(e.response.status_code) else "refused"
        except Exception as e:  # network trouble: worth another go
            logger.warning("push to %s device failed: %s", platform, e)
            return "retry"

    async with httpx.AsyncClient(http2=True, timeout=10) as client:
        sends = [asyncio.ensure_future(one(client, row)) for row in rows]
        try:
            _, late = await asyncio.wait(sends, timeout=SEND_S)
        finally:  # also when this send itself is stopped
            for s in sends:
                s.cancel()
            await asyncio.gather(*sends, return_exceptions=True)
    if late:
        logger.warning("push: %d of %d device(s) had no answer in %d seconds", len(late), len(rows), SEND_S)
    return ["retry" if s.cancelled() else s.result() for s in sends]


async def send(db, user_ids: list[str], data: dict, tokens: list[str] | None = None) -> dict:
    """data: {"title", "message", "action_url", ...} as built by the send_push callers. `tokens` limits the send to
    those devices (a retry of the ones that failed). Returns what happened, for callers that retry (core.notify_outbox):
    {"devices", "delivered", "refused": refused for good, "retry": [device tokens worth trying again],
     "skipped": [platforms not configured]}.
    No devices, or none configured, is not a failure: there is nothing to retry.
    Only a message its sender marks `personal: True` (rewards, a dealer's own weekly summary) or builds at send time
    for an `audience` (a manager's weekly totals) goes as it is. Anything else is trading news: it goes only to those
    who still reach its `dealership_id` when it is sent, and to nobody when that is missing, as in a payload queued
    before the field existed (recipients.reaches; review of #1288). The detail endpoint checks each kind again."""
    if data.get("personal") is not True and not data.get("audience"):
        from notifications.recipients import reaches
        user_ids = [u for u in user_ids if await reaches(u, data.get("dealership_id"))]
    fresh_since = (datetime.now(timezone.utc) - timedelta(days=PUSH_BINDING_DAYS)).isoformat()
    query = {"user_id": {"$in": list(user_ids)}, "updated_at": {"$gte": fresh_since}}
    if tokens is not None:
        query["device_token"] = {"$in": list(tokens)}
    rows = await db.push_tokens.find(query, {"_id": 0}).to_list(None)
    summary = {"devices": len(rows), "delivered": 0, "refused": 0, "retry": [], "skipped": []}
    if not rows:
        return summary
    event = {"id": secrets.token_urlsafe(16), "user_ids": sorted({r["user_id"] for r in rows}),
             "data": data, "created_at": datetime.now(timezone.utc)}  # a datetime: the 30-day expiry index reads it
    await db[EVENTS].create_index("created_at", expireAfterSeconds=PUSH_BINDING_DAYS * 86400)  # in-process; no DB work
    await db[EVENTS].insert_one(event)
    (title, body), extra = await lock_screen(db, data), {"event_id": event["id"]}
    if data.get("app"):  # which of the site's two apps it belongs to: its icon, and the window a tap opens (#1562)
        extra["app"] = data["app"]
    skipped = set()
    for row, ok in zip(rows, await _send_all(rows, title, body, extra)):
        if ok is None:
            skipped.add((row.get("platform") or "").lower() or "android")
        elif ok is False:
            await db.push_tokens.delete_one({"device_token": row["device_token"]})
        elif ok == "refused":  # the provider turned it down for good (a bad payload, not the device)
            summary["refused"] += 1
        elif ok == "retry":
            summary["retry"].append(row["device_token"])
        else:
            summary["delivered"] += 1
    if skipped:
        logger.warning("Push skipped for %s: credentials not configured (see push_direct.py, web_push.py)",
                       ", ".join(sorted(skipped)))
    summary["skipped"] = sorted(skipped)
    return summary
