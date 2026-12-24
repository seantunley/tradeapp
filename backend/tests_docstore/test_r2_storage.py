"""#148: car photos and stored PDFs in a private Cloudflare R2 bucket, against a fake S3 server on this machine (no
real R2 call). Every call is signed (SigV4) with the bucket key, and the key never reaches a log; object names carry
only a namespace, a kind and a content hash; every file is sealed before upload, opens only under its own name, and a
file not sealed is refused; the endpoint is parsed (R2's own https host; loopback only in tests); a cancelled caller
waits for its calls and no more than CONCURRENCY run; retries are bounded; MEDIA_STORE=r2 without the settings stays
on Postgres and says why; a PDF's own seal survives the round trip. With a database (CI): the one-time copy verifies,
resumes and is idempotent; the drop checks each file in R2 right before its Postgres copy goes, under the sweep's
lock, in resumable batches; the way back verifies; the PDF sweep is ordered with trash moves and restores; and a
dealer still can't fetch another dealer's files."""
import asyncio
import base64
import hashlib
import io
import logging
import os
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, unquote, urlparse

import pytest

for _k, _v in (("JWT_SECRET", "test-only"), ("ADMIN_PASSWORD", "test-only"), ("DB_NAME", "unused")):
    os.environ.setdefault(_k, _v)

KEY_ID, SECRET, BUCKET = "test-access-key-id", "test-secret-access-key-never-logged", "tradeapp-test"
URL = os.environ.get("DATABASE_URL")
needs_db = pytest.mark.skipif(not URL, reason="DATABASE_URL not set (run via `npm run test:backend`)")


class FakeS3(BaseHTTPRequestHandler):
    """Just enough of S3 (path-style): PUT (and its If-Match), GET, HEAD, DELETE of an object, and ListObjectsV2. Refuses
    an unsigned request or one signed with another key, checks Content-MD5, fails on demand (`fail`: name part ->
    times), holds a call until released (`hold`: name part -> threading.Event) and counts the calls running at once
    (`inflight`, `peak`). An object's ETag is the MD5 of its bytes, as R2's is for a single-part upload."""
    protocol_version = "HTTP/1.1"
    objects: dict = {}
    requests: list = []
    fail: dict = {}
    hold: dict = {}
    inflight = peak = 0
    lock = threading.Lock()

    def log_message(self, *args):
        pass

    def _send(self, code, body=b"", headers=None):
        self.send_response(code)
        for k, v in (headers or {}).items():
            self.send_header(k, v)
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        if self.command != "HEAD":
            self.wfile.write(body)

    def _error(self, code, name):
        self._send(code, f"<Error><Code>{name}</Code><Message>{name}</Message></Error>".encode(),
                   {"Content-Type": "application/xml"})

    def _handle(self):
        url = urlparse(self.path)
        body = self.rfile.read(int(self.headers.get("Content-Length") or 0))
        self.requests.append({"method": self.command, "path": url.path, "headers": dict(self.headers)})
        signed = self.headers.get("Authorization", "")
        if not signed.startswith(f"AWS4-HMAC-SHA256 Credential={KEY_ID}/") or "/auto/s3/aws4_request" not in signed:
            if "X-Amz-Signature" not in url.query:
                return self._error(403, "AccessDenied")
        bucket, _, name = unquote(url.path).lstrip("/").partition("/")
        if bucket != BUCKET:
            return self._error(404, "NoSuchBucket")
        for part, times in list(self.fail.items()):
            if part in name and times:
                self.fail[part] = times - 1
                return self._error(500, "InternalError")
        for part, gate in list(self.hold.items()):
            if part in name:
                with FakeS3.lock:
                    FakeS3.inflight += 1
                    FakeS3.peak = max(FakeS3.peak, FakeS3.inflight)
                gate.wait(10)
                with FakeS3.lock:
                    FakeS3.inflight -= 1
        if not name and self.command == "GET":  # ListObjectsV2
            asked = parse_qs(url.query)
            prefix, after = asked.get("prefix", [""])[0], asked.get("start-after", [""])[0]
            keys = sorted(k for k in self.objects if k.startswith(prefix) and k > after)
            keys = keys[:int(asked.get("max-keys", ["1000"])[0])]
            xml = "".join(f"<Contents><Key>{k}</Key><Size>{len(self.objects[k][0])}</Size></Contents>" for k in keys)
            return self._send(200, (f'<?xml version="1.0" encoding="UTF-8"?><ListBucketResult><Name>{BUCKET}</Name>'
                                    f"<Prefix>{prefix}</Prefix><KeyCount>{len(keys)}</KeyCount><MaxKeys>1000</MaxKeys>"
                                    f"<IsTruncated>false</IsTruncated>{xml}</ListBucketResult>").encode(),
                              {"Content-Type": "application/xml"})
        if self.command == "PUT":
            md5 = base64.b64encode(hashlib.md5(body).digest()).decode()
            if self.headers.get("Content-MD5") != md5:
                return self._error(400, "BadDigest")
            if (wanted := self.headers.get("If-Match")) and wanted != _etag(self.objects.get(name, (b"", ""))[0]):
                return self._error(412, "PreconditionFailed")
            self.objects[name] = (body, self.headers.get("Content-Type"))
            return self._send(200, headers={"ETag": _etag(body)})
        if self.command == "DELETE":
            self.objects.pop(name, None)
            return self._send(204)
        if name not in self.objects:
            return self._error(404, "NoSuchKey")
        data, typ = self.objects[name]
        if wanted := (self.headers.get("Range") or "").removeprefix("bytes=0-"):
            if not data:
                return self._error(416, "InvalidRange")
            return self._send(206, data[:int(wanted) + 1], {"Content-Type": typ, "ETag": _etag(data)})
        return self._send(200, data, {"Content-Type": typ, "ETag": _etag(data)})

    do_GET = do_PUT = do_HEAD = do_DELETE = _handle


def _etag(body: bytes) -> str:
    return '"' + hashlib.md5(body).hexdigest() + '"'  # noqa: S324 (S3's ETag)


@pytest.fixture
def fake(monkeypatch):
    """A fake R2 on 127.0.0.1, with the four R2 settings pointing at it. Yields its handler class (objects,
    requests, fail)."""
    if not URL:
        monkeypatch.setenv("DATABASE_URL", "postgresql://unused")  # core.config needs one; nothing here connects
    from core import storage
    FakeS3.objects, FakeS3.requests, FakeS3.fail, FakeS3.hold, FakeS3.inflight, FakeS3.peak = {}, [], {}, {}, 0, 0
    server = ThreadingHTTPServer(("127.0.0.1", 0), FakeS3)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    for k, v in (("R2_ACCESS_KEY_ID", KEY_ID), ("R2_SECRET_ACCESS_KEY", SECRET), ("R2_BUCKET", BUCKET),
                 ("R2_ENDPOINT", f"http://127.0.0.1:{server.server_address[1]}")):
        monkeypatch.setenv(k, v)
    for k in ("HTTP_PROXY", "HTTPS_PROXY", "http_proxy", "https_proxy"):
        monkeypatch.delenv(k, raising=False)
    monkeypatch.setattr(storage, "_R2", {})
    yield FakeS3
    for gate in FakeS3.hold.values():
        gate.set()
    server.shutdown()
    server.server_close()


def _pdf(text="TradeAPP") -> bytes:
    from reportlab.pdfgen import canvas
    out = io.BytesIO()
    c = canvas.Canvas(out)
    c.drawString(72, 720, text)
    c.save()
    return out.getvalue()


# ----------------------------------------------------------------------------- the store, no database

def test_put_get_exists_keys_delete_signed_and_named_by_hash(fake, caplog):
    from core.r2 import R2Blobs
    caplog.set_level(logging.DEBUG)
    store = R2Blobs("photos")
    data = b"\xff\xd8\xff" + os.urandom(3000)
    key = "original/" + hashlib.sha256(data).hexdigest()[:40]

    async def go():
        before = await store.get(key), await store.exists(key)
        await store.put(key, data, "image/jpeg")
        got, many = await store.get(key), await store.get_many([key, key, "display/none"])
        listed, there = await store.keys(), await store.exists(key)
        await store.delete([key])
        return before, got, many, listed, there, await store.exists(key)

    before, got, many, listed, there, after = asyncio.run(go())
    assert before == (None, False) and got == (data, "image/jpeg") and many == {key: got}
    assert listed == {key} and there and not after
    assert list(fake.objects) == [] and {r["path"] for r in fake.requests} == {
        f"/{BUCKET}/photos/{key}", f"/{BUCKET}/photos/display/none", f"/{BUCKET}"}  # the listing is the bucket path
    assert all(r["headers"]["Authorization"].startswith(f"AWS4-HMAC-SHA256 Credential={KEY_ID}/") for r in fake.requests)
    assert not any(SECRET in str(r["headers"]) for r in fake.requests)  # signed with it, never sent
    assert SECRET not in caplog.text and "Authorization" not in caplog.text


def test_every_file_is_encrypted_before_upload_and_bound_to_its_name(fake):
    from core.r2 import R2Blobs
    store, pdf = R2Blobs("documents"), _pdf("Owner: Jane Example")
    key = "pdf/" + hashlib.sha256(pdf).hexdigest()

    async def go():
        await store.put(key, pdf, "application/pdf")
        return await store.get(key)

    assert asyncio.run(go()) == (pdf, "application/pdf")
    stored = fake.objects[f"documents/{key}"][0]
    assert stored.startswith(b"fe1:") and b"Jane Example" not in stored and b"%PDF" not in stored
    fake.objects["documents/pdf/other"] = fake.objects[f"documents/{key}"]  # moved to another name: won't open
    fake.objects["documents/pdf/plain"] = (pdf, "application/pdf")  # not sealed (put there with the bucket key alone)
    flipped = bytearray(stored)
    flipped[-1] ^= 1
    fake.objects[f"documents/{key}"] = (bytes(flipped), "application/pdf")  # one bit changed: won't open
    for name in ("pdf/other", "pdf/plain", key):
        with pytest.raises(ValueError):
            asyncio.run(store.get(name))


def test_a_disc_and_a_car_photo_with_the_same_bytes_stay_sealed_whichever_is_uploaded_last(fake, monkeypatch):
    """#593 review: photos are stored by content hash, so a licence disc photo and an ordinary car or profile photo
    with the same bytes are one object. Every photo is sealed, so no later upload of the same bytes can replace the
    sealed disc with plain bytes: at rest it is ciphertext, and it opens only with the field encryption key."""
    from core import field_crypto
    from core.r2 import R2Blobs
    store = R2Blobs("photos")
    same = b"\xff\xd8\xff\xe0" + os.urandom(3000)
    key = "original/" + hashlib.sha256(same).hexdigest()[:40]

    async def go():
        await store.put(key, same, "image/jpeg")  # the disc photo
        first = fake.objects["photos/" + key][0]
        await store.put(key, same, "image/jpeg")  # later: a car photo with the very same bytes
        return first, await store.get(key)

    first, got = asyncio.run(go())
    last = fake.objects["photos/" + key][0]
    assert got == (same, "image/jpeg")
    for at_rest in (first, last):
        assert at_rest.startswith(b"fe1:") and same not in at_rest and same[4:200] not in at_rest
    monkeypatch.setattr(field_crypto, "KEYS", [os.urandom(32)])  # without the field encryption key
    with pytest.raises(ValueError):
        asyncio.run(store.get(key))


def test_failures_are_retried_a_bounded_number_of_times(fake):
    from core.r2 import R2Blobs
    store = R2Blobs("photos")
    fake.fail["flaky"] = 2
    asyncio.run(store.put("original/flaky", b"x", "image/jpeg"))  # two 500s, then stored
    assert asyncio.run(store.get("original/flaky")) == (b"x", "image/jpeg")  # stored (sealed) after the retries
    fake.fail["down"] = 1000
    with pytest.raises(Exception):
        asyncio.run(store.put("original/down", b"x", "image/jpeg"))
    assert sum(r["path"].endswith("/down") for r in fake.requests) == 3  # 3 attempts in all, then it gives up
    config = store._c().meta.config
    assert (config.connect_timeout, config.read_timeout) == (5, 30)


def test_the_endpoint_is_parsed_and_only_r2_itself_is_accepted(fake, monkeypatch):
    """#593 review: R2_ENDPOINT is parsed, never matched as text. Deployed: exactly R2's https host. Plain http to this
    machine only in tests (the fake server), and never to a name that merely starts like it."""
    from core import config, r2
    good = "https://0123456789abcdef0123456789abcdef.eu.r2.cloudflarestorage.com"
    host = good[len("https://"):]
    bad = ["http://localhost.evil.example", "http://localhost@evil.example", "http://127.0.0.1@evil.example",
           "http://127.0.0.1.evil.example:9000", "https://localhost@" + host, "https://evil.example",
           "https://r2.cloudflarestorage.com", good + ".evil.example", good + "@evil.example", good + ":8443",
           good + "/another-bucket", good + "?x=1", good + "#x", "https://user:pw@" + host, "http://" + host,
           "ftp://" + host, "https://[::1", "https://abc.r2.cloudflarestorage.com", ""]
    for url in bad:
        monkeypatch.setenv("R2_ENDPOINT", url)
        assert r2.endpoint_problem(), url
    loopback = ["http://127.0.0.1:9000", "http://localhost:9000", "http://[::1]:9000"]
    for url in [good, good + "/", good.replace(".eu", ""), *loopback]:
        monkeypatch.setenv("R2_ENDPOINT", url)
        assert r2.endpoint_problem() is None, url
    monkeypatch.setattr(config, "APP_ENV", "development")  # deployed or local: loopback refused, R2 itself accepted
    for url in loopback:
        monkeypatch.setenv("R2_ENDPOINT", url)
        assert r2.endpoint_problem(), url
    monkeypatch.setenv("R2_ENDPOINT", good)
    assert r2.endpoint_problem() is None


@pytest.mark.parametrize("stop", ["success", "failure", "cancel"])
def test_batch_puts_bound_active_threads_and_drain_before_unlock(monkeypatch, stop):
    """A failed or cancelled batch cannot return control to the sweep while a write is still running."""
    if not URL:
        monkeypatch.setenv("DATABASE_URL", "postgresql://unused")
    from core import r2, storage
    remote = r2.R2Blobs("photos")
    store = storage.Tiered(remote, storage.PostgresBlobs())
    gate, full, started, finished = threading.Event(), threading.Event(), [], []
    blobs = {str(i): (bytes([i]), "image/jpeg") for i in range(12)}

    def write(key, data, typ):
        started.append(key)
        if len(started) == r2.WRITE_BATCH:
            full.set()
        try:
            if stop == "failure" and key == "0":
                assert full.wait(3)
                raise OSError("simulated storage failure")
            assert gate.wait(5)
            assert blobs[key] == (data, typ)
        finally:
            finished.append(key)

    monkeypatch.setattr(remote, "_put", write)

    async def scenario():
        task = asyncio.create_task(store.put_many(blobs))
        try:
            assert await asyncio.to_thread(full.wait, 3)
            if stop == "cancel":
                task.cancel()
            await asyncio.sleep(0.05)
            assert len(started) == r2.WRITE_BATCH < r2.CONCURRENCY and not task.done()
        finally:
            gate.set()
        if stop == "success":
            await task
            assert set(started) == set(blobs)
        else:
            with pytest.raises(OSError if stop == "failure" else asyncio.CancelledError):
                await task
            assert len(started) == r2.WRITE_BATCH
        assert sorted(started) == sorted(finished)

    asyncio.run(scenario())


def test_a_cancelled_caller_waits_for_its_calls_and_no_more_than_concurrency_run(fake):
    """#593 review: a caller cancelled while its R2 calls run (a sweep holding a lock in a transaction, say) waits for
    them to end before the cancellation goes on, so what it holds is never let go while a call can still change the
    bucket; calls not started never run; and no more than CONCURRENCY run at once, cancelled or not."""
    from core import r2
    store = r2.R2Blobs("photos")
    gate = threading.Event()
    fake.hold["slow"] = gate

    async def go():
        task = asyncio.ensure_future(store.delete([f"original/slow{i}" for i in range(20)]))
        for _ in range(200):
            if fake.inflight >= r2.CONCURRENCY:
                break
            await asyncio.sleep(0.02)
        await asyncio.sleep(0.2)
        running = fake.inflight
        task.cancel()
        await asyncio.sleep(0.5)
        waited = not task.done()  # cancelled, and still waiting for the calls on their threads
        gate.set()
        try:
            await task
        except asyncio.CancelledError:
            return running, waited, True
        return running, waited, False

    running, waited, cancelled = asyncio.run(go())
    assert running == r2.CONCURRENCY and fake.peak == r2.CONCURRENCY
    assert waited and cancelled and fake.inflight == 0
    assert len([r for r in fake.requests if r["method"] == "DELETE"]) == r2.CONCURRENCY  # the 12 queued never ran


def test_the_switch_falls_back_to_postgres_and_says_why(fake, monkeypatch):
    from core import storage
    from core.r2 import R2Blobs
    monkeypatch.setattr(storage, "MEDIA_STORE", "r2")
    chosen = storage._photo_store()
    assert storage.configuration_problem() is None
    assert isinstance(chosen, storage.Tiered) and isinstance(chosen.first, R2Blobs) and chosen.first.namespace == "photos"
    monkeypatch.setattr(storage, "MEDIA_STORE", "postgres")  # R2 still read for what Postgres hasn't got (rollback)
    chosen = storage._photo_store()
    assert isinstance(chosen.first, storage.PostgresBlobs) and isinstance(chosen.then, R2Blobs)
    monkeypatch.setattr(storage, "MEDIA_STORE", "r2")
    monkeypatch.delenv("R2_SECRET_ACCESS_KEY")
    monkeypatch.setattr(storage, "_R2", {})
    assert storage.configuration_problem() == ("MEDIA_STORE=r2 but R2 can't be used (R2_SECRET_ACCESS_KEY not set): "
                                               "files stay in Postgres")
    assert isinstance(storage._photo_store(), storage.PostgresBlobs) and storage.documents() is None
    monkeypatch.setenv("R2_SECRET_ACCESS_KEY", SECRET)
    monkeypatch.setenv("R2_ENDPOINT", "http://r2.example.com")  # files never travel unencrypted
    assert "https" in storage.configuration_problem()
    monkeypatch.setattr(storage, "MEDIA_STORE", "s3")
    assert storage.configuration_problem() == "MEDIA_STORE must be postgres or r2; files stay in Postgres"
    with pytest.raises(LookupError):  # a PDF stored in R2 while R2 is gone: the caller builds it again
        asyncio.run(storage.load_pdf({"r2": "pdf/abc"}))


def test_tiered_writes_first_and_reads_the_other_for_what_first_hasnt(fake):
    from core import storage
    from core.r2 import R2Blobs
    old, new = R2Blobs("old"), R2Blobs("photos")
    both = storage.Tiered(new, old)

    async def go():
        await old.put("original/a", b"A", "image/jpeg")
        await both.put("original/b", b"B", "image/jpeg")
        got = await both.get_many(["original/a", "original/b", "original/c"])
        keys, names = await both.keys(), set(fake.objects)
        await both.delete(["original/a", "original/b"])
        return got, keys, names, await both.keys()

    got, keys, names, after = asyncio.run(go())
    assert got == {"original/a": (b"A", "image/jpeg"), "original/b": (b"B", "image/jpeg")}
    assert names == {"old/original/a", "photos/original/b"}  # the write went to the first store only
    assert keys == {"original/a", "original/b"} and after == set()


def test_a_sealed_trust_report_round_trips_byte_for_byte_and_still_verifies(fake, monkeypatch):
    from core import pdf_seal, storage
    from scripts.make_pdf_seal import make
    p12, password = make()
    monkeypatch.setenv("PDF_SEAL_P12_BASE64", p12)
    monkeypatch.setenv("PDF_SEAL_PASSWORD", password)
    monkeypatch.setattr(storage, "MEDIA_STORE", "r2")

    async def go():
        sealed = await pdf_seal.seal(_pdf("TA-000321"))
        stored = await storage.store_pdf(sealed)
        back = await storage.load_pdf(stored)
        return sealed, stored, back, await pdf_seal.check(back)

    sealed, stored, back, verifies = asyncio.run(go())
    assert stored == {"r2": "pdf/" + hashlib.sha256(sealed).hexdigest()} and back == sealed and verifies
    assert fake.objects["documents/" + stored["r2"]][0].startswith(b"fe1:")
    monkeypatch.setattr(storage, "MEDIA_STORE", "postgres")  # inline, as before; both forms read whatever is chosen
    inline = asyncio.run(storage.store_pdf(sealed))
    assert set(inline) == {"pdf_b64"} and asyncio.run(storage.load_pdf(inline)) == sealed
    assert asyncio.run(storage.load_pdf(stored)) == sealed


# ----------------------------------------------------------------------------- with a database (CI)

def _blob(n: int):
    data = bytes([n]) * 2000
    return "original/" + hashlib.sha256(data).hexdigest()[:40], data


@needs_db
def test_the_drop_checks_each_file_in_r2_right_then_and_keeps_anything_else(fake, monkeypatch):
    """#593 review: the copy is resumable and idempotent; the drop refuses until MEDIA_STORE=r2, then reads each file
    from R2 right before its Postgres copy goes (one GET each) and drops it only when it is the very object the copy
    verified, at this destination, sealed, with the same SHA-256. A file not copied, replaced since, swapped for its
    plain bytes, verified for another bucket, or gone from R2 keeps its Postgres copy; once copied again, it goes too."""
    from test_api_core import run
    from core import r2, storage
    monkeypatch.setattr(r2, "BATCH", 2)  # several batches, each its own transaction
    pdf = _pdf("stored")
    sha = hashlib.sha256(pdf).hexdigest()

    async def scenario(api, tokens, db):
        pg, store = storage.PostgresBlobs(), storage.r2_store("photos")
        blobs = [_blob(n) for n in range(6)]
        for key, data in blobs:
            await pg.put(key, data, "image/jpeg")
        await db.stored_documents.insert_one({"id": "sd-1", "submission_id": "sub-b", "kind": "valuation",
                                              "audience": "owner", "version": 1, "sha256": sha, "size_bytes": len(pdf),
                                              "stored": {"pdf_b64": base64.b64encode(pdf).decode()}})
        monkeypatch.setattr(storage, "MEDIA_STORE", "postgres")
        refused = await _refused(r2.drop_postgres_copies())
        fake.fail[blobs[1][0].split("/")[1]] = 1000  # R2 refuses one photo
        first = await r2.copy_all()
        fake.fail.clear()
        name = lambda i: "photos/" + blobs[i][0]  # noqa: E731
        await store.put(blobs[2][0], b"other bytes", "image/jpeg")  # replaced since it was verified
        fake.objects[name(3)] = (blobs[3][1], "image/jpeg")  # swapped for its own bytes, not sealed
        await db[r2.PROGRESS].update_one({"id": name(4)}, {"$set": {"dest": "https://elsewhere.example/other"}})
        fake.objects.pop(name(5))  # gone from R2 since it was verified
        monkeypatch.setattr(storage, "MEDIA_STORE", "r2")
        gets = len([r for r in fake.requests if r["method"] == "GET"])
        dropped = await r2.drop_postgres_copies()
        gets = len([r for r in fake.requests if r["method"] == "GET"]) - gets
        kept = await pg.keys()
        puts = len([r for r in fake.requests if r["method"] == "PUT"])
        second = await r2.copy_all()  # resumes: the five still in Postgres copied again
        puts = len([r for r in fake.requests if r["method"] == "PUT"]) - puts
        third = await r2.copy_all()  # idempotent: nothing to do
        again = await r2.drop_postgres_copies()
        row = await db.stored_documents.find_one({"id": "sd-1"}, {"_id": 0})
        served = await storage._photo_store().get_many(k for k, _ in blobs)
        return (refused, first, dropped, gets, kept, second, puts, third, again, row, await pg.keys(), served, blobs,
                await storage.load_pdf(row["stored"]))

    (refused, first, dropped, gets, kept, second, puts, third, again, row, left, served, blobs,
     pdf_back) = run(monkeypatch, scenario)
    assert "MEDIA_STORE=r2" in refused
    assert first["photos"]["copied"] == 5 and first["photos"]["failed"] == 1 and first["documents"]["copied"] == 1
    assert dropped == {"photo_blobs_deleted": 1, "photo_bytes_freed": 2000, "pdfs_moved": 1,
                       "pdf_bytes_freed": len(pdf), "left": 5}
    assert gets == 5  # one GET per file with a record here: blobs 0, 2, 3, 5 and the PDF (1 unrecorded, 4 elsewhere)
    assert kept == {k for k, _ in blobs[1:]}  # every file that didn't pass keeps its Postgres copy
    assert second["photos"] == {"copied": 5, "already": 0, "bytes": 10000, "failed": 0, "in_postgres": 5}
    assert puts == 5 and third["photos"]["copied"] == 0 and third["photos"]["already"] == 5
    assert again == {"photo_blobs_deleted": 5, "photo_bytes_freed": 10000, "pdfs_moved": 0, "pdf_bytes_freed": 0,
                     "left": 0}
    assert left == set() and row["stored"] == {"r2": f"pdf/{sha}"} and pdf_back == pdf
    assert served == {k: (d, "image/jpeg") for k, d in blobs}  # every photo readable, the original bytes, from R2
    assert all(body.startswith(b"fe1:") for body, _ in fake.objects.values())  # every file sealed at rest
    assert all(n.split("/")[0] in ("photos", "documents") and len(n.split("/")[-1]) >= 40 for n in fake.objects)


@needs_db
def test_the_drop_waits_for_the_sweep_lock_and_resumes_after_a_stop(fake, monkeypatch):
    """#593 review: each batch of the drop reads its files from R2 with no lock held, then holds the photo sweep's lock
    (which the sweep and every photo write take) only to check each object is unchanged and delete: so it waits while
    another holder has it, deleting nothing, and no sweep or write runs while it deletes. A run stopped mid-way keeps
    what its finished batches dropped, drops nothing of the batch it was in, and the next run carries on."""
    import docstore
    from test_api_core import run
    from core import photo_store, r2, storage
    monkeypatch.setattr(r2, "BATCH", 2)

    async def scenario(api, tokens, db):
        pg = storage.PostgresBlobs()
        blobs = [_blob(n) for n in range(20, 25)]
        for key, data in blobs:
            await pg.put(key, data, "image/jpeg")
        monkeypatch.setattr(storage, "MEDIA_STORE", "r2")
        await r2.copy_all()
        held, release = asyncio.Event(), asyncio.Event()

        async def holder():  # as a sweep or a photo write would
            async with docstore.transaction(db):
                await docstore.lock(photo_store.SWEEP_LOCK)
                held.set()
                await release.wait()

        holding = asyncio.ensure_future(holder())
        await held.wait()
        real, calls = r2._current, []

        async def stops(*a):
            calls.append(1)
            if len(calls) == 3:
                raise RuntimeError("stopped")  # the run dies in its second batch
            return await real(*a)

        monkeypatch.setattr(r2, "_current", stops)
        dropping = asyncio.ensure_future(r2.drop_postgres_copies())
        await asyncio.sleep(0.5)
        # the first batch was read from R2 without the lock, and waits for it before deleting anything
        waited = not dropping.done() and len(calls) == 2 and len(await pg.keys()) == 5
        release.set()
        await holding
        stopped = await _refused(dropping)
        after_stop = await pg.keys()
        monkeypatch.setattr(r2, "_current", real)
        resumed = await r2.drop_postgres_copies()
        return waited, stopped, after_stop, resumed, await pg.keys(), blobs

    waited, stopped, after_stop, resumed, final, blobs = run(monkeypatch, scenario)
    assert waited and stopped == "stopped"
    assert after_stop == {k for k, _ in sorted(blobs)[2:]}  # the first batch dropped; the stopped one rolled back
    assert resumed["photo_blobs_deleted"] == 3 and resumed["left"] == 0 and final == set()


@needs_db
def test_the_way_back_brings_every_named_file_into_postgres_and_fails_closed(fake, monkeypatch):
    """#593 review: the reverse of the drop (scripts/r2_back_to_postgres.py) refuses until MEDIA_STORE=postgres and the
    operator states no server writes to R2 any more, then brings back what is named, not what R2 happens to hold:
    every blob a manifest names, every stored PDF live and in the trash. A PDF made in R2 and then trashed comes back
    into its trash entry, so restored after R2 is switched off it opens from Postgres alone. A damaged Postgres copy
    is replaced from R2. A file in neither store intact (never there, changed in R2, a damaged Postgres blob with no
    R2 copy, a live PDF with no inline copy) is never written and fails the run closed: counted, logged, not
    certified, recorded, and the script exits 1. With those references gone, the next run certifies and exits 0."""
    import sys
    import trash
    from test_api_core import run
    from core import r2, storage
    sys.path.insert(0, os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "scripts"))
    import r2_back_to_postgres
    pdf, trashed_pdf, lost_pdf = _pdf("back"), _pdf("made in R2, then trashed"), _pdf("never stored")
    sha, tsha = hashlib.sha256(pdf).hexdigest(), hashlib.sha256(trashed_pdf).hexdigest()

    def row(row_id, sub, digest, size, stored):
        return {"id": row_id, "submission_id": sub, "kind": "valuation", "audience": "owner", "version": 1,
                "sha256": digest, "size_bytes": size, "stored": stored}

    async def scenario(api, tokens, db):
        pg, store = storage.PostgresBlobs(), storage.r2_store("photos")
        # 0, 1: copied and dropped (R2 only); 2: copied, dropped, then changed in R2; 3: named, in neither store;
        # 4: in R2, and a damaged copy in Postgres; 5: a damaged copy in Postgres, none in R2.
        blobs = [_blob(n) for n in range(30, 36)]
        for key, data in blobs[:3]:
            await pg.put(key, data, "image/jpeg")
        await db.submission_media.insert_one({"id": "car-y", "photos": {"slots": {
            str(i): {"original": {"key": k, "prefix": ""}} for i, (k, _) in enumerate(blobs)}}})
        await db.stored_documents.insert_one(row("sd-2", "car-y", sha, len(pdf),
                                                 {"pdf_b64": base64.b64encode(pdf).decode()}))
        monkeypatch.setattr(storage, "MEDIA_STORE", "r2")
        made_in_r2 = await storage.store_pdf(trashed_pdf)
        await db.stored_documents.insert_one(row("sd-t", "sub-b", tsha, len(trashed_pdf), made_in_r2))
        await r2.copy_all()
        dropped = await r2.drop_postgres_copies()
        entry = await trash.move_to_trash(db, "submissions", {"id": "sub-b"}, label="sub-b", reason="test",
                                          related=[("stored_documents", {"submission_id": "sub-b"})])
        await store.put(blobs[4][0], blobs[4][1], "image/jpeg")
        for key, _ in blobs[4:]:
            await pg._c.update_one({"id": key}, {"$set": {"type": "image/jpeg", "size": 6,
                                                          "data": base64.b64encode(b"broken").decode()}}, upsert=True)
        await db.stored_documents.insert_one(row("sd-m", "car-y", hashlib.sha256(lost_pdf).hexdigest(),
                                                 len(lost_pdf), {}))  # a live PDF with no copy anywhere
        refused = [await _refused(r2.back_to_postgres(drained=True))]  # still MEDIA_STORE=r2
        monkeypatch.setattr(storage, "MEDIA_STORE", "postgres")
        refused.append(await _refused(r2.back_to_postgres()))  # not stated drained
        await store.put(blobs[2][0], b"changed in R2", "image/jpeg")
        first = await r2.back_to_postgres(drained=True)
        record = await db.migrations.find_one({"id": r2.ROLLBACK}, {"_id": 0})
        codes = [await r2_back_to_postgres.main([]), await r2_back_to_postgres.main(["--r2-servers-drained"])]
        in_pg = await pg.get_many(k for k, _ in blobs)
        live = await db.stored_documents.find_one({"id": "sd-2"}, {"_id": 0, "stored": 1})
        # The lost references dealt with (the photos dropped from the car, the PDF row deleted): certified, exit 0.
        await db.submission_media.update_one({"id": "car-y"}, {"$unset": {f"photos.slots.{i}": "" for i in (2, 3, 5)}})
        await db.stored_documents.delete_one({"id": "sd-m"})
        codes.append(await r2_back_to_postgres.main(["--r2-servers-drained"]))
        certified = await db.migrations.find_one({"id": r2.ROLLBACK}, {"_id": 0})
        monkeypatch.delenv("R2_ENDPOINT")  # R2 switched off
        monkeypatch.setattr(storage, "_R2", {})
        await trash.restore(db, entry["id"])
        restored = await db.stored_documents.find_one({"id": "sd-t"}, {"_id": 0, "stored": 1})
        return (dropped, refused, first, record, codes, in_pg, live, certified, restored,
                await storage.load_pdf(restored["stored"]), blobs)

    (dropped, refused, first, record, codes, in_pg, live, certified, restored, restored_pdf,
     blobs) = run(monkeypatch, scenario)
    assert dropped["photo_blobs_deleted"] == 3 and dropped["pdfs_moved"] == 1
    assert "MEDIA_STORE=postgres" in refused[0] and "--r2-servers-drained" in refused[1]
    assert (first["photos_copied"], first["photos_repaired"], first["pdfs_copied"]) == (2, 1, 2)
    assert first["missing"] == 4 and first["unresolved"] == 4 and first["certified"] is False  # fails closed
    assert record["certified"] is False and record["counts"]["unresolved"] == 4
    assert codes == [1, 1, 0]  # not stated drained; not certified; certified
    assert certified["certified"] is True and certified["counts"]["unresolved"] == 0
    assert in_pg == {k: (d, "image/jpeg") for k, d in (blobs[0], blobs[1], blobs[4])} | {
        blobs[5][0]: (b"broken", "image/jpeg")}  # a damaged copy with nothing better is left as it is, and counted
    assert live["stored"] == {"pdf_b64": base64.b64encode(pdf).decode()}
    assert set(restored["stored"]) == {"pdf_b64"}  # the trashed PDF, restored with R2 off, opens from Postgres
    assert restored_pdf == trashed_pdf


@needs_db
def test_the_certification_snapshot_is_ordered_with_trash_moves_and_restores(fake, monkeypatch):
    """#593 review: the references the way back certifies are read in one transaction holding the transfer locks, so
    a trash move or restore paused mid-way makes the snapshot wait, and each reference is then seen exactly once (live
    or in the trash), never between the two reads. A restore after the snapshot, before the check, fails the
    certification closed (the entry it read is gone), and the next run certifies."""
    import docstore
    import trash
    from test_api_core import run
    from core import r2, storage
    monkeypatch.setattr(storage, "MEDIA_STORE", "postgres")
    pdf = _pdf("moving")
    sha = hashlib.sha256(pdf).hexdigest()

    async def scenario(api, tokens, db):
        await db.stored_documents.insert_one({"id": "sd-9", "submission_id": "sub-b", "kind": "valuation",
                                              "audience": "owner", "version": 1, "sha256": sha, "size_bytes": len(pdf),
                                              "stored": {"pdf_b64": base64.b64encode(pdf).decode()}})
        await db.submission_media.update_one({"id": "sub-b"}, {"$set": {"updated_at": "now"}}, upsert=True)
        reached, release, pausing = asyncio.Event(), asyncio.Event(), [True]
        real_insert, real_delete = docstore.Collection.insert_many, docstore.Collection.delete_many

        async def paused(real, self, *a, **kw):
            if pausing[0] and self.name == "stored_documents":  # mid-transfer: written or removed, not committed
                reached.set()
                await release.wait()
            return await real(self, *a, **kw)
        monkeypatch.setattr(docstore.Collection, "insert_many", lambda self, *a, **kw: paused(real_insert, self, *a, **kw))
        monkeypatch.setattr(docstore.Collection, "delete_many", lambda self, *a, **kw: paused(real_delete, self, *a, **kw))

        async def during(transfer):
            reached.clear()
            release.clear()
            moving = asyncio.ensure_future(transfer)
            await reached.wait()
            snapping = asyncio.ensure_future(r2.references())
            await asyncio.sleep(0.5)
            waited = not snapping.done()
            release.set()
            result, (_, live, entries) = await moving, await snapping
            return waited, "sd-9" in {i for i, _ in live}, result["id"] in entries, result

        moved = await during(trash.move_to_trash(db, "submissions", {"id": "sub-b"}, label="sub-b", reason="test",
                                                 related=[("stored_documents", {"submission_id": "sub-b"})]))
        restored = await during(trash.restore(db, moved[3]["id"]))
        pausing[0] = False
        again = await trash.move_to_trash(db, "submissions", {"id": "sub-b"}, label="sub-b", reason="test",
                                          related=[("stored_documents", {"submission_id": "sub-b"})])
        real_references, calls = r2.references, []

        async def restore_after_snapshot():
            snapshot = await real_references()
            calls.append(1)
            if len(calls) == 2:  # the certification's snapshot taken; the entry restored before it is checked
                await trash.restore(db, again["id"])
            return snapshot
        monkeypatch.setattr(r2, "references", restore_after_snapshot)
        raced = await r2.back_to_postgres(drained=True)
        monkeypatch.setattr(r2, "references", real_references)
        settled = await r2.back_to_postgres(drained=True)
        return moved[:3], restored[:3], raced, settled

    moved, restored, raced, settled = run(monkeypatch, scenario)
    assert moved == (True, False, True)  # waited; then the PDF seen in the trash only
    assert restored == (True, True, False)  # waited; then seen live only
    assert raced["certified"] is False and raced["unresolved"] >= 1 and raced["missing"] == 0
    assert settled["certified"] is True and settled["unresolved"] == 0


@needs_db
def test_the_pdf_sweep_is_ordered_with_trash_moves_and_restores(fake, monkeypatch):
    """#593 review (and #552's): a car's stored PDFs moving between live and the trash are a reference transfer. The
    move and the restore hold the photo sweep's lock (trash.py), and the PDF sweep takes it before TOTAL_LOCK, so a
    sweep started mid-transfer waits for it, and deletes nothing still named."""
    import docstore
    import trash
    from test_api_core import run
    from core import storage, stored_documents
    monkeypatch.setattr(storage, "MEDIA_STORE", "r2")
    pdf = _pdf("in the trash")
    sha = hashlib.sha256(pdf).hexdigest()

    async def scenario(api, tokens, db):
        stored = await storage.store_pdf(pdf)
        await db.stored_documents.insert_one({"id": "sd-3", "submission_id": "sub-b", "kind": "valuation",
                                              "audience": "owner", "version": 1, "sha256": sha, "size_bytes": len(pdf),
                                              "stored": stored})
        await db.submission_media.update_one({"id": "sub-b"}, {"$set": {"updated_at": "now"}},
                                             upsert=True)  # the car's photo manifest goes with it
        reached, release = asyncio.Event(), asyncio.Event()
        real_insert, real_delete = docstore.Collection.insert_many, docstore.Collection.delete_many

        async def paused(real, self, *a, **kw):
            if self.name == "stored_documents":  # mid-transfer: the rows written or removed, not committed
                reached.set()
                await release.wait()
            return await real(self, *a, **kw)
        monkeypatch.setattr(docstore.Collection, "insert_many", lambda self, *a, **kw: paused(real_insert, self, *a, **kw))
        monkeypatch.setattr(docstore.Collection, "delete_many", lambda self, *a, **kw: paused(real_delete, self, *a, **kw))

        async def during(transfer):
            reached.clear()
            release.clear()
            moving = asyncio.ensure_future(transfer)
            await reached.wait()
            await storage.store_pdf(_pdf("no row names it"))  # with nothing to delete the sweep never waits (#1499)
            sweeping = asyncio.ensure_future(stored_documents.sweep_r2())
            await asyncio.sleep(0.5)
            waited = not sweeping.done()
            release.set()
            result, swept = await moving, await sweeping
            return waited, swept, "documents/" + stored["r2"] in fake.objects, result

        deleted = await during(trash.move_to_trash(db, "submissions", {"id": "sub-b"}, label="sub-b", reason="test",
                                                   related=[("stored_documents", {"submission_id": "sub-b"})]))
        restored = await during(trash.restore(db, deleted[3]["id"]))
        return deleted, restored, await db.stored_documents.count_documents({"id": "sd-3"})

    deleted, restored, live = run(monkeypatch, scenario)
    assert deleted[:3] == (True, 1, True) and restored[:3] == (True, 1, True)  # waited, deleted only the unnamed one
    assert live == 1


async def _refused(coro) -> str:
    try:
        await coro
    except RuntimeError as e:
        return str(e)
    return ""


@needs_db
def test_a_dealer_cannot_fetch_another_dealers_photos_or_pdfs_from_r2(fake, monkeypatch):
    from test_api_core import auth, run
    from core import photo_store, storage, stored_documents
    from routes import submission_pdfs
    monkeypatch.setenv("STORED_DOCUMENTS_ENABLED", "1")
    monkeypatch.setattr(storage, "MEDIA_STORE", "r2")
    monkeypatch.setattr(photo_store, "BLOBS", storage._photo_store())
    built = []

    async def build(*args, **kwargs):
        built.append(1)
        return _pdf("valuation")
    monkeypatch.setattr(submission_pdfs, "_build_valuation_pdf", build)
    front = io.BytesIO()
    from PIL import Image
    Image.new("RGB", (1600, 1200), "red").save(front, "JPEG")
    photo = "data:image/jpeg;base64," + base64.b64encode(front.getvalue()).decode()
    disc = io.BytesIO()
    Image.new("RGB", (800, 500), "blue").save(disc, "JPEG")
    disc = "data:image/jpeg;base64," + base64.b64encode(disc.getvalue()).decode()

    async def scenario(api, tokens, db):
        await photo_store.save("sub-b", photos={"front": photo}, license_disk_photo=disc)
        keys = photo_store._keys(await db.submission_media.find_one({"id": "sub-b"}, {"_id": 0}))
        disc_keys = photo_store._keys({"license_disk_photo": (await db.submission_media.find_one(
            {"id": "sub-b"}, {"_id": 0}))["license_disk_photo"]})
        a, b = auth(tokens["a"]), auth(tokens["b"])
        media_paths = ("/api/submissions/sub-b/media", "/api/submissions/sub-b/media?original=1")
        other = [(await api.get(p, headers=a)).status_code for p in media_paths]
        own = (await api.get(media_paths[1], headers=b)).json()["media"]
        pdfs = [await api.get("/api/submissions/sub-b/valuation.pdf", headers=b) for _ in range(2)]
        other_pdf = (await api.get("/api/submissions/sub-b/valuation.pdf", headers=a)).status_code
        rows = await db.stored_documents.find({"submission_id": "sub-b"}, {"_id": 0}).to_list(None)
        swept = await stored_documents.sweep_r2()  # every R2 copy is named by a row: none deleted
        disc_at_rest = {k: fake.objects["photos/" + k][0] for k in disc_keys}
        # #593 review: another car's ordinary photo with the very bytes of this disc photo, uploaded later, is the
        # same object; it stays ciphertext at rest, and the disc still opens.
        await photo_store.save("sub-z", photos={"front": disc})
        shared = disc_keys & photo_store._keys(await db.submission_media.find_one({"id": "sub-z"}, {"_id": 0}))
        disc_again = (await api.get(media_paths[1], headers=b)).json()["media"]["license_disk_photo"]
        return other, own, pdfs, other_pdf, rows, swept, keys, disc_keys, disc_at_rest, shared, disc_again

    (other, own, pdfs, other_pdf, rows, swept, keys, disc_keys, disc_at_rest, shared,
     disc_again) = run(monkeypatch, scenario)
    assert other == [403, 403] and other_pdf == 403
    assert own["photos"]["front"] == photo  # the original, read back from R2
    assert own["license_disk_photo"] == disc  # the disc, sealed in R2, back byte for byte through the route
    assert len(disc_keys) == 2 and len(keys) == 4  # the disc's original and display copy; the car photo's two
    assert all(fake.objects["photos/" + k][0].startswith(b"fe1:") for k in keys)  # every photo sealed at rest
    raw_disc = base64.b64decode(disc.split(",", 1)[1])
    assert shared and all(fake.objects["photos/" + k][0] != disc_at_rest[k] for k in shared)  # uploaded again...
    assert all(fake.objects["photos/" + k][0].startswith(b"fe1:") and raw_disc not in fake.objects["photos/" + k][0]
               for k in shared)  # ...and still ciphertext
    assert disc_again == disc
    assert [p.status_code for p in pdfs] == [200, 200] and pdfs[0].content == pdfs[1].content and len(built) == 1
    assert len(rows) == 1 and set(rows[0]["stored"]) == {"r2"} and swept == 0
    names = set(fake.objects)
    assert {n.split("/")[0] for n in names} == {"photos", "documents"}  # nothing about the car or its dealer
    assert not any("sub-b" in n or "DB" in n for n in names)


@needs_db
def test_the_one_sweep_and_the_cutover_work_through_both_stores(fake, monkeypatch):
    """#552 + #593: with R2 on, the one sweep keeps a named blob in whichever store holds it (an older one still in
    Postgres, a new one in R2) and deletes an unnamed one from both. The recorded cutover moves a car's photos into R2
    (its disc photo sealed), and the fail-closed rollback reads them back from R2, exactly, onto the record."""
    import sys
    from test_api_core import run
    from core import photo_store, storage
    sys.path.insert(0, os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "scripts"))
    import photos_back_on_records
    import photos_cutover
    jpeg = lambda c: _jpeg_data_url(c)  # noqa: E731
    photos, disc = {"front": jpeg("red")}, jpeg("blue")
    monkeypatch.setattr(photo_store, "_CONFIRMED", [None])  # the rollback script withdraws the cutover in-process

    async def scenario(api, tokens, db):
        monkeypatch.setattr(storage, "MEDIA_STORE", "r2")
        both = storage._photo_store()  # writes to R2, reads R2 then Postgres
        monkeypatch.setattr(photo_store, "BLOBS", both)
        pg, r2 = storage.PostgresBlobs(), storage.r2_store("photos")
        (old, old_data), (new, new_data), (pg_junk, d3), (r2_junk, d4) = [_blob(n) for n in range(10, 14)]
        await pg.put(old, old_data, "image/jpeg")
        await r2.put(new, new_data, "image/jpeg")
        await pg.put(pg_junk, d3, "image/jpeg")
        await r2.put(r2_junk, d4, "image/jpeg")
        await db.submission_media.insert_one({"id": "car-x", "photos": {"slots": {
            "a": {"original": {"key": old, "prefix": ""}}, "b": {"original": {"key": new, "prefix": ""}}}}})
        swept = await photo_store.sweep()
        kept = (await pg.keys(), await r2.keys())
        await db.submissions.update_one({"id": "sub-b"}, {"$set": {"photos": photos, "license_disk_photo": disc}})
        monkeypatch.setenv("PHOTOS_OFF_RECORD", "1")
        cut = await photos_cutover.main(["--old-servers-drained", "--backup-taken", "--rollback-rehearsed"])
        moved = await db.submissions.find_one({"id": "sub-b"}, {"_id": 0, "photos": 1, "license_disk_photo": 1})
        manifest = await db.submission_media.find_one({"id": "sub-b"}, {"_id": 0})
        monkeypatch.setenv("PHOTOS_OFF_RECORD", "0")
        back_code = await photos_back_on_records.main()
        back = await db.submissions.find_one({"id": "sub-b"}, {"_id": 0, "photos": 1, "license_disk_photo": 1})
        return swept, kept, (old, new, pg_junk, r2_junk), cut, moved, manifest, back_code, back

    swept, (pg_keys, r2_keys), keys, cut, moved, manifest, back_code, back = run(monkeypatch, scenario)
    old, new, pg_junk, r2_junk = keys
    assert swept == 2 and old in pg_keys and new in r2_keys and pg_junk not in pg_keys and r2_junk not in r2_keys
    assert cut == 0 and moved == {}  # the cutover moved them off the record...
    front = manifest["photos"]["slots"]["front"]["original"]["key"]
    disc_key = manifest["license_disk_photo"]["original"]["key"]
    assert fake.objects["photos/" + front][0].startswith(b"fe1:")  # ...into R2, every photo sealed:
    assert fake.objects["photos/" + disc_key][0].startswith(b"fe1:")  # the car photo and the disc photo
    assert back_code == 0 and back == {"photos": photos, "license_disk_photo": disc}  # and back, exactly, from R2


@needs_db
def test_the_key_check_counts_every_file_and_goes_on_where_it_stopped(fake, monkeypatch):
    """S10 of #1499: files in private storage are counted by the key each one names, from its first bytes only, an
    ownership report by its inner seal too, and an interrupted count goes on from its last step."""
    import pytest
    from test_api_core import run
    from core import field_crypto as fc, key_rotation as rotation, r2, storage
    from services import cartrust_files

    async def scenario(api, tokens, db):
        photos, documents = storage.r2_store("photos"), storage.documents()
        old, new = b"o" * 32, b"n" * 32
        monkeypatch.setattr(r2, "LABEL_PAGE", 2)
        monkeypatch.setattr(fc, "KEYS", [old])
        await photos.put("display/aaa", b"x" * 5000, "image/jpeg")
        inner_old = cartrust_files._sealed_file(b"%PDF-old", "pdf_b64")[1]
        monkeypatch.setattr(fc, "KEYS", [new, old])
        await photos.put("display/bbb", b"y" * 5000, "image/jpeg")
        await photos.put("cartrust/pdf/ccc", inner_old, "application/pdf")  # copied since: new outside, old inside
        await documents.put("pdf/ddd", b"%PDF", "application/pdf")
        fake.objects["other/empty"], fake.objects["other/plain"] = (b"", "text/plain"), (b"not sealed", "text/plain")
        await storage.PostgresBlobs().put("cartrust/pdf/eee", inner_old, "application/pdf")
        await storage.PostgresBlobs().put("display/fff", b"plain photo", "image/jpeg")
        fake.requests.clear()
        fake.fail["display/bbb"] = 99  # storage stops answering part of the way through
        with pytest.raises(Exception, match="InternalError"):
            await rotation.scan_files(db)
        fake.fail.clear()
        read = [f for f in fake.requests if f["path"].count("/") > 2]
        whole = [f["path"] for f in read if "Range" not in f["headers"]]
        assert whole == [f"/{BUCKET}/photos/cartrust/pdf/ccc"], whole  # every other file: its first bytes only
        fake.requests.clear()
        counts = await rotation.scan_files(db)
        assert dict(counts) == {"files_key_1": 2, "files_key_2": 3, "files_not_sealed": 2}
        again = {f["path"].split("/")[-1] for f in fake.requests if f["path"].count("/") > 2}
        assert again == {"aaa", "bbb"}  # what was counted before it stopped isn't read again
        assert rotation.verdict(counts, [rotation.ALWAYS_UNCHECKED])[0] == 1
        # a finished count starts again; with the old key gone, what needs it is named, not lost
        monkeypatch.setattr(fc, "KEYS", [new])
        counts = await rotation.scan_files(db)
        assert counts["files_unknown_key"] == 3 and rotation.verdict(counts, [])[0] == 2
        assert await rotation.unchecked(db, "all") == [rotation.ALWAYS_UNCHECKED]
        monkeypatch.delenv("R2_BUCKET")
        assert any("no access" in text for text in await rotation.unchecked(db, "all"))

    run(monkeypatch, scenario)


@needs_db
def test_an_apply_pass_moves_files_to_the_first_key_and_goes_on_where_it_stopped(fake, monkeypatch):
    """S10 of #1499: a file on an earlier key is sealed again under its own name with the same bytes and type, at most
    `limit` in a pass; one swept or changed meanwhile is never brought back; one that won't open is left alone and said.
    Afterwards nothing needs the earlier key."""
    import pytest
    from test_api_core import run
    from core import field_crypto as fc, key_rotation as rotation, r2, storage

    async def scenario(api, tokens, db):
        photos, documents = storage.r2_store("photos"), storage.documents()
        old, new = b"o" * 32, b"n" * 32
        monkeypatch.setattr(r2, "LABEL_PAGE", 2)
        monkeypatch.setattr(fc, "KEYS", [old])
        for n in range(5):
            await photos.put(f"display/{n}", b"photo %d" % n, "image/jpeg")
        await documents.put("pdf/a", b"%PDF", "application/pdf")
        monkeypatch.setattr(fc, "KEYS", [new, old])
        await photos.put("display/new", b"already", "image/png")
        fake.objects["other/plain"] = (b"not sealed", "text/plain")
        untouched = {n: fake.objects[n] for n in ("photos/display/new", "other/plain")}
        with pytest.raises(RuntimeError):
            await rotation.move_files(db, 0)

        first = await rotation.move_files(db, 2)
        assert dict(first) == {"files_key_2": 2, "files_updated": 2, "partial": 1}
        assert rotation.verdict(first, [])[0] == 1
        fake.fail["display/2"] = 99  # storage stops answering part of the way through
        with pytest.raises(Exception, match="InternalError"):
            await rotation.move_files(db, 100)
        fake.fail.clear()
        before = await rotation.scan_files(db)  # still needed, and an unfinished count is never trusted after a pass
        assert before["files_key_2"] >= 1 and rotation.verdict(before, [rotation.ALWAYS_UNCHECKED])[0] == 1

        # Swept between its read and its write: it stays gone. Damaged: left as it is, and the check says so.
        put = fake._handle

        def swept(self):
            if self.command == "PUT" and self.path.endswith("display/3"):
                self.objects.pop("photos/display/3", None)
            return put(self)
        monkeypatch.setattr(fake, "do_PUT", swept)
        whole = fake.objects["photos/display/4"]
        fake.objects["photos/display/4"] = (whole[0][:-1] + bytes([whole[0][-1] ^ 1]), whole[1])
        second = await rotation.move_files(db, 100)
        assert "photos/display/3" not in fake.objects and second["files_changed"] == 1
        assert second["files_unreadable"] == 1 and rotation.verdict(second, [])[0] == 2
        assert fake.objects["photos/display/4"][0].startswith(b"fe1:" + fc._kid(old).encode())
        fake.objects["photos/display/4"] = whole
        assert (await rotation.move_files(db, 100))["files_updated"] == 1
        assert not await rotation.move_files(db, 100)  # nothing left: the pass counts instead

        assert {n: fake.objects[n] for n in untouched} == untouched
        monkeypatch.setattr(fc, "KEYS", [new])  # the earlier key is gone, and every file still opens
        counts = await rotation.scan_files(db)
        assert dict(counts) == {"files_key_1": 6, "files_not_sealed": 1}
        assert rotation.verdict(counts, [rotation.ALWAYS_UNCHECKED])[0] == 0
        assert [await photos.get(f"display/{n}") for n in (0, 1, 2, 4)] == [(b"photo %d" % n, "image/jpeg") for n in (0, 1, 2, 4)]
        assert await documents.get("pdf/a") == (b"%PDF", "application/pdf")

    run(monkeypatch, scenario)


def _jpeg_data_url(colour: str) -> str:
    from PIL import Image
    out = io.BytesIO()
    Image.new("RGB", (800, 600), colour).save(out, "JPEG", quality=80)
    return "data:image/jpeg;base64," + base64.b64encode(out.getvalue()).decode()
