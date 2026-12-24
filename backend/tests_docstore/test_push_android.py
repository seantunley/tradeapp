"""Android push: the lime accent always, the full-colour logo as the notification's image only from a valid https
PUSH_IMAGE_URL (FCM has no large-icon field; the status-bar icon is the app's white silhouette)."""
import asyncio
import os
from datetime import datetime, timezone

from test_api_core import pytestmark, run  # noqa: F401  (skip without a database: push_direct loads the app's settings)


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
    assert android == {"priority": "high", "notification": {"color": "#22C78A", "image": logo}}


def test_a_slow_provider_is_retried_alone_and_nobody_is_pushed_twice(monkeypatch):
    """L47: three devices whose provider never answers used up the outbox's limit for the whole notice, and each retry
    pushed the one that works again, up to ten times. Times here are scaled down 100 times."""
    async def scenario(api, tokens, db):
        import push_direct
        from core import notify_outbox
        now = datetime.now(timezone.utc).isoformat()
        await db.push_tokens.insert_many([{"user_id": "ua", "device_token": t, "platform": "android", "updated_at": now}
                                          for t in ("h1", "h2", "h3", "phone")])
        got, stopped = [], []

        async def provider(_client, token, *_):
            got.append(token)
            if token != "phone":
                try:
                    await asyncio.sleep(60)
                except asyncio.CancelledError:
                    stopped.append(token)
                    raise
            return True
        monkeypatch.setattr(push_direct, "_send_fcm", provider)
        monkeypatch.setattr(push_direct, "SEND_S", 0.2, raising=False)
        monkeypatch.setattr(notify_outbox, "SEND_TIMEOUT_S", 3)
        monkeypatch.setattr(notify_outbox, "kick", lambda: None)
        await notify_outbox.enqueue("slow", "push", ["ua"], {"title": "New Cover Offer", "message": "m", "dealership_id": "DA"})
        for _ in range(3):
            await db.notify_outbox.update_many({}, {"$set": {"next_at": "2000-01-01T00:00:00+00:00"}})
            await notify_outbox.drain()
        row = await db.notify_outbox.find_one({"id": "slow"}, {"_id": 0})
        return got, stopped, row

    got, stopped, row = run(monkeypatch, scenario)
    assert got.count("phone") == 1 and got.count("h1") == 3 and len(stopped) == 9
    assert row["status"] == "pending" and sorted(row["payload"]["tokens"]) == ["h1", "h2", "h3"]
    assert row["last_error"] == "3 device(s) to try again"


def test_no_image_without_a_valid_https_url(monkeypatch):
    for value in (None, "", "http://tradeapp.example/icons/icon-192.png", "javascript:alert(1)", "https://" + "x" * 600):
        android = _send(monkeypatch, value)
        assert android["notification"] == {"color": "#22C78A"}, value
        assert android["priority"] == "high"
