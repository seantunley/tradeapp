"""
Push notifications to the web app (#178): the Web Push protocol (RFC 8030), payload encrypted for the browser
(RFC 8291, aes128gcm) and the sender identified with VAPID (RFC 8292). The browser's subscription is stored in
`push_tokens` like a phone's device token (platform "web"), bound to the signed-in user (push_direct.register).

Set in backend/.env:
    WEB_PUSH_VAPID_PRIVATE_KEY  the VAPID private key: the raw P-256 scalar, base64url (the format web-push tools print).
                                The public key the browser needs is derived from it (GET /api/push/web-key).
    WEB_PUSH_CONTACT            mailto: or https: contact the push services can reach (required by VAPID).
Without both, web push is off: the key endpoint returns null and the app hides the option.

The server only ever sends to the browser push services below, never to another URL a client supplied (SSRF).
"""
from __future__ import annotations

import base64
import json
import os
import time
from functools import lru_cache
from typing import Optional
from urllib.parse import urlsplit

import http_ece
import jwt
from cryptography.hazmat.primitives.asymmetric import ec
from cryptography.hazmat.primitives.serialization import Encoding, PublicFormat

# Chrome, Edge (old), Opera, Brave, Samsung: Google. Firefox: Mozilla. Safari (macOS, iOS home-screen apps): Apple.
# Edge: Microsoft WNS.
PUSH_SERVICES = ("fcm.googleapis.com", "android.googleapis.com", "push.services.mozilla.com", "push.apple.com",
                 "notify.windows.com")
TTL_SECONDS = 24 * 3600  # a browser offline longer than a day misses the push; the update is still in the app


def _b64d(s: str) -> bytes:
    return base64.urlsafe_b64decode(s + "=" * (-len(s) % 4))


def _b64e(b: bytes) -> str:
    return base64.urlsafe_b64encode(b).rstrip(b"=").decode()


def allowed_endpoint(url: str) -> bool:
    u = urlsplit(url)
    host = (u.hostname or "").lower()
    return (u.scheme == "https" and not u.username and not u.password and u.port in (None, 443)
            and any(host == d or host.endswith("." + d) for d in PUSH_SERVICES))


def parse_subscription(token: str) -> dict:
    """The browser's PushSubscription JSON, checked and reduced to what sending needs. ValueError if unusable."""
    try:
        sub = json.loads(token)
        endpoint, p256dh, auth = sub["endpoint"], sub["keys"]["p256dh"], sub["keys"]["auth"]
        ua_key, secret = _b64d(p256dh), _b64d(auth)
    except (ValueError, KeyError, TypeError) as e:
        raise ValueError("not a push subscription") from e
    if not isinstance(endpoint, str) or len(endpoint) > 2048 or not allowed_endpoint(endpoint):
        raise ValueError("push endpoint is not a known browser push service")
    if len(ua_key) != 65 or ua_key[0] != 4 or len(secret) != 16:
        raise ValueError("push subscription keys are malformed")
    return {"endpoint": endpoint, "keys": {"p256dh": p256dh, "auth": auth}}


@lru_cache(maxsize=1)
def _vapid() -> Optional[tuple[ec.EllipticCurvePrivateKey, str]]:
    raw = os.environ.get("WEB_PUSH_VAPID_PRIVATE_KEY", "").strip()
    if not raw or not os.environ.get("WEB_PUSH_CONTACT", "").strip():
        return None
    key = ec.derive_private_key(int.from_bytes(_b64d(raw), "big"), ec.SECP256R1())
    return key, _b64e(key.public_key().public_bytes(Encoding.X962, PublicFormat.UncompressedPoint))


def public_key() -> Optional[str]:
    """The VAPID public key the browser subscribes with, or None when web push is off."""
    v = _vapid()
    return v[1] if v else None


def encrypt(payload: bytes, sub: dict) -> bytes:
    """The payload encrypted for this subscription (RFC 8291), with a new sender key each time."""
    return http_ece.encrypt(payload, salt=os.urandom(16), private_key=ec.generate_private_key(ec.SECP256R1()),
                            dh=_b64d(sub["keys"]["p256dh"]), auth_secret=_b64d(sub["keys"]["auth"]),
                            version="aes128gcm")


def _vapid_header(endpoint: str) -> str:
    key, pub = _vapid()
    u = urlsplit(endpoint)
    contact = os.environ.get("WEB_PUSH_CONTACT", "").strip()
    token = jwt.encode({"aud": f"{u.scheme}://{u.netloc}", "exp": int(time.time()) + 12 * 3600, "sub": contact},
                       key, algorithm="ES256")
    return f"vapid t={token}, k={pub}"


async def send(client, token: str, title: str, body: str, data: dict) -> Optional[bool]:
    """push_direct's sender contract: True sent, False the subscription is gone (delete it), None not configured.
    Other failures raise and are logged by the caller."""
    if not _vapid():
        return None
    sub = parse_subscription(token)  # stored ones were checked at registration; checked again before any request
    payload = json.dumps({"title": title, "body": body, **data}).encode()
    r = await client.post(sub["endpoint"], content=encrypt(payload, sub), headers={
        "Authorization": _vapid_header(sub["endpoint"]), "Content-Encoding": "aes128gcm",
        "Content-Type": "application/octet-stream", "TTL": str(TTL_SECONDS), "Urgency": "normal"})
    if r.status_code in (404, 410):
        return False
    r.raise_for_status()
    return True
