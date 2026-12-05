"""CarTrust callback hardening (#184-#189): no key means 503; a separate callback secret; the timestamp always signed
(legacy body-only signatures only behind a development flag); a delivery applied once; the report link limited to
Kredo's storage and to a PDF; Kredo's addresses only, when listed."""
import asyncio
import base64
import hashlib
import hmac
import json
import os
import time
import uuid

import httpx
import pytest

os.environ.setdefault("JWT_SECRET", "test-only")
os.environ.setdefault("ADMIN_PASSWORD", "test-only")
os.environ.setdefault("DB_NAME", "unused")

URL = os.environ.get("DATABASE_URL")
pytestmark = pytest.mark.skipif(not URL, reason="DATABASE_URL not set (run via `npm run test:backend`)")
needs_db = pytestmark
BODY = b'{"vin":"WVWZZZ1KZAW000001","client_guid":"nope","status":"completed"}'


def sign(key: str, body: bytes, ts=None) -> str:
    msg = (f"{ts}.".encode() if ts is not None else b"") + body
    return base64.b64encode(hmac.new(key.encode(), msg, hashlib.sha256).digest()).decode()


@pytest.fixture
def cartrust(monkeypatch):
    from routes import cartrust
    for k in ("KREDO_CALLBACK_SECRET", "KREDO_CARTRUST_SKIP_HMAC", "KREDO_CARTRUST_LEGACY_SIGNATURES", "KREDO_CALLBACK_IPS",
              "KREDO_CARTRUST_PDF_HOSTS"):
        monkeypatch.delenv(k, raising=False)
    monkeypatch.setenv("KREDO_API_KEY", "api-key")
    return cartrust


# ---- signatures (#184, #187) ----

def test_the_timestamp_is_required_and_signed(cartrust):
    now = str(int(time.time()))
    verify = cartrust._verify_cartrust_signature
    assert verify(BODY, sign("api-key", BODY, now), timestamp=now)
    assert not verify(BODY, sign("api-key", BODY, now), timestamp="")             # no timestamp
    assert not verify(BODY, sign("api-key", BODY, "soon"), timestamp="soon")      # one that can't be read
    raw = hmac.new(b"api-key", BODY, hashlib.sha256)
    for legacy in (raw.hexdigest(), base64.b64encode(raw.digest()).decode()):    # body-only, hex and base64
        assert not verify(BODY, legacy, timestamp="")
        assert not verify(BODY, legacy, timestamp=now)


def test_legacy_signatures_only_behind_the_flag(cartrust, monkeypatch):
    raw = hmac.new(b"api-key", BODY, hashlib.sha256)
    monkeypatch.setenv("KREDO_CARTRUST_LEGACY_SIGNATURES", "true")
    assert cartrust._verify_cartrust_signature(BODY, raw.hexdigest())
    assert cartrust._verify_cartrust_signature(BODY, base64.b64encode(raw.digest()).decode())
    monkeypatch.setattr(cartrust, "IS_PRODUCTION", True)  # never in production
    assert not cartrust._verify_cartrust_signature(BODY, raw.hexdigest())


def test_a_separate_callback_secret_is_the_only_key(cartrust, monkeypatch):
    now = str(int(time.time()))
    monkeypatch.setenv("KREDO_CALLBACK_SECRET", "callback-secret")
    assert cartrust._verify_cartrust_signature(BODY, sign("callback-secret", BODY, now), timestamp=now)
    assert not cartrust._verify_cartrust_signature(BODY, sign("api-key", BODY, now), timestamp=now)


# ---- the report link (#186) ----

def test_only_https_links_on_the_allowed_hosts(cartrust, monkeypatch):
    refused = cartrust._pdf_link_refusal
    assert refused("https://kredo-reports.s3.af-south-1.amazonaws.com/r.pdf?X-Amz-Signature=x") is None
    assert "https" in refused("http://kredo-reports.s3.amazonaws.com/r.pdf")
    for url in ("https://169.254.169.254/latest/meta-data/", "https://evilamazonaws.com/r.pdf",
                "https://amazonaws.com.evil.example/r.pdf", "https://localhost/r.pdf", "file:///etc/passwd"):
        assert refused(url), url
    assert refused("https://x.s3.amazonaws.com:8443/r.pdf")
    monkeypatch.setenv("KREDO_CARTRUST_PDF_HOSTS", "reports.kredo.example")
    assert refused("https://reports.kredo.example/r.pdf") is None
    assert refused("https://x.s3.amazonaws.com/r.pdf")


def _download(cartrust, monkeypatch, handler):
    monkeypatch.setattr(cartrust, "_PDF_TRANSPORT", httpx.MockTransport(handler))
    return asyncio.run(cartrust._fetch_and_host_cartrust_pdf("S1", "https://x.s3.amazonaws.com/r.pdf"))


def _refusal(cartrust, monkeypatch, handler) -> str:
    with pytest.raises(cartrust.CartrustPdfRefused) as e:
        _download(cartrust, monkeypatch, handler)
    return str(e.value)


def test_the_download_must_be_a_pdf_no_bigger_than_the_cap_and_never_redirected(cartrust, monkeypatch):
    pdf = b"%PDF-1.7 report"
    ok = _download(cartrust, monkeypatch, lambda r: httpx.Response(200, content=pdf, headers={"content-type": "application/pdf"}))
    assert base64.b64decode(ok["pdf_b64"]) == pdf and ok["size_bytes"] == len(pdf)
    assert "redirects" in _refusal(cartrust, monkeypatch, lambda r: httpx.Response(
        302, headers={"location": "http://169.254.169.254/latest/meta-data/"}))
    assert "PDF" in _refusal(cartrust, monkeypatch, lambda r: httpx.Response(
        200, content=b"<html>hi</html>", headers={"content-type": "text/html"}))
    assert "PDF" in _refusal(cartrust, monkeypatch, lambda r: httpx.Response(   # a PDF type, but not a PDF
        200, content=b"not a pdf", headers={"content-type": "binary/octet-stream"}))
    big = b"%PDF" + b"0" * (10 * 1024 * 1024)

    async def stream():  # no Content-Length: the cap is applied while reading
        for i in range(0, len(big), 1 << 20):
            yield big[i:i + (1 << 20)]
    assert "10 MB" in _refusal(cartrust, monkeypatch, lambda r: httpx.Response(
        200, content=stream(), headers={"content-type": "application/pdf"}))
    assert "10 MB" in _refusal(cartrust, monkeypatch, lambda r: httpx.Response(
        200, content=b"%PDF", headers={"content-type": "application/pdf", "content-length": str(len(big))}))


# ---- through the app ----

def run_app(monkeypatch, scenario):
    import docstore
    import server
    from conftest import use_test_db
    from docstore import AsyncIOMotorClient

    async def go():
        client = AsyncIOMotorClient(URL)
        db = client[f"t_{uuid.uuid4().hex[:10]}"]
        use_test_db(monkeypatch, db)
        api = httpx.AsyncClient(transport=httpx.ASGITransport(app=server.app), base_url="http://t")
        try:
            return await scenario(db, api)
        finally:
            await api.aclose()
            pool = await client._pool.get()
            async with pool.acquire() as c:
                await c.execute(f'DROP SCHEMA IF EXISTS "{db._schema}" CASCADE')
            await client._pool.close()
            await docstore.close_loop_pools()

    return asyncio.run(go())


def signed_headers(cartrust, key="api-key", body=BODY, **extra):
    now = str(int(time.time()))
    return {cartrust.CARTRUST_TIMESTAMP_HEADER: now, cartrust.CARTRUST_HMAC_HEADER: sign(key, body, now), **extra}


@needs_db
def test_no_key_means_503_and_nothing_stored(cartrust, monkeypatch):
    monkeypatch.delenv("KREDO_API_KEY")

    async def scenario(db, api):
        r = await api.post("/api/kredo/cartrust/callback", content=BODY, headers=signed_headers(cartrust))
        return r.status_code, r.json(), await db.cartrust_unmatched_callbacks.count_documents({})

    code, body, stored = run_app(monkeypatch, scenario)
    assert code == 503 and body["detail"] == "CarTrust callbacks are not configured on this server"
    assert stored == 0


@needs_db
def test_a_delivery_is_applied_once(cartrust, monkeypatch):
    async def scenario(db, api):
        h = signed_headers(cartrust)
        first = await api.post("/api/kredo/cartrust/callback", content=BODY, headers=h)
        again = await api.post("/api/kredo/cartrust/callback", content=BODY, headers=h)
        return first.json(), again.status_code, again.json(), await db.cartrust_unmatched_callbacks.count_documents({})

    first, code, again, stored = run_app(monkeypatch, scenario)
    assert first.get("quarantined") is True              # applied: no order with this client_guid
    assert code == 200 and again == {"ok": True, "duplicate": True}
    assert stored == 1                                   # the replay changed nothing


@needs_db
def test_a_refused_report_link_fails_the_report_with_a_plain_reason(cartrust, monkeypatch):
    async def scenario(db, api):
        await db.vin_report_orders.insert_one({"id": "A", "report_type": "kredo_cartrust", "kredo_client_guid": "g-a",
                                               "status": "pending", "dealership_id": "D1"})
        body = json.dumps({"client_guid": "g-a", "status": "completed",
                           "download_url": "http://169.254.169.254/latest/meta-data/"}).encode()
        await api.post("/api/kredo/cartrust/callback", content=body, headers=signed_headers(cartrust, body=body))
        return await db.vin_report_orders.find_one({"id": "A"}, {"_id": 0})

    order = run_app(monkeypatch, scenario)
    assert order["status"] == "failed" and order["error"] == "The report link isn't https."
    assert order["result_data"]["pdf_b64"] is None


@needs_db
def test_kredo_addresses_only_when_listed(cartrust, monkeypatch):
    import governance
    monkeypatch.setattr(governance, "TRUSTED_PROXY_HOPS", 1)  # one proxy (Railway's edge) in front, as deployed

    async def scenario(db, api):
        cb = "/api/kredo/cartrust/callback"
        unlisted = await api.post(cb, content=BODY, headers={"x-forwarded-for": "198.51.100.7"})
        open_ = await api.post(cb, content=BODY, headers={"x-forwarded-for": "198.51.100.7"})  # still unset
        monkeypatch.setenv("KREDO_CALLBACK_IPS", "203.0.113.9, 203.0.113.10")
        other = await api.post(cb, content=BODY, headers={"x-forwarded-for": "198.51.100.7"})
        spoofed = await api.post(cb, content=BODY, headers={"x-forwarded-for": "203.0.113.9, 198.51.100.7"})
        listed_unsigned = await api.post(cb, content=BODY, headers={"x-forwarded-for": "203.0.113.9"})
        listed = await api.post(cb, content=BODY, headers=signed_headers(cartrust, **{"x-forwarded-for": "203.0.113.10"}))
        return [r.status_code for r in (unlisted, open_, other, spoofed, listed_unsigned, listed)]

    unlisted, open_, other, spoofed, listed_unsigned, listed = run_app(monkeypatch, scenario)
    assert unlisted == open_ == 401           # no list: any address reaches the signature check, as before
    assert other == 403 and spoofed == 403    # the caller's own X-Forwarded-For entry doesn't count
    assert listed_unsigned == 401 and listed == 200
