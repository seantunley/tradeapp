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


def test_a_timestamp_that_isnt_a_finite_number_is_refused(cartrust):
    # NaN compares false with everything, so "nan" would pass any age check if it were read as a time.
    for ts in ("nan", "NaN", "inf", "-inf", "1e400"):
        assert not cartrust._verify_cartrust_signature(BODY, sign("api-key", BODY, ts), timestamp=ts), ts
        assert cartrust._signed_at(ts) is None


def test_the_replay_key_is_what_was_signed_not_how_the_header_was_written(cartrust):
    now = str(int(time.time()))
    sig = sign("api-key", BODY, now)
    for form in (sig, f"sha256={sig}", f"SHA256={sig}", f"  {sig} ", f"sha256= {sig}"):
        assert cartrust._verify_cartrust_signature(BODY, form, timestamp=now), form
    assert cartrust._delivery_key(BODY, now) != cartrust._delivery_key(BODY + b" ", now)
    assert cartrust._delivery_key(BODY, now) != cartrust._delivery_key(BODY, str(int(now) + 1))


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
    assert "password" in refused("https://user:pw@x.s3.amazonaws.com/r.pdf")
    # Unset: Amazon S3 only, not the rest of amazonaws.com
    assert refused("https://x.s3.amazonaws.com/r.pdf") is None and refused("https://s3.af-south-1.amazonaws.com/b/r.pdf") is None
    for url in ("https://abc.execute-api.af-south-1.amazonaws.com/r.pdf", "https://ec2-1-2-3-4.compute-1.amazonaws.com/r.pdf",
                "https://s3.evil.execute-api.us-east-1.amazonaws.com/r.pdf"):
        assert refused(url), url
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


def test_a_download_that_may_pass_is_told_apart_from_a_refusal(cartrust, monkeypatch):
    def down(r):
        raise httpx.ConnectError("no route", request=r)
    for handler in (lambda r: httpx.Response(503), lambda r: httpx.Response(429), down):
        with pytest.raises(cartrust.CartrustPdfUnavailable):  # Kredo's retry tries again
            _download(cartrust, monkeypatch, handler)
    for code in (403, 404):  # for good: the link expired or is wrong
        assert str(code) in _refusal(cartrust, monkeypatch, lambda r, c=code: httpx.Response(c))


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
    assert code == 503 and body["detail"] == "Ownership report callbacks are not configured on this server"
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
def test_equivalent_signature_headers_are_one_delivery(cartrust, monkeypatch):
    async def scenario(db, api):
        h = signed_headers(cartrust)
        sig = h[cartrust.CARTRUST_HMAC_HEADER]
        codes = []
        for form in (f"sha256={sig}", sig, f"  {sig} ", f"SHA256= {sig}"):
            r = await api.post("/api/kredo/cartrust/callback", content=BODY, headers={**h, cartrust.CARTRUST_HMAC_HEADER: form})
            codes.append((r.status_code, r.json()))
        return codes, await db.cartrust_unmatched_callbacks.count_documents({})

    codes, stored = run_app(monkeypatch, scenario)
    assert codes[0][0] == 200 and codes[0][1]["quarantined"]
    assert codes[1:] == [(200, {"ok": True, "duplicate": True})] * 3
    assert stored == 1


def _pdf_order(oid, guid):
    return {"id": oid, "report_type": "kredo_cartrust", "kredo_client_guid": guid, "status": "pending", "dealership_id": "D1"}


@needs_db
def test_a_duplicate_arriving_while_the_first_is_applied_is_told_to_retry(cartrust, monkeypatch):
    async def scenario(db, api):
        await db.vin_report_orders.insert_one(_pdf_order("A", "g-a"))
        body = json.dumps({"client_guid": "g-a", "status": "completed", "download_url": "https://x.s3.amazonaws.com/r.pdf"}).encode()
        h = signed_headers(cartrust, body=body)
        entered, release, fetches = asyncio.Event(), asyncio.Event(), []

        async def slow_fetch(_ref, url):
            fetches.append(url)
            entered.set()
            await release.wait()
            return {"pdf_b64": "JVBERi0=", "size_bytes": 5}
        monkeypatch.setattr(cartrust, "_fetch_and_host_cartrust_pdf", slow_fetch)
        cb = "/api/kredo/cartrust/callback"
        first = asyncio.create_task(api.post(cb, content=body, headers=h))
        await asyncio.wait_for(entered.wait(), 10)
        during = await api.post(cb, content=body, headers=h)      # the same delivery, while the first is mid-apply
        release.set()
        first = await first
        after = await api.post(cb, content=body, headers=h)       # the same delivery, once applied
        return during, first, after, fetches, await db.vin_report_orders.find_one({"id": "A"}, {"_id": 0})

    during, first, after, fetches, row = run_app(monkeypatch, scenario)
    assert during.status_code == 503 and during.headers.get("retry-after")
    assert first.status_code == 200 and first.json()["status"] == "completed"
    assert after.status_code == 200 and after.json() == {"ok": True, "duplicate": True}
    assert len(fetches) == 1 and row["status"] == "completed"


@needs_db
def test_kredo_signed_variants_of_one_callback_are_one_delivery_on_a_matched_order(cartrust, monkeypatch):
    """#459 re-review: Kredo signs the canonical JSON (#458), so the same callback may arrive formatted differently,
    with non-ASCII escaped or not, and with any `hmac` object. Concurrently and after it was applied, every variant is
    the same delivery: one PDF fetch, one completed order. A delivery applied, or still being applied, under the old
    raw-body key (before #459) is honoured too."""
    async def scenario(db, api):
        await db.vin_report_orders.insert_one(_pdf_order("B", "g-b"))
        fields = {"client_guid": "g-b", "status": "completed", "download_url": "https://x.s3.amazonaws.com/r.pdf",
                  "cartrust_json": '{"owner":"Zoë"}'}
        now = str(int(time.time()))
        canonical = json.dumps(fields, separators=(",", ":"), sort_keys=True, ensure_ascii=False).encode()
        h = {cartrust.CARTRUST_TIMESTAMP_HEADER: now, cartrust.CARTRUST_HMAC_HEADER: sign("api-key", canonical, now)}
        variants = [json.dumps({**fields, "hmac": {"n": i}}, indent=i or None, ensure_ascii=bool(i % 2)).encode()
                    for i in range(3)]
        entered, release, fetches = asyncio.Event(), asyncio.Event(), []

        async def slow_fetch(_ref, url):
            fetches.append(url)
            entered.set()
            await release.wait()
            return {"pdf_b64": "JVBERi0=", "size_bytes": 5}
        monkeypatch.setattr(cartrust, "_fetch_and_host_cartrust_pdf", slow_fetch)
        cb = "/api/kredo/cartrust/callback"
        first = asyncio.create_task(api.post(cb, content=variants[0], headers=h))
        await asyncio.wait_for(entered.wait(), 10)
        during = await api.post(cb, content=variants[1], headers=h)   # another format, while the first applies
        release.set()
        first = await first
        after = await api.post(cb, content=variants[2], headers=h)    # a third format, once applied
        row = await db.vin_report_orders.find_one({"id": "B"}, {"_id": 0})

        # Before #459 a delivery's key was its raw body: one applied, or being applied, under that key still counts.
        old = json.dumps({"client_guid": "nope-old", "status": "completed"}).encode()
        oh = signed_headers(cartrust, body=old)
        ts = oh[cartrust.CARTRUST_TIMESTAMP_HEADER]
        await db.cartrust_callback_deliveries.insert_one({"_id": cartrust._delivery_key(old, ts), "state": "processing",
                                                          "lease_until": "2999-01-01T00:00:00+00:00"})
        in_flight = await api.post(cb, content=old, headers=oh)
        await db.cartrust_callback_deliveries.update_one({"_id": cartrust._delivery_key(old, ts)}, {"$set": {"state": "applied"}})
        replay = await api.post(cb, content=old, headers=oh)

        # An old-key claim whose process died (lease ran out): taken over once, the old holder fenced off.
        import docstore
        from fastapi import HTTPException
        dead = json.dumps({"client_guid": "nope-dead", "status": "completed"}).encode()
        dh = signed_headers(cartrust, body=dead)
        dead_key = cartrust._delivery_key(dead, dh[cartrust.CARTRUST_TIMESTAMP_HEADER])
        await db.cartrust_callback_deliveries.insert_one({"_id": dead_key, "state": "processing", "lease_token": "old",
                                                          "lease_until": "2000-01-01T00:00:00+00:00"})
        recovered = await api.post(cb, content=dead, headers=dh)
        try:  # the dead process's claim can never commit now
            async with docstore.transaction(db):
                await cartrust._mark_applied((dead_key, "old"))
            fenced = None
        except HTTPException as e:
            fenced = e.status_code
        dead_again = await api.post(cb, content=dead, headers=dh)
        return (during.status_code, first.status_code, after.json(), fetches, row["status"],
                in_flight.status_code, replay.json(), recovered.json().get("quarantined"), fenced, dead_again.json(),
                await db.cartrust_unmatched_callbacks.count_documents({}))

    (during, first, after, fetches, status, in_flight, replay, recovered, fenced, dead_again,
     quarantined) = run_app(monkeypatch, scenario)
    assert during == 503 and first == 200 and after == {"ok": True, "duplicate": True}
    assert len(fetches) == 1 and status == "completed"
    assert in_flight == 503 and replay == {"ok": True, "duplicate": True}
    assert recovered is True and fenced == 503 and dead_again == {"ok": True, "duplicate": True}
    assert quarantined == 1                                 # only the recovered delivery was applied, once


@needs_db
def test_a_claim_left_by_a_crash_is_taken_over_once_its_lease_runs_out(cartrust, monkeypatch):
    import docstore
    from fastapi import HTTPException

    async def scenario(db, api):
        h = signed_headers(cartrust)
        cb = "/api/kredo/cartrust/callback"
        crashed = await cartrust._claim_delivery(cartrust._canonical(cartrust._strict_json(BODY)),
                                                 h[cartrust.CARTRUST_TIMESTAMP_HEADER])  # claimed, then the process died
        held = await api.post(cb, content=BODY, headers=h)                                   # lease still running
        await db.cartrust_callback_deliveries.update_one({"_id": crashed[0]}, {"$set": {"lease_until": "2000-01-01T00:00:00+00:00"}})
        retried = await api.post(cb, content=BODY, headers=h)                                # lease ran out: applied
        try:  # the crashed claim can never commit: it was fenced off when taken over
            async with docstore.transaction(db):
                await cartrust._mark_applied(crashed)
            fenced = None
        except HTTPException as e:
            fenced = e.status_code
        again = await api.post(cb, content=BODY, headers=h)
        return held.status_code, retried.status_code, retried.json(), fenced, again.json(), \
            await db.cartrust_unmatched_callbacks.count_documents({})

    held, retried, applied, fenced, again, stored = run_app(monkeypatch, scenario)
    assert held == 503
    assert retried == 200 and applied["quarantined"] is True
    assert fenced == 503
    assert again == {"ok": True, "duplicate": True} and stored == 1


@needs_db
def test_a_malformed_or_oversized_callback_is_refused_before_anything_is_kept(cartrust, monkeypatch):
    async def scenario(db, api):
        cb = "/api/kredo/cartrust/callback"
        codes = []
        for body in (b"[]", b'"text"', b'{"client_guid": 5}', b'{"download_url": ["x"]}'):
            codes.append((await api.post(cb, content=body, headers=signed_headers(cartrust, body=body))).status_code)
        big = b'{"pad":"' + b"x" * cartrust.CALLBACK_MAX_BYTES + b'"}'
        codes.append((await api.post(cb, content=big, headers=signed_headers(cartrust, body=big))).status_code)
        return codes, await db.cartrust_callback_deliveries.count_documents({})

    codes, deliveries = run_app(monkeypatch, scenario)
    assert codes == [400, 400, 400, 400, 413]
    assert deliveries == 0


@needs_db
def test_the_signed_link_is_never_kept(cartrust, monkeypatch):
    monkeypatch.setattr(cartrust, "_PDF_TRANSPORT", httpx.MockTransport(
        lambda r: httpx.Response(200, content=b"%PDF-1.7", headers={"content-type": "application/pdf"})))

    async def scenario(db, api):
        await db.vin_report_orders.insert_one(_pdf_order("A", "g-a"))
        body = json.dumps({"client_guid": "g-a", "status": "completed",
                           "download_url": "https://x.s3.amazonaws.com/r.pdf?X-Amz-Signature=SECRETSIG"}).encode()
        r = await api.post("/api/kredo/cartrust/callback", content=body, headers=signed_headers(cartrust, body=body))
        return r.status_code, await db.vin_report_orders.find_one({"id": "A"}, {"_id": 0})

    code, row = run_app(monkeypatch, scenario)
    assert code == 200 and row["status"] == "completed"
    assert "pdf_url" not in row["result_data"]  # no link is kept at all (#466)
    assert "SECRETSIG" not in json.dumps(row, default=str)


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
