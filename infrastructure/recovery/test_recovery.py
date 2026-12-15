"""Real PostgreSQL processes with local doubles at provider boundaries. No cloud credentials."""
import base64
import hashlib
import io
import json
import os
import tempfile
from pathlib import Path

import psycopg
import pytest
from cryptography.exceptions import InvalidTag
from cryptography.hazmat.primitives.ciphers.aead import AESGCM

import archive
import database
import run
from core import recovery_check


class Store:
    def __init__(self):
        self.items = {}

    def get_paginator(self, name):
        assert name == "list_objects_v2"
        return self

    def paginate(self, Bucket):
        for name, data in self.items.items():
            yield {"Contents": [{"Key": name, "Size": len(data), "ETag": "tag"}]}

    def get_object(self, Key, **kwargs):
        data = self.items[Key]
        return {"Body": io.BytesIO(data), "ContentLength": len(data), "ContentType": "application/pdf"}

    def put_object(self, Key, Body, **kwargs):
        data = Body if isinstance(Body, bytes) else Body.read()
        if "IfNoneMatch" in kwargs:
            assert Key not in self.items
        self.items[Key] = data
        return {"VersionId": "fixture", "ChecksumSHA256": base64.b64encode(hashlib.sha256(data).digest()).decode()}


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
    key = "archives/" + result["run"]
    assert b"private-fixture" not in s3.items[key]
    assert "state/verified.json" not in s3.items
    with tempfile.TemporaryDirectory() as verifier:
        restored = run.restore(*directory(verifier), s3, KeyService(master), "bucket", "key", [field])
    assert restored == {**result, "mirrored": 1}
    assert "mirror/" + result["run"] + "/" + name in s3.items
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
