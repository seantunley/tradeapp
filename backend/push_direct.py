"""
Push notifications sent straight to Firebase (Android) and Apple (iOS). Device tokens live in Postgres
(`push_tokens` collection) and delivery needs no third party besides Google/Apple.

Android (FCM HTTP v1) — set in backend/.env:
    FCM_SERVICE_ACCOUNT_FILE  path to the Firebase service-account JSON (Firebase console > Project settings >
                              Service accounts > Generate new private key)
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
import json
import logging
import os
import time
from datetime import datetime, timedelta, timezone

import httpx
import jwt

logger = logging.getLogger(__name__)

_fcm: dict = {}   # cached OAuth token + project id
_apns: dict = {}  # cached provider JWT


async def register(db, *, user_id: str, platform: str, device_token: str) -> None:
    """One row per device; a device that signs in as another user moves to that user."""
    await db.push_tokens.update_one(
        {"device_token": device_token},
        {"$set": {"user_id": user_id, "platform": platform, "updated_at": datetime.now(timezone.utc).isoformat()},
         "$setOnInsert": {"created_at": datetime.now(timezone.utc).isoformat()}},
        upsert=True,
    )


def _fcm_token() -> tuple[str, str] | None:
    path = os.environ.get("FCM_SERVICE_ACCOUNT_FILE", "").strip()
    if not path:
        return None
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


async def _send_fcm(client: httpx.AsyncClient, token: str, title: str, body: str, data: dict) -> bool | None:
    auth = await asyncio.to_thread(_fcm_token)
    if not auth:
        return None
    access, project = auth
    # Same shape Expo's own push service uses, so expo-notifications exposes `data.action_url` on tap.
    payload = {"message": {
        "token": token,
        "notification": {"title": title, "body": body},
        "data": {k: str(v) for k, v in {**data, "title": title, "message": body, "body": json.dumps(data)}.items()},
        "android": {"priority": "high"},
    }}
    r = await client.post(f"https://fcm.googleapis.com/v1/projects/{project}/messages:send",
                          headers={"Authorization": f"Bearer {access}"}, json=payload)
    if r.status_code in (404, 410) or (r.status_code == 400 and "registration token" in r.text.lower()):
        return False  # token no longer valid
    if r.status_code >= 400:
        logger.warning("FCM send failed: %s %s", r.status_code, r.text[:200])
    return True


async def _send_apns(client: httpx.AsyncClient, token: str, title: str, body: str, data: dict) -> bool | None:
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
    if r.status_code >= 400:
        logger.warning("APNs send failed: %s %s", r.status_code, r.text[:200])
    return True


# A device that hasn't re-registered (the app does so at every launch and sign-in) for this long no longer gets
# pushes: a phone that was handed over or left signed out stops receiving the old account's alerts.
PUSH_BINDING_DAYS = 30
# What a lock screen shows. The details (vehicle, amounts) travel only in the data payload, which the app
# reads once it is open and signed in (PR #3 review, R3-2).
LOCK_SCREEN_BODY = "Open TradeAPP to see the details."


async def send(db, user_ids: list[str], data: dict) -> None:
    """data: {"title", "message", "action_url", ...} as built by server.send_push callers."""
    fresh_since = (datetime.now(timezone.utc) - timedelta(days=PUSH_BINDING_DAYS)).isoformat()
    rows = await db.push_tokens.find({"user_id": {"$in": list(user_ids)}, "updated_at": {"$gte": fresh_since}},
                                     {"_id": 0}).to_list(None)
    if not rows:
        return
    title, body = str(data.get("title") or "TradeAPP"), LOCK_SCREEN_BODY
    extra = {k: v for k, v in data.items() if k not in ("title", "message")}
    extra["detail"] = str(data.get("message") or data.get("body") or "")
    skipped = set()
    async with httpx.AsyncClient(http2=True, timeout=10) as client:
        for row in rows:
            platform = (row.get("platform") or "").lower()
            sender = _send_apns if platform == "ios" else _send_fcm
            try:
                ok = await sender(client, row["device_token"], title, body, extra)
            except Exception as e:
                logger.warning("push to %s device failed: %s", platform, e)
                continue
            if ok is None:
                skipped.add(platform or "android")
            elif ok is False:
                await db.push_tokens.delete_one({"device_token": row["device_token"]})
    if skipped:
        logger.warning("Push skipped for %s: credentials not configured (see backend/push_direct.py)", ", ".join(sorted(skipped)))
