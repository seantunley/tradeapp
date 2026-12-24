"""Real PostgreSQL processes with local doubles at provider boundaries. No cloud credentials."""
import base64
import hashlib
import io
import json
import os
import signal
import tempfile
import time
from datetime import datetime, timezone
from types import SimpleNamespace
from pathlib import Path

import psycopg
from botocore.exceptions import ClientError
import pytest
from cryptography.exceptions import InvalidTag
from cryptography.hazmat.primitives.ciphers.aead import AESGCM

import archive
import database
import incremental
import maintenance
import vault
import run
from core import recovery_check


def test_worker_notes_link_attempts_and_only_emit_safe_counts(monkeypatch, capsys):
    monkeypatch.setattr(run, "ATTEMPT", {"job": "copy", "attempt": "a"*32})
    monkeypatch.setattr(run, "START", time.monotonic(), raising=False)
    monkeypatch.setattr(run, "POINT", None)
    run.note("started")
    monkeypatch.setattr(run, "POINT", "1799990000-" + "b"*32)
    run.note("passed", {"tables": ["private"], "objects": 12, "rows": -1, "url": "private"})
    first, last = map(json.loads, capsys.readouterr().out.splitlines())
    assert first["attempt"] == last["attempt"] and first["point"] is None
    assert last["point"] == run.POINT and last["objects"] == 12 and last["backup_event"] == 1
    assert {"tables", "rows", "url"}.isdisjoint(last)


class Store:
    """One item per page. Simulates hidden versions and conditional operations."""
    def __init__(self):
        self.items, self.noncurrent, self.touched = {}, {}, {}
        self.gets, self.puts, self.deletes = [], [], []
        self.meta = SimpleNamespace(endpoint_url="https://storage.invalid")
        self.versioning = "Enabled"

    def get_bucket_versioning(self, Bucket):
        return {"Status": self.versioning}

    def head_object(self, Bucket, Key, ChecksumMode):
        assert ChecksumMode == "ENABLED"
        data = self.items[Key]
        return {"ContentLength": len(data), "ChecksumSHA256": base64.b64encode(hashlib.sha256(data).digest()).decode()}

    def get_paginator(self, name):
        assert name in ("list_objects_v2", "list_object_versions")
        return SimpleNamespace(paginate=lambda **kw: self.pages(name, **kw))

    def pages(self, operation, Bucket, Prefix=""):
        versions = operation == "list_object_versions"
        sources = [(self.items, True)] + ([(self.noncurrent, False)] if versions else [])
        for items, current in sources:
            for name, data in list(items.items()):
                if name.startswith(Prefix):
                    yield {"IsTruncated": True, "Versions" if versions else "Contents": [
                        {"Key": name, "Size": len(data), "ETag": vault.digest(data),
                         "LastModified": datetime.fromtimestamp(self.touched.get(name, 1), timezone.utc),
                         "VersionId": "current" if current else "old", "IsLatest": current}]}
        yield {"IsTruncated": False}

    def get_object(self, Key, **kwargs):
        self.gets.append(Key)
        data = (self.noncurrent if kwargs.get("VersionId") == "old" else self.items)[Key]
        if "IfMatch" in kwargs:
            assert vault.digest(data) == kwargs["IfMatch"]
        return {"Body": io.BytesIO(data), "ContentLength": len(data), "ContentType": "application/pdf"}

    def put_object(self, Key, Body, **kwargs):
        data = Body if isinstance(Body, bytes) else Body.read()
        if "IfNoneMatch" in kwargs and Key in self.items:
            raise ClientError({"ResponseMetadata": {"HTTPStatusCode": 412}}, "PutObject")
        self.puts.append(Key)
        self.items[Key] = data
        return {"VersionId": "fixture", "ETag": vault.digest(data),
                "ChecksumSHA256": base64.b64encode(hashlib.sha256(data).digest()).decode()}

    def delete_object(self, Bucket, Key, IfMatch):
        assert vault.digest(self.items[Key]) == IfMatch
        self.deletes.append(Key)
        self.noncurrent[Key] = self.items.pop(Key)


class KeyService:
    def __init__(self, master):
        self.master = AESGCM(master)

    def generate_data_key(self, KeyId, KeySpec, EncryptionContext):
        assert KeySpec == "AES_256"
        nonce, raw = os.urandom(12), os.urandom(32)
        wrapped = self.master.encrypt(nonce, raw, json.dumps(EncryptionContext).encode())
        return {"Plaintext": raw, "CiphertextBlob": nonce + wrapped}

    def decrypt(self, KeyId, CiphertextBlob, EncryptionContext):
        nonce, sealed = CiphertextBlob[:12], CiphertextBlob[12:]
        return {"Plaintext": self.master.decrypt(nonce, sealed, json.dumps(EncryptionContext).encode())}


def source(params, digest, size):
    with psycopg.connect(**params) as conn:
        conn.execute("CREATE SCHEMA tradeapp")
        conn.execute("CREATE SCHEMA docstore_internal")
        for name in recovery_check.COLLECTIONS:
            conn.execute(psycopg.sql.SQL("CREATE TABLE {} (seq bigserial PRIMARY KEY, doc jsonb, raw_only boolean DEFAULT false, raw text)")
                         .format(psycopg.sql.Identifier("tradeapp", name)))
        conn.execute("INSERT INTO tradeapp.submissions(doc) VALUES (%s)", (json.dumps({"id": "a"}),))
        conn.execute("INSERT INTO tradeapp.stored_documents(doc) VALUES (%s)", (json.dumps({
            "id": "b", "submission_id": "a", "sha256": digest, "stored": {"r2": "pdf/" + digest}, "size_bytes": size}),))


def directory(root):
    path = Path(root) / "payload"
    path.mkdir()
    return Path(root), path


def test_roundtrip_across_disposable_servers(monkeypatch):
    master, field = os.urandom(32), os.urandom(32)
    r2, s3 = Store(), Store()
    pdf = b"%PDF-fixture"
    digest = hashlib.sha256(pdf).hexdigest()
    name = "documents/pdf/" + digest
    nonce = os.urandom(12)
    r2.items[name] = (b"fe1:" + hashlib.sha256(field).hexdigest()[:8].encode() + b":" + nonce
                      + AESGCM(field).encrypt(nonce, pdf, name.encode()))
    r2.items["brand-assets/fixture.jpg"] = b"private-fixture"
    with tempfile.TemporaryDirectory() as src, tempfile.TemporaryDirectory() as writer:
        # The test owns its source cluster. Production restore processes have no access
        # to the source or this provisioning path.
        admin, backup = os.urandom(32).hex(), os.urandom(32).hex()
        with monkeypatch.context() as m:
            tokens = iter((admin, os.urandom(32).hex()))
            m.setattr(database.secrets, "token_hex", lambda n: next(tokens))
            with database.local_server(Path(src)) as params:
                m.undo()
                source(params, digest, len(pdf))
                with psycopg.connect(**dict(params, user="postgres", password=admin), autocommit=True) as conn:
                    conn.execute(psycopg.sql.SQL("CREATE ROLE tradeapp_backup LOGIN PASSWORD {}")
                                 .format(psycopg.sql.Literal(backup)))
                    conn.execute(Path(__file__).with_name("access.sql").read_text())
                params.update(user="tradeapp_backup", password=backup, options="-c default_transaction_read_only=on -c timezone=UTC")
                with psycopg.connect(**params) as reader:
                    assert reader.execute("SELECT has_table_privilege('tradeapp.users','INSERT')").fetchone() == (False,)
                    assert reader.execute("SELECT has_sequence_privilege('tradeapp.users_seq_seq','UPDATE')").fetchone() == (False,)
                result = run.copy(*directory(writer), s3, KeyService(master), "bucket", "key", r2, "source", params)
    # Original cluster, archive writer and R2 no longer available.
    r2.items.clear()
    assert result["rows"] == 2
    assert result["objects"] == 2
    assert result["tables"] == len(recovery_check.COLLECTIONS)
    key = "points/" + result["run"]
    assert b"private-fixture" not in s3.items[key]
    assert "state/verified.json" not in s3.items
    with tempfile.TemporaryDirectory() as verifier:
        restored = run.restore(*directory(verifier), s3, KeyService(master), "bucket", "key", [field])
    assert restored == {**result, "mirrored": 1, "mirror_index": restored["mirror_index"]}
    assert "standby-sets/" + result["run"] in s3.items
    assert len(vault.pool(s3, "bucket", "standby-objects/")) == 1
    assert not any("brand-assets" in k for k in s3.items)
    good = s3.items["state/verified.json"]
    with tempfile.TemporaryDirectory() as fresh:
        with pytest.raises(ValueError, match="media"):
            run.restore(*directory(fresh), s3, KeyService(master), "bucket", "key", [os.urandom(32)])
    s3.items[key] = s3.items[key][:-1] + bytes([s3.items[key][-1] ^ 1])
    with tempfile.TemporaryDirectory() as fresh:
        with pytest.raises(InvalidTag):
            run.restore(*directory(fresh), s3, KeyService(master), "bucket", "key", [field])
        assert not list((Path(fresh) / "payload").iterdir())
    assert s3.items["state/verified.json"] == good


def capture(store, service, r2, params):
    with tempfile.TemporaryDirectory() as scratch:
        return run.copy(*directory(scratch), store, service, "bucket", "key", r2, "source", params)


def verify(store, service, field, point=None):
    with tempfile.TemporaryDirectory() as scratch:
        return run.restore(*directory(scratch), store, service, "bucket", "key", [field], historical=point)


def fixture_sources():
    field, nonce = os.urandom(32), os.urandom(12)
    content = b"%PDF-unique-test-document"
    name = "documents/pdf/" + vault.digest(content)
    r2 = Store()
    r2.items[name] = (b"fe1:" + vault.digest(field)[:8].encode() + b":" + nonce
                      + AESGCM(field).encrypt(nonce, content, name.encode()))
    r2.items["brand-assets/old.jpg"] = os.urandom(196608)
    return r2, field, content


def test_three_independent_postgres_points_and_retention():
    r2, field, content = fixture_sources()
    s3, service = Store(), KeyService(os.urandom(32))
    original = r2.items["brand-assets/old.jpg"]
    r2.items["brand-assets/same.jpg"] = original
    with tempfile.TemporaryDirectory() as src, database.local_server(Path(src)) as params:
        source(params, vault.digest(content), len(content))
        with psycopg.connect(**params) as conn:
            conn.execute("CREATE TABLE tradeapp.fixture (id integer primary key, payload text)")
            conn.execute("INSERT INTO tradeapp.fixture VALUES (1, repeat('a', 2500000))")
        first = capture(s3, service, r2, params)
        verify(s3, service, field)
        assert first["transfer"]["fetched"] == 3
        assert s3.puts.count("chunks/" + vault.digest(original)) == 1
        r2.gets.clear()
        second = capture(s3, service, r2, params)
        assert second["transfer"]["reused_blocks"] >= 2 and second["transfer"]["fetched"] == 0
        assert not r2.gets
        verify(s3, service, field)
        with psycopg.connect(**params) as conn:
            conn.execute("UPDATE tradeapp.fixture SET payload = left(payload,2499999) || 'b'")
        del r2.items["brand-assets/same.jpg"]
        r2.items["brand-assets/old.jpg"] = os.urandom(len(original))
        third = capture(s3, service, r2, params)
        assert third["transfer"]["reused_blocks"] >= 2
        assert r2.gets == ["brand-assets/old.jpg"]
        verify(s3, service, field)
        assert sum(p.startswith("standby-objects/") for p in s3.puts) == 1
    # Each historical point restores without the source, advisory catalog, or other manifests.
    r2.items.clear()
    del s3.items[incremental.CATALOG]
    proof = s3.items["state/verified.json"]
    for point in [first, second, third]:
        other = {p: s3.items.pop(p) for p in list(s3.items) if p.startswith("points/") and p != "points/" + point["run"]}
        assert verify(s3, service, field, point["run"])["objects"] == point["objects"]
        s3.items.update(other)
    assert s3.items["state/verified.json"] == proof
    stats = maintenance.collect(s3, service, "bucket", "key", apply=True)
    assert stats["points"] == 3 and stats["logical_bytes"] > stats["unique_bytes"] > stats["physical_bytes"]
    assert not s3.deletes
    print("fixture byte counts", stats["logical_bytes"], stats["unique_bytes"], stats["physical_bytes"])
    old = "chunks/" + vault.digest(original)
    for point in [first, second]:
        for prefix in ["points/", "standby-sets/"]:
            name = prefix + point["run"]
            s3.noncurrent[name] = s3.items.pop(name)
    # A hidden, still-restorable S3 version pins all of its chunks.
    maintenance.collect(s3, service, "bucket", "key", apply=True)
    assert old in s3.items and not s3.deletes
    s3.noncurrent.clear()
    stats = maintenance.collect(s3, service, "bucket", "key")
    assert stats["candidates"] > 0 and not s3.deletes
    maintenance.collect(s3, service, "bucket", "key", apply=True)
    assert old in s3.deletes and all(p.startswith("chunks/") for p in s3.deletes)
    assert verify(s3, service, field, third["run"])["rows"] == third["rows"]
    assert not maintenance.collect(s3, service, "bucket", "key", apply=True)["candidates"]


def test_reclamation_fails_closed_on_corrupt_or_missing_roots():
    r2, field, content = fixture_sources()
    s3, service = Store(), KeyService(os.urandom(32))
    with tempfile.TemporaryDirectory() as src, database.local_server(Path(src)) as params:
        source(params, vault.digest(content), len(content))
        point = capture(s3, service, r2, params)
    verify(s3, service, field)
    orphan = "chunks/" + vault.digest(b"uncommitted")
    s3.items[orphan] = b"aborted transfer"
    s3.touched[orphan] = time.time()
    assert maintenance.collect(s3, service, "bucket", "key", apply=True)["candidates"] == 0
    s3.touched[orphan] = 1
    s3.versioning = "Suspended"
    with pytest.raises(ValueError, match="versioning required"):
        maintenance.collect(s3, service, "bucket", "key", apply=True)
    s3.versioning = "Enabled"
    previous = "standby-sets/" + point["run"]
    s3.noncurrent[previous] = s3.items[previous].replace(b'"files"', b'"other"')
    with pytest.raises(ValueError, match="Unmatched standby"):
        maintenance.collect(s3, service, "bucket", "key", apply=True)
    s3.noncurrent.clear()
    original_pages = s3.pages
    s3.pages = lambda *args, **kw: list(original_pages(*args, **kw))[:-1]
    with pytest.raises(ValueError, match="Incomplete listing"):
        maintenance.collect(s3, service, "bucket", "key", apply=True)
    s3.pages = original_pages
    mirror = next(k for k in s3.items if k.startswith("standby-objects/"))
    s3.items[mirror] = bytes(len(s3.items[mirror]))
    with pytest.raises(ValueError, match="Incorrect standby object"):
        verify(s3, service, field)
    p = "points/" + point["run"]
    original = s3.items[p]
    s3.items[p] = original[:-1] + bytes([original[-1] ^ 1])
    with pytest.raises(InvalidTag):
        maintenance.collect(s3, service, "bucket", "key", apply=True)
    s3.items[p] = original
    address = "chunks/" + vault.digest(r2.items["brand-assets/old.jpg"])
    raw = s3.items.pop(address)
    with pytest.raises(ValueError, match="Incomplete content pool"):
        maintenance.collect(s3, service, "bucket", "key", apply=True)
    s3.items[address] = raw[:-1] + bytes([raw[-1] ^ 1])
    with pytest.raises(InvalidTag):
        verify(s3, service, field)
    assert not s3.deletes


def test_interrupted_upload_never_commits_and_can_resume_without_rewriting(monkeypatch):
    r2, _, _ = fixture_sources()
    s3, service = Store(), KeyService(os.urandom(32))
    media = "chunks/" + vault.digest(r2.items["brand-assets/old.jpg"])
    original = s3.put_object

    def interrupt(Key, **kwargs):
        if Key.startswith("points/"):
            raise OSError("connection lost")
        return original(Key=Key, **kwargs)

    def small_dump(params, folder):
        (folder / "database.dump").mkdir()
        (folder / "database.dump" / "toc.dat").write_bytes(b"test")
        return {"tables": {}}

    monkeypatch.setattr(database, "dump", small_dump)
    monkeypatch.setattr(s3, "put_object", interrupt)
    with pytest.raises(OSError, match="connection lost"):
        capture(s3, service, r2, {})
    assert s3.items and all(k.startswith("chunks/") for k in s3.items)
    monkeypatch.setattr(s3, "put_object", original)
    resumed = capture(s3, service, r2, {})
    assert s3.puts.count(media) == 1 and resumed["transfer"]["new_bytes"] == 0
    assert resumed["transfer"]["fetched"] == 2  # unverified inventory cannot skip source reads
    assert "points/" + resumed["run"] in s3.items


def changing_media(monkeypatch, change):
    """A copy during which `change(r2, name, read)` runs before each file of the source is read, `read` counting them."""
    r2, _, _ = fixture_sources()
    s3, service, dumps, reads = Store(), KeyService(os.urandom(32)), [], []
    get = r2.get_object

    def dump(params, folder):
        (folder / "database.dump").mkdir()  # fails if an earlier attempt left its files
        (folder / "database.dump" / "toc.dat").write_bytes(b"test")
        dumps.append(1)
        return {"tables": {}}

    def read(Key, **kwargs):
        reads.append(Key)
        change(r2, Key, len(reads))
        if Key not in r2.items:
            raise ClientError({"Error": {"Code": "NoSuchKey"}}, "GetObject")
        if vault.digest(r2.items[Key]) != kwargs["IfMatch"]:
            raise ClientError({"Error": {"Code": "PreconditionFailed"}}, "GetObject")
        return get(Key=Key, **kwargs)

    monkeypatch.setattr(database, "dump", dump)
    monkeypatch.setattr(r2, "get_object", read)
    monkeypatch.setattr(run.time, "sleep", lambda _: None)
    return (lambda: capture(s3, service, r2, {})), s3, dumps, reads


def test_a_photo_added_during_the_copy_waits_for_the_next_one(monkeypatch):
    def add(r2, name, read):
        r2.items["brand-assets/new-" + str(read) + ".jpg"] = b"new"

    copy, s3, dumps, reads = changing_media(monkeypatch, add)
    result = copy()
    assert result["objects"] == 2 and len(dumps) == 1 and "points/" + result["run"] in s3.items
    assert copy()["objects"] == 4


def test_a_photo_replaced_or_deleted_before_it_is_read_starts_the_copy_again(monkeypatch):
    def once(r2, name, read):
        if read == 1:
            r2.items[name] = r2.items[name] + b"."  # stored again under the same name
        elif name.startswith("brand-assets") and len(dumps) == 2:
            r2.items.pop(name)

    copy, s3, dumps, reads = changing_media(monkeypatch, once)
    result = copy()
    assert len(dumps) == 3 and result["objects"] == 1
    assert [k for k in s3.items if k.startswith("points/")] == ["points/" + result["run"]]  # only the finished one


def test_media_that_never_settles_fails_with_its_reason_and_no_point(monkeypatch):
    def always(r2, name, read):
        r2.items[name] = r2.items[name] + b"."

    copy, s3, dumps, _ = changing_media(monkeypatch, always)
    with pytest.raises(incremental.MediaChanged) as error:
        copy()
    assert run.failure_reason(error.value) == "media" and len(dumps) == 3
    assert not any(k.startswith(("points/", "state/")) for k in s3.items)


@pytest.mark.parametrize("limit,value,reason", [("MAX_FILES", 1, "limit_files"), ("HALF", 1000, "limit_size")])
def test_a_source_over_a_limit_says_which(monkeypatch, limit, value, reason):
    copy, s3, dumps, reads = changing_media(monkeypatch, lambda *_: None)
    monkeypatch.setattr(archive, limit, value)
    with pytest.raises(incremental.OverLimit) as error:
        copy()
    assert run.failure_reason(error.value) == reason and len(dumps) == 1 and not reads  # not retried, nothing read


@pytest.mark.parametrize("interrupt", [signal.SIGALRM, signal.SIGTERM])
def test_task_interruption_releases_own_lock(interrupt):
    s3 = Store()
    previous = signal.signal(interrupt, run.stop)
    try:
        with pytest.raises(run.Stopped):
            with vault.exclusive(s3, "bucket"):
                signal.raise_signal(interrupt)
        assert vault.LOCK not in s3.items and s3.deletes == [vault.LOCK]
    finally:
        signal.signal(interrupt, previous)


def test_recovery_mutex_and_failure_release():
    s3 = Store()
    with pytest.raises(ValueError, match="interrupted"):
        with vault.exclusive(s3, "bucket"):
            with pytest.raises(vault.Busy):
                with vault.exclusive(s3, "bucket"):
                    pytest.fail("Concurrent recovery task ran")
            raise ValueError("interrupted")
    with vault.exclusive(s3, "bucket"):
        assert vault.LOCK in s3.items
    assert s3.deletes == [vault.LOCK, vault.LOCK]


def test_legacy_archive_restores_without_v2_state():
    r2, field, content = fixture_sources()
    s3, service = Store(), KeyService(os.urandom(32))
    run_id = str(int(time.time())) + "-" + os.urandom(16).hex()
    with tempfile.TemporaryDirectory() as src, database.local_server(Path(src)) as params:
        source(params, vault.digest(content), len(content))
        root, payload = directory(src)
        with psycopg.connect(**params) as conn:
            fingerprint = database.fingerprint(conn)
        database.execute(["pg_dump", "--format=custom", "--file=" + str(payload / "database.dump"),
                          "--schema=tradeapp", "--schema=docstore_internal", "-h", params["host"],
                          "-p", params["port"], "-U", params["user"], "-d", params["dbname"]],
                         {"PGPASSWORD": params["password"]})
        objects = {}
        for name, data in r2.items.items():
            path = payload / "objects" / name
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_bytes(data)
            objects[name] = [vault.digest(data), "application/pdf"]
        manifest = dict(version=1, run=run_id, database=fingerprint, objects=objects,
                        dump=archive.sha(payload / "database.dump"))
        (payload / "manifest.json").write_bytes(vault.encode(manifest))
        s3.items["archives/" + run_id] = archive.pack(root, payload, service, "key", "bucket", run_id).read_bytes()
    assert verify(s3, service, field, run_id)["objects"] == 2
    assert not s3.puts


@pytest.mark.parametrize("path", ["../secret", "/root", "objects/photos/../x", "objects/photos//bad",
                                 "objects/unknown/test", "objects/photos/./ok", "objects/documents/test\\evil"])
def test_reject_unsafe_path(path):
    assert not archive.acceptable(path)


def test_source_connection():
    params = database.source("postgresql://tradeapp_backup:fixture@ep-example.eu-west-1.aws.neon.tech/test?sslmode=disable")
    assert params["sslmode"] == "verify-full"
    for user, host in [("owner", "ep-example.eu.aws.neon.tech"), ("tradeapp_backup", "ep-x-pooler.eu.aws.neon.tech"),
                       ("tradeapp_backup", "example.org")]:
        with pytest.raises(ValueError):
            database.source(f"postgresql://{user}:fixture@{host}/test")
