"""Android push: the lime accent always, the full-colour logo as the notification's image only from a valid https
PUSH_IMAGE_URL (FCM has no large-icon field; the status-bar icon is the app's white silhouette)."""
import asyncio
import os

from test_api_core import pytestmark  # noqa: F401  (skip without a database: push_direct loads the app's settings)


class _Resp:
    status_code = 200
    text = ""


class _Client:
    def __init__(self):
        self.sent = []

    async def post(self, url, headers=None, json=None):
        self.sent.append(json)
        return _Resp()


def _send(monkeypatch, image):
    os.environ.setdefault("JWT_SECRET", "test-only")
    os.environ.setdefault("ADMIN_PASSWORD", "test-only")
    os.environ.setdefault("DB_NAME", "unused")
    import server  # noqa: F401  (loads the app's settings first)
    import push_direct
    monkeypatch.setattr(push_direct, "_fcm_token", lambda: ("access", "project"))
    if image is None:
        monkeypatch.delenv("PUSH_IMAGE_URL", raising=False)
    else:
        monkeypatch.setenv("PUSH_IMAGE_URL", image)
    client = _Client()
    asyncio.run(push_direct._send_fcm(client, "tok", "Title", "Body", {"event_id": "e1"}))
    return client.sent[0]["message"]["android"]


def test_android_push_has_the_accent_and_the_logo_image_when_configured(monkeypatch):
    logo = "https://tradeapp.example/icons/icon-192.png"
    android = _send(monkeypatch, logo)
    assert android == {"priority": "high", "notification": {"color": "#B0F800", "image": logo}}


def test_no_image_without_a_valid_https_url(monkeypatch):
    for value in (None, "", "http://tradeapp.example/icons/icon-192.png", "javascript:alert(1)", "https://" + "x" * 600):
        android = _send(monkeypatch, value)
        assert android["notification"] == {"color": "#B0F800"}, value
        assert android["priority"] == "high"
