"""#148: car photos and stored PDFs in a private Cloudflare R2 bucket, against a fake S3 server on this machine (no
real R2 call). Every call is signed (SigV4) with the bucket key, and the key never reaches a log; object names carry
only a namespace, a kind and a content hash; stored PDFs are sealed before upload and open only under their own name;
retries are bounded; MEDIA_STORE=r2 without the settings stays on Postgres and says why; a PDF's own seal survives the
round trip. With a database (CI): the one-time copy verifies, resumes and is idempotent, the removal of the Postgres
copies refuses until everything is verified and in R2, and a dealer still can't fetch another dealer's files."""
import asyncio
import base64
import hashlib
import io
import logging
import os
import threading
import urllib.request
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, unquote, urlparse

import pytest

for _k, _v in (("JWT_SECRET", "test-only"), ("ADMIN_PASSWORD", "test-only"), ("DB_NAME", "unused")):
    os.environ.setdefault(_k, _v)

KEY_ID, SECRET, BUCKET = "test-access-key-id", "test-secret-access-key-never-logged", "tradeapp-test"
URL = os.environ.get("DATABASE_URL")
needs_db = pytest.mark.skipif(not URL, reason="DATABASE_URL not set (run via `npm run test:backend`)")


class FakeS3(BaseHTTPRequestHandler):
    """Just enough of S3 (path-style): PUT, GET, HEAD, DELETE of an object, and ListObjectsV2. Refuses an unsigned
    request or one signed with another key, checks Content-MD5, and fails on demand (`fail`: name part -> times)."""
    protocol_version = "HTTP/1.1"
    objects: dict = {}
    requests: list = []
    fail: dict = {}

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
        if not name and self.command == "GET":  # ListObjectsV2
            prefix = parse_qs(url.query).get("prefix", [""])[0]
            keys = sorted(k for k in self.objects if k.startswith(prefix))
            xml = "".join(f"<Contents><Key>{k}</Key><Size>{len(self.objects[k][0])}</Size></Contents>" for k in keys)
            return self._send(200, (f'<?xml version="1.0" encoding="UTF-8"?><ListBucketResult><Name>{BUCKET}</Name>'
                                    f"<Prefix>{prefix}</Prefix><KeyCount>{len(keys)}</KeyCount><MaxKeys>1000</MaxKeys>"
                                    f"<IsTruncated>false</IsTruncated>{xml}</ListBucketResult>").encode(),
                              {"Content-Type": "application/xml"})
        if self.command == "PUT":
            md5 = base64.b64encode(hashlib.md5(body).digest()).decode()
            if self.headers.get("Content-MD5") != md5:
                return self._error(400, "BadDigest")
            self.objects[name] = (body, self.headers.get("Content-Type"))
            return self._send(200, headers={"ETag": f'"{md5}"'})
        if self.command == "DELETE":
            self.objects.pop(name, None)
            return self._send(204)
        if name not in self.objects:
            return self._error(404, "NoSuchKey")
        data, typ = self.objects[name]
        return self._send(200, data, {"Content-Type": typ, "ETag": '"x"'})

    do_GET = do_PUT = do_HEAD = do_DELETE = _handle


@pytest.fixture
def fake(monkeypatch):
    """A fake R2 on 127.0.0.1, with the four R2 settings pointing at it. Yields its handler class (objects,
    requests, fail)."""
    if not URL:
        monkeypatch.setenv("DATABASE_URL", "postgresql://unused")  # core.config needs one; nothing here connects
    from core import storage
    FakeS3.objects, FakeS3.requests, FakeS3.fail = {}, [], {}
    server = ThreadingHTTPServer(("127.0.0.1", 0), FakeS3)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    for k, v in (("R2_ACCESS_KEY_ID", KEY_ID), ("R2_SECRET_ACCESS_KEY", SECRET), ("R2_BUCKET", BUCKET),
                 ("R2_ENDPOINT", f"http://127.0.0.1:{server.server_address[1]}")):
        monkeypatch.setenv(k, v)
    for k in ("HTTP_PROXY", "HTTPS_PROXY", "http_proxy", "https_proxy"):
        monkeypatch.delenv(k, raising=False)
    monkeypatch.setattr(storage, "_R2", {})
    yield FakeS3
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


def test_a_sealed_namespace_is_encrypted_before_upload_and_bound_to_its_name(fake):
    from core.r2 import R2Blobs
    store, pdf = R2Blobs("documents", sealed=True), _pdf("Owner: Jane Example")
    key = "pdf/" + hashlib.sha256(pdf).hexdigest()

    async def go():
        await store.put(key, pdf, "application/pdf")
        return await store.get(key)

    assert asyncio.run(go()) == (pdf, "application/pdf")
    stored = fake.objects[f"documents/{key}"][0]
    assert stored.startswith(b"fe1:") and b"Jane Example" not in stored and b"%PDF" not in stored
    fake.objects["documents/pdf/other"] = fake.objects[f"documents/{key}"]  # moved to another name: won't open
    flipped = bytearray(stored)
    flipped[-1] ^= 1
    fake.objects[f"documents/{key}"] = (bytes(flipped), "application/pdf")  # one bit changed: won't open
    for name in ("pdf/other", key):
        with pytest.raises(ValueError):
            asyncio.run(store.get(name))
    with pytest.raises(ValueError):
        store.url_for(key)  # a sealed file has no direct link


def test_a_disc_photo_is_sealed_among_plain_car_photos_and_needs_the_key(fake, monkeypatch):
    from core import field_crypto
    from core.r2 import R2Blobs
    store = R2Blobs("photos")  # not a sealed namespace: only the disc photo is sealed (owner, 8 December 2026)
    disc, car = b"\xff\xd8\xff\xe0disc" + os.urandom(2000), b"\xff\xd8\xff\xe0car" + os.urandom(2000)

    async def go():
        await store.put("original/disc", disc, "image/jpeg", sealed=True)
        await store.put("original/car", car, "image/jpeg")
        return await store.get_many(["original/disc", "original/car"])

    assert asyncio.run(go()) == {"original/disc": (disc, "image/jpeg"), "original/car": (car, "image/jpeg")}
    assert fake.objects["photos/original/disc"][0].startswith(b"fe1:") and disc not in fake.objects["photos/original/disc"][0]
    assert fake.objects["photos/original/car"][0] == car  # car photos: R2's own encryption only
    monkeypatch.setattr(field_crypto, "KEYS", [os.urandom(32)])  # without the field encryption key
    with pytest.raises(ValueError):
        asyncio.run(store.get("original/disc"))
    assert asyncio.run(store.get("original/car")) == (car, "image/jpeg")


def test_failures_are_retried_a_bounded_number_of_times(fake):
    from core.r2 import R2Blobs
    store = R2Blobs("photos")
    fake.fail["flaky"] = 2
    asyncio.run(store.put("original/flaky", b"x", "image/jpeg"))  # two 500s, then stored
    assert fake.objects["photos/original/flaky"][0] == b"x"
    fake.fail["down"] = 1000
    with pytest.raises(Exception):
        asyncio.run(store.put("original/down", b"x", "image/jpeg"))
    assert sum(r["path"].endswith("/down") for r in fake.requests) == 3  # 3 attempts in all, then it gives up
    config = store._c().meta.config
    assert (config.connect_timeout, config.read_timeout) == (5, 30)


def test_url_for_is_a_short_lived_signed_link(fake):
    from core.r2 import R2Blobs
    store = R2Blobs("photos")
    asyncio.run(store.put("display/abc", b"webp", "image/webp"))
    link = store.url_for("display/abc")
    assert "X-Amz-Expires=300" in link and "X-Amz-Signature=" in link and SECRET not in link
    with urllib.request.urlopen(link) as r:  # noqa: S310 (the fake server)
        assert r.read() == b"webp"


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
def test_the_copy_verifies_resumes_and_the_drop_refuses_until_everything_is_in_r2(fake, monkeypatch):
    from test_api_core import run
    from core import r2, storage
    pdf = _pdf("stored")
    sha = hashlib.sha256(pdf).hexdigest()

    async def scenario(api, tokens, db):
        pg = storage.PostgresBlobs()
        blobs = [_blob(n) for n in range(3)]
        for key, data in blobs:
            await pg.put(key, data, "image/jpeg")
        await db.submission_media.insert_one({"id": "sub-b", "license_disk_photo": {  # blob 2 is a disc photo
            "original": {"key": blobs[2][0], "prefix": "data:image/jpeg;base64,"}}})
        await db.stored_documents.insert_one({"id": "sd-1", "submission_id": "sub-b", "kind": "valuation",
                                              "audience": "owner", "version": 1, "sha256": sha, "size_bytes": len(pdf),
                                              "stored": {"pdf_b64": base64.b64encode(pdf).decode()}})
        monkeypatch.setattr(storage, "MEDIA_STORE", "postgres")
        refused_before_switch = await _refused(r2.drop_postgres_copies())
        fake.fail[blobs[1][0].split("/")[1]] = 1000  # R2 refuses one photo
        first = await r2.copy_all()
        monkeypatch.setattr(storage, "MEDIA_STORE", "r2")
        refused_unverified = await _refused(r2.drop_postgres_copies())
        fake.fail.clear()
        puts = len([r for r in fake.requests if r["method"] == "PUT"])
        second = await r2.copy_all()  # resumes: only the one that failed is uploaded
        puts_second = len([r for r in fake.requests if r["method"] == "PUT"]) - puts
        third = await r2.copy_all()  # idempotent: nothing to do
        lost = fake.objects.pop("photos/" + blobs[0][0])  # gone from R2 since it was verified: refused, then recopied
        refused_missing = await _refused(r2.drop_postgres_copies())
        fourth = await r2.copy_all()
        assert fake.objects["photos/" + blobs[0][0]] == lost
        dropped = await r2.drop_postgres_copies()
        row = await db.stored_documents.find_one({"id": "sd-1"}, {"_id": 0})
        left = await db[storage.PostgresBlobs.COLL].find({}, {"_id": 0}).to_list(None)
        served = await storage._photo_store().get_many(k for k, _ in blobs)
        return (refused_before_switch, first, refused_unverified, second, puts_second, third, refused_missing, fourth,
                dropped, row, left, served, blobs, await storage.load_pdf(row["stored"]))

    (before_switch, first, unverified, second, puts_second, third, missing, fourth, dropped, row, left, served, blobs,
     pdf_back) = run(monkeypatch, scenario)
    assert "MEDIA_STORE=r2" in before_switch
    assert first["photos"]["copied"] == 2 and first["photos"]["failed"] == 1 and first["documents"]["copied"] == 1
    assert "1 files not verified" in unverified
    assert second["photos"] == {"copied": 1, "already": 2, "bytes": 2000, "failed": 0, "in_postgres": 3}
    assert second["documents"]["already"] == 1 and puts_second == 1
    assert third["photos"]["copied"] == 0 and third["photos"]["already"] == 3 and third["documents"]["copied"] == 0
    assert "1 missing from R2" in missing and fourth["photos"]["copied"] == 1
    assert dropped == {"photo_blobs_deleted": 3, "photo_bytes_freed": 6000, "pdfs_moved": 1,
                       "pdf_bytes_freed": len(pdf)}
    assert left == [] and row["stored"] == {"r2": f"pdf/{sha}"} and pdf_back == pdf
    assert served == {k: (d, "image/jpeg") for k, d in blobs}  # every photo still readable, now from R2
    assert [fake.objects["photos/" + k][0].startswith(b"fe1:") for k, _ in blobs] == [False, False, True]  # the disc
    assert all(n.split("/")[0] in ("photos", "documents") and len(n.split("/")[-1]) >= 40 for n in fake.objects)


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
        return other, own, pdfs, other_pdf, rows, swept, keys, disc_keys

    other, own, pdfs, other_pdf, rows, swept, keys, disc_keys = run(monkeypatch, scenario)
    assert other == [403, 403] and other_pdf == 403
    assert own["photos"]["front"] == photo  # the original, read back from R2
    assert own["license_disk_photo"] == disc  # the disc, sealed in R2, back byte for byte through the route
    assert len(disc_keys) == 2 and len(keys) == 4  # the disc's original and display copy; the car photo's two
    assert all(fake.objects["photos/" + k][0].startswith(b"fe1:") == (k in disc_keys) for k in keys)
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
    assert not fake.objects["photos/" + front][0].startswith(b"fe1:")  # ...into R2: a car photo plain,
    assert fake.objects["photos/" + disc_key][0].startswith(b"fe1:")  # the disc photo sealed
    assert back_code == 0 and back == {"photos": photos, "license_disk_photo": disc}  # and back, exactly, from R2


def _jpeg_data_url(colour: str) -> str:
    from PIL import Image
    out = io.BytesIO()
    Image.new("RGB", (800, 600), colour).save(out, "JPEG", quality=80)
    return "data:image/jpeg;base64," + base64.b64encode(out.getvalue()).decode()
