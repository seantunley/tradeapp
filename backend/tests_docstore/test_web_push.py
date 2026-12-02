"""#178: web push. Only browser push services are ever sent to, the payload decrypts for the browser it was
encrypted for (RFC 8291), the VAPID header verifies with the public key the app subscribes with, and a gone
subscription is reported so it can be deleted."""
import asyncio
import base64
import json

import http_ece
import jwt
import pytest
from cryptography.hazmat.primitives.asymmetric import ec
from cryptography.hazmat.primitives.serialization import Encoding, PublicFormat

import web_push


def _b64(b: bytes) -> str:
    return base64.urlsafe_b64encode(b).rstrip(b"=").decode()


def _browser(endpoint="https://fcm.googleapis.com/fcm/send/abc123"):
    """A browser's key pair and its PushSubscription JSON."""
    key = ec.generate_private_key(ec.SECP256R1())
    auth = b"0123456789abcdef"
    pub = key.public_key().public_bytes(Encoding.X962, PublicFormat.UncompressedPoint)
    return key, auth, json.dumps({"endpoint": endpoint, "keys": {"p256dh": _b64(pub), "auth": _b64(auth)}})


@pytest.fixture
def vapid(monkeypatch):
    key = ec.generate_private_key(ec.SECP256R1())
    raw = key.private_numbers().private_value.to_bytes(32, "big")
    monkeypatch.setenv("WEB_PUSH_VAPID_PRIVATE_KEY", _b64(raw))
    monkeypatch.setenv("WEB_PUSH_CONTACT", "mailto:ops@example.com")
    web_push._vapid.cache_clear()
    yield key
    web_push._vapid.cache_clear()


def test_only_browser_push_services():
    ok = ["https://fcm.googleapis.com/fcm/send/x", "https://updates.push.services.mozilla.com/wpush/v2/x",
          "https://web.push.apple.com/QX", "https://wns2-par02p.notify.windows.com/w/?token=x"]
    bad = ["http://fcm.googleapis.com/x", "https://fcm.googleapis.com.evil.example/x", "https://evil.example/fcm",
           "https://user:pw@fcm.googleapis.com/x", "https://fcm.googleapis.com:8443/x", "https://169.254.169.254/",
           "https://localhost/push", "https://notify.windows.com.attacker.net/x"]
    assert all(web_push.allowed_endpoint(u) for u in ok)
    assert not any(web_push.allowed_endpoint(u) for u in bad)


def test_subscription_checked():
    _, _, sub = _browser()
    assert set(web_push.parse_subscription(sub)) == {"endpoint", "keys"}
    for broken in ["not json", "{}", json.dumps({"endpoint": "https://fcm.googleapis.com/x", "keys": {}}),
                   _browser("https://evil.example/x")[2],
                   json.dumps({"endpoint": "https://fcm.googleapis.com/x", "keys": {"p256dh": _b64(b"short"), "auth": _b64(b"x" * 16)}})]:
        with pytest.raises(ValueError):
            web_push.parse_subscription(broken)


def test_payload_decrypts_for_the_browser_only():
    key, auth, sub = _browser()
    body = web_push.encrypt(b'{"event_id":"e1"}', web_push.parse_subscription(sub))
    assert http_ece.decrypt(body, private_key=key, auth_secret=auth, version="aes128gcm") == b'{"event_id":"e1"}'
    other, _, _ = _browser()
    with pytest.raises(Exception):
        http_ece.decrypt(body, private_key=other, auth_secret=auth, version="aes128gcm")


def test_off_without_keys(monkeypatch):
    monkeypatch.delenv("WEB_PUSH_VAPID_PRIVATE_KEY", raising=False)
    web_push._vapid.cache_clear()
    assert web_push.public_key() is None
    assert asyncio.run(web_push.send(None, _browser()[2], "t", "b", {})) is None  # not configured: skipped


class _Client:
    def __init__(self, status):
        self.status, self.sent = status, []

    async def post(self, url, content, headers):
        self.sent.append((url, content, headers))

        class R:
            status_code = self.status

            def raise_for_status(self):
                if self.status_code >= 400:
                    raise RuntimeError(self.status_code)
        return R()


def test_send(vapid):
    key, auth, sub = _browser()
    client = _Client(201)
    assert asyncio.run(web_push.send(client, sub, "TradeAPP", "You have a new update.", {"event_id": "e9"})) is True
    url, content, headers = client.sent[0]
    assert url == "https://fcm.googleapis.com/fcm/send/abc123" and headers["Content-Encoding"] == "aes128gcm"
    payload = json.loads(http_ece.decrypt(content, private_key=key, auth_secret=auth, version="aes128gcm"))
    assert payload == {"title": "TradeAPP", "body": "You have a new update.", "event_id": "e9"}  # generic text only
    token, pub = headers["Authorization"].removeprefix("vapid t=").split(", k=")
    assert pub == web_push.public_key()
    raw = base64.urlsafe_b64decode(pub + "=" * (-len(pub) % 4))
    claims = jwt.decode(token, ec.EllipticCurvePublicKey.from_encoded_point(ec.SECP256R1(), raw), algorithms=["ES256"],
                        audience="https://fcm.googleapis.com")
    assert claims["sub"] == "mailto:ops@example.com"
    assert asyncio.run(web_push.send(_Client(410), sub, "t", "b", {})) is False   # gone: the caller deletes it
    assert asyncio.run(web_push.send(_Client(404), sub, "t", "b", {})) is False
    with pytest.raises(RuntimeError):
        asyncio.run(web_push.send(_Client(500), sub, "t", "b", {}))               # logged by the caller, kept
