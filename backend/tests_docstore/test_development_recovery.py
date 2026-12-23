"""Failure boundaries for routing, authenticated media and operator evidence."""
import asyncio
import functools
import hashlib
import hmac
import io
import json
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from contextvars import ContextVar
from threading import Thread

import pytest
from botocore.exceptions import ClientError, EndpointConnectionError

from core import field_crypto, r2, recovery_status as status, standby


def run_async(scenario):
    """Use the same plain pytest runner as the repository's CI shards."""
    @functools.wraps(scenario)
    def check(*args, **kwargs):
        return asyncio.run(scenario(*args, **kwargs))
    return check


@pytest.fixture(autouse=True)
def request_scope(monkeypatch):
    monkeypatch.setattr(status, "media_request", ContextVar("test_get", default=True))


@pytest.fixture
def reports(monkeypatch):
    now = int(time.time())
    run = str(now - 100) + "-" + "b" * 32
    docs = {k: {"kind": k, "ok": True, "version": 1, "run": run, "at": now - 10,
                "tables": 5, "rows": 200, "objects": 3, "mirrored": 2 if k != "copy" else 0}
            for k in ("copy", "verified", "restore")}
    objects = {}
    seen = []

    class Reader:
        def get_object(self, Bucket, Key):
            assert Bucket == "recovery-fixture"
            seen.append(Key)
            data = json.dumps(docs[Key[6:-5]]).encode() if Key.startswith("state/") else objects[Key]
            return {"ContentLength": len(data), "Body": io.BytesIO(data), "ContentType": "image/jpeg"}

    monkeypatch.setattr(status, "client", Reader)
    monkeypatch.setattr(status, "_pointer", None)
    monkeypatch.setattr(status, "_meter", {"served": 0, "errors": 0, "last_served": None})
    monkeypatch.setattr(status, "_cache", None)
    monkeypatch.setenv("RECOVERY_BUCKET", "recovery-fixture")
    monkeypatch.setenv("APP_STAGE", "development")
    monkeypatch.setenv("MEDIA_READ_FAILOVER", "enabled")
    return docs, objects, seen, now


def v2_reports(docs, now):
    run = docs["verified"]["run"]
    for kind in ("copy", "verified", "restore"):
        docs[kind].update(layout=2, transfer=dict(logical_bytes=8000, new_bytes=1000, uploaded_bytes=900,
                                                manifest_bytes=330, db_blocks=15, reused_blocks=13, fetched=1,
                                                filename="private-sentinel"))
        if kind != "copy":
            docs[kind]["mirror_index"] = "c" * 64
    docs["efficiency"] = dict(kind="efficiency", version=1, run=run, ok=True, at=now, points=2,
                              logical_bytes=16000, unique_bytes=9000, physical_bytes=6300,
                              mirror_bytes=400, marked_bytes=0, candidates=3, applied=False, key="private-sentinel")


def test_storage_scan_matches_verified_run_and_exposes_only_bounded_numbers(reports):
    docs, _, _, now = reports
    v2_reports(docs, now)
    row = status.report(now)
    assert row["status"] == "healthy" and row["recovery"]["storage_check"] == "reported"
    assert row["recovery"]["efficiency"]["unique_bytes"] == 9000
    assert row["recovery"]["transfer"]["reused_blocks"] == 13
    assert not any(value in json.dumps(row) for value in ("private-sentinel", docs["copy"]["run"], "c" * 64))
    docs["efficiency"]["run"] = str(now - 3600) + "-" + "a" * 32
    row = status.report(now)
    assert row["recovery"]["storage_check"] == "pending" and "efficiency" not in row["recovery"]
    assert row["status"] == "healthy" and row["recovery"]["transfer"]["fetched"] == 1
    assert status.report(now + status.GRACE)["recovery"]["storage_check"] == "unavailable"
    docs["restore"]["mirror_index"] = "f" * 64
    assert status.report(now)["status"] != "healthy"


@pytest.mark.parametrize("bad", [{"unique_bytes": 0}, {"unique_bytes": 16001}, {"ok": False},
                                 {"points": True}, {"marked_bytes": 10}, {"physical_bytes": 10**30}])
def test_unusable_storage_reading_never_claims_savings_or_invalidates_a_restore(reports, bad):
    docs, _, _, now = reports
    v2_reports(docs, now)
    docs["efficiency"].update(bad)
    row = status.report(now + status.GRACE)
    assert row["status"] == "healthy" and row["recovery"]["storage_check"] == "unavailable"
    assert "efficiency" not in row["recovery"]


def test_only_verified_members_are_read_from_shared_media(reports, monkeypatch):
    docs, objects, seen, now = reports
    photo = b"development jpeg"
    name = "photos/display/" + hashlib.sha256(photo).hexdigest()[:40]
    sealed = field_crypto.seal_bytes(photo, name)
    address = hashlib.sha256(sealed).hexdigest()
    location = "standby-objects/" + address
    objects[location] = sealed
    v2_reports(docs, now)
    verified = docs["verified"]
    index = "standby-sets/" + verified["run"]
    files = {hashlib.sha256(name.encode()).hexdigest(): address}
    objects[index] = json.dumps(dict(version=2, run=verified["run"], files=files)).encode()
    verified.update(mirrored=1, mirror_index=hashlib.sha256(objects[index]).hexdigest())
    assert status.mirror(name, field_crypto.KEYS) == (photo, "image/jpeg")
    assert seen == ["state/verified.json", index, location]
    with pytest.raises(RuntimeError):
        status.mirror("photos/display/" + "a" * 40, field_crypto.KEYS)
    assert len(seen) == 3
    objects[location] = sealed[:-1] + bytes([sealed[-1] ^ 1])
    with pytest.raises(RuntimeError):
        status.mirror(name, field_crypto.KEYS)
    objects[location] = sealed
    monkeypatch.setattr(status, "_pointer", None)
    objects[index] += b" "
    with pytest.raises(RuntimeError):
        status.mirror(name, field_crypto.KEYS)
    objects[index] = json.dumps(dict(version=2, run="other", files=files)).encode()
    verified["mirror_index"] = hashlib.sha256(objects[index]).hexdigest()
    with pytest.raises(RuntimeError):
        status.mirror(name, field_crypto.KEYS)
    assert seen.count(location) == 2


def test_only_current_cross_checked_evidence_is_green(reports):
    docs, _, _, now = reports
    assert status.report(now)["status"] == "healthy"
    assert status.report(now + status.FRESH)["status"] == "failed"
    assert status.report(now - 120)["status"] == "failed"
    docs["restore"]["ok"] = False
    failed = status.report(now)
    assert failed["status"] == "failed" and failed["recovery"]["rows"] == 200
    docs["restore"]["ok"] = True
    docs["verified"]["run"] = str(now - 200) + "-" + "a" * 32
    assert status.report(now)["status"] == "degraded"
    assert status.report(now + status.GRACE)["status"] == "failed"
    docs["verified"]["run"] = "bad"
    docs["copy"]["ok"] = False
    assert status.report(now)["status"] == "failed"
    assert "point" not in status.report(now)["recovery"]


@run_async
async def test_viewers_share_one_private_read_and_no_run_ids(reports):
    docs, _, seen, _ = reports
    one, two = await asyncio.gather(status.reading(), status.reading())
    assert one == two == await status.reading()
    assert len(seen) == 3
    assert docs["copy"]["run"] not in json.dumps(one)


@run_async
async def test_primary_outage_restoration_integrity_and_failback(reports, monkeypatch):
    docs, objects, seen, _ = reports
    photo = b"development jpeg"
    key = "display/" + hashlib.sha256(photo).hexdigest()[:40]
    path = "photos/" + key
    location = "mirror/" + docs["verified"]["run"] + "/" + path
    objects[location] = field_crypto.seal_bytes(photo, path)
    store = r2.R2Blobs("photos")

    def unavailable(*args):
        raise EndpointConnectionError(endpoint_url="https://example.invalid")

    monkeypatch.setattr(store, "_read", unavailable)
    with pytest.raises(EndpointConnectionError):
        token = status.media_request.set(False)
        try:
            await store.get(key)
        finally:
            status.media_request.reset(token)
    assert not seen
    assert await store.get(key) == (photo, "image/jpeg")
    assert seen == ["state/verified.json", location]
    with pytest.raises(EndpointConnectionError):
        await store.read(key)
    assert await r2._fetch(store, key, "") is None
    assert len(seen) == 2
    for corrupt in [field_crypto.seal_bytes(b"wrong", path), field_crypto.seal_bytes(photo, path + "x"),
                    objects[location][:-1]]:
        objects[location] = corrupt
        with pytest.raises(RuntimeError):
            await store.get(key)
    assert status._meter["errors"] == 3
    monkeypatch.setattr(store, "_read", lambda *args: (photo, "image/jpeg", "primary"))
    assert await store.get(key) == (photo, "image/jpeg")
    assert status._meter["served"] == 1
    monkeypatch.setattr(store, "_read", unavailable)
    monkeypatch.setenv("MEDIA_READ_FAILOVER", "off")
    with pytest.raises(EndpointConnectionError):
        await store.get(key)


@run_async
async def test_no_bypass_of_denial_absence_or_integrity_failure(reports, monkeypatch):
    _, _, seen, _ = reports
    store = r2.R2Blobs("photos")
    key = "display/" + "c" * 40
    for failure in (ClientError({"Error": {"Code": "AccessDenied"},
                                 "ResponseMetadata": {"HTTPStatusCode": 403}}, "GetObject"), ValueError()):
        def rejected(*args):
            raise failure
        monkeypatch.setattr(store, "_read", rejected)
        with pytest.raises(type(failure)):
            await store.get(key)
    monkeypatch.setattr(store, "_read", lambda *args: None)
    assert await store.get(key) is None
    assert not seen
    assert not status.eligible("photos/../" + key)
    assert not status.eligible("brand-assets/" + key)
    assert status.transient(ClientError({"Error": {"Code": "ServiceUnavailable"},
                                         "ResponseMetadata": {"HTTPStatusCode": 503}}, "GetObject"))


def test_expired_pointer_refuses_media(reports):
    _, _, seen, now = reports
    with pytest.raises(ValueError):
        status.current(now + status.FRESH)
    assert seen == ["state/verified.json"]


def test_failed_pointer_is_cached_without_blocking_reports(reports, monkeypatch):
    _, _, _, now = reports
    calls = []

    def unavailable(*args):
        assert not status._lock.locked()
        calls.append(1)
        raise ValueError()

    monkeypatch.setattr(status, "record", unavailable)
    for _ in range(3):
        with pytest.raises(ValueError):
            status.current(now)
    assert calls == [1]


def test_stage_advice_is_allowlisted(reports):
    docs, _, _, now = reports
    docs["copy"].update(ok=False, stage="database_snapshot")
    failure = status.report(now)
    assert "Database capture" in failure["source"] and "SELECT" in failure["recovery"]["action"]
    # Why the copy failed, when it says (#1499): only the known reasons, each with its own advice.
    docs["copy"].update(stage="media_snapshot", reason="limit_files")
    limited = status.report(now)["recovery"]
    assert limited["reason"] == "limit_files" and "MAX_FILES" in limited["action"]
    docs["copy"]["reason"] = "media"
    assert "quieter interval" in status.report(now)["recovery"]["action"]
    docs["copy"]["reason"] = "private-provider-message"
    assert status.report(now)["recovery"]["reason"] is None
    docs["copy"]["stage"] = "private-provider-message"
    assert "private-provider-message" not in json.dumps(status.report(now))
    docs.clear()
    missing = status.report(now)
    assert missing["status"] == "failed" and missing["source"] == "No valid backup report"
    assert "private" not in json.dumps(missing)


@run_async
async def test_two_http_stores_real_sdk_transport(monkeypatch):
    import botocore.session
    from botocore.config import Config

    data = b"photo served via real S3 protocol"
    key = "original/" + hashlib.sha256(data).hexdigest()[:40]
    sealed = field_crypto.seal_bytes(data, "photos/" + key)
    now = int(time.time())
    run = str(now) + "-" + "d" * 32
    report = json.dumps(dict(kind="verified", at=now, run=run, version=1, ok=True,
                             rows=1, objects=1, tables=1, mirrored=1)).encode()
    hits = []

    class Handler(BaseHTTPRequestHandler):
        def log_message(self, *args):
            pass

        def do_GET(self):
            hits.append(self.path)
            if self.server.primary:
                code = self.server.code
                body = sealed if code == 200 else b"<Error><Code>ServiceUnavailable</Code></Error>"
            else:
                code = 200
                body = report if self.path.endswith("verified.json") else sealed
            self.send_response(code)
            self.send_header("Content-Length", str(len(body)))
            self.send_header("Content-Type", "image/jpeg")
            self.end_headers()
            self.wfile.write(body)

    servers = [ThreadingHTTPServer(("127.0.0.1", 0), Handler) for _ in range(2)]
    for index, server in enumerate(servers):
        server.primary = index == 0
        Thread(target=server.serve_forever, daemon=True).start()
    primary, secondary = servers
    try:
        monkeypatch.setenv("R2_ENDPOINT", f"http://127.0.0.1:{primary.server_port}")
        monkeypatch.setenv("R2_ACCESS_KEY_ID", "local-test")
        monkeypatch.setenv("R2_SECRET_ACCESS_KEY", "local-test")
        monkeypatch.setenv("R2_BUCKET", "source")
        monkeypatch.setenv("RECOVERY_BUCKET", "backup")
        monkeypatch.setenv("MEDIA_READ_FAILOVER", "enabled")
        monkeypatch.setenv("APP_STAGE", "development")
        monkeypatch.setenv("NO_PROXY", "127.0.0.1")
        reader = botocore.session.get_session().create_client(
            "s3", region_name=status.REGION, endpoint_url=f"http://127.0.0.1:{secondary.server_port}",
            aws_access_key_id="local-test", aws_secret_access_key="local-test", config=Config(proxies={}))
        monkeypatch.setattr(status, "client", lambda: reader)
        monkeypatch.setattr(status, "_pointer", None)
        monkeypatch.setattr(status, "_meter", dict(served=0, errors=0, last_served=None))
        store = r2.R2Blobs("photos")
        for primary.code in (200, 503, 200):
            assert await store.get(key) == (data, "image/jpeg")
        assert hits == ["/source/photos/" + key] * 3 + ["/backup/state/verified.json",
                        "/backup/mirror/" + run + "/photos/" + key, "/source/photos/" + key]
        assert status._meter["served"] == 1
    finally:
        for server in servers:
            server.shutdown()
            server.server_close()


@run_async
async def test_standby_denies_unreviewed_routes_and_signs_its_revision(monkeypatch):
    received, sent = [], []

    async def app(scope, receive, send):
        received.append(scope["path"])

    async def send(item):
        sent.append(item)

    monkeypatch.setenv("TRADEAPP_SERVER_ROLE", "read-standby")
    monkeypatch.setenv("APP_STAGE", "production")
    with pytest.raises(RuntimeError):
        standby.enabled()
    monkeypatch.setenv("APP_STAGE", "development")
    monkeypatch.setenv("TRADEAPP_ORIGIN_MODE", "enforce")
    monkeypatch.setenv("STANDBY_PROOF_KEY", "a" * 64)
    monkeypatch.setenv("RAILWAY_PUBLIC_DOMAIN", "fixture.up.railway.app")
    monkeypatch.setenv("RAILWAY_GIT_COMMIT_SHA", "c" * 40)
    nonce = "b" * 32
    message = "\n".join(("read-standby-v1", "fixture.up.railway.app", "c" * 40, nonce))
    assert standby.proof(nonce) == hmac.digest(b"a" * 64, message.encode(), "sha256").hex()
    assert not standby.proof("bad")
    gate = standby.ReadGate(app)
    for method, path in (("GET", "/api/dealer/home-analytics"), ("POST", "/api/dealer/home-analytics"),
                         ("GET", "/api/live-listings"), ("POST", "/api/auth/login")):
        await gate({"type": "http", "method": method, "path": path}, None, send)
    assert received == ["/api/dealer/home-analytics"]
    assert [r["status"] for r in sent if "status" in r] == [503, 503, 503]
