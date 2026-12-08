"""Private file storage on Cloudflare R2 (#148), over its S3 API. botocore signs every call (SigV4); nothing here does
its own crypto beyond core.field_crypto.

- **The bucket is private**: no r2.dev link, no custom domain. Files reach people only through TradeAPP's own
  permission-checked routes, which read them here and send them on (owner, 8 December 2026: photos are revalidated on
  every view, ETag/304). `url_for` can sign a short-lived link, but no route hands one out.
- **The key** is an Object Read & Write token for this one bucket (R2_ACCESS_KEY_ID / R2_SECRET_ACCESS_KEY). Never
  logged: botocore's own logger is held at WARNING, which never prints a request.
- **Object names** carry no personal data: "<namespace>/<kind>/<content hash>", e.g. "photos/display/3fa9…",
  "documents/pdf/91c2…". A namespace is one file type; a later file type is a new namespace, not new plumbing.
- **Sealed files**: a sealed namespace (stored PDFs, which hold owners' names) and, in the photo namespace, each
  licence disc photo (originals and display copies; owner, 8 December 2026) are encrypted before upload with the
  field encryption key (core/field_crypto, AES-256-GCM bound to the object's name) and opened after download, so the
  bucket key alone never reads them. Car photos rely on R2's own encryption at rest, which every file also has.
- **Bounded**: 5 s to connect, 30 s to read, 3 attempts in all (botocore's standard retry mode), at most CONCURRENCY
  calls at once per store.

The one-time copy from Postgres (`copy_all`) and the later removal of the Postgres copies (`drop_postgres_copies`) are
here too, run by scripts/r2_copy.py and scripts/r2_drop_postgres_copies.py.
"""
from __future__ import annotations

import asyncio
import base64
import functools
import hashlib
import logging
import os
from typing import Optional

from core import field_crypto

logger = logging.getLogger(__name__)
logging.getLogger("botocore").setLevel(logging.WARNING)  # its DEBUG output prints signed requests: never shown

VARS = ("R2_ACCESS_KEY_ID", "R2_SECRET_ACCESS_KEY", "R2_ENDPOINT", "R2_BUCKET")
CONCURRENCY = 8
LINK_SECONDS = 300
SEALED = field_crypto.PREFIX.encode() + b":"  # how a sealed file starts; a JPEG, PNG or WebP never does


def missing() -> list:
    """The R2 settings not set (all four are needed)."""
    return [v for v in VARS if not (os.environ.get(v) or "").strip()]


def endpoint_problem() -> Optional[str]:
    """Why R2_ENDPOINT can't be used, or None. Files only ever travel over https (plain http only to this machine,
    for the tests' fake server)."""
    url = (os.environ.get("R2_ENDPOINT") or "").strip()
    if url.startswith("https://") or url.startswith(("http://127.0.0.1", "http://localhost")):
        return None
    return "R2_ENDPOINT must be an https:// address"


@functools.lru_cache(maxsize=1)
def _client(endpoint: str, key_id: str, secret: str):
    """One S3 client per process, shared by every namespace (making one loads botocore's S3 model: about 1-2 s and
    30 MB, once). Thread-safe; its connection pool fits every store's CONCURRENCY calls at once."""
    import botocore.session
    from botocore.config import Config
    return botocore.session.get_session().create_client(
        "s3", region_name="auto", endpoint_url=endpoint, aws_access_key_id=key_id, aws_secret_access_key=secret,
        config=Config(signature_version="s3v4", connect_timeout=5, read_timeout=30,
                      retries={"total_max_attempts": 3, "mode": "standard"}, max_pool_connections=CONCURRENCY * 4,
                      s3={"addressing_style": "path"},
                      # R2 checks the Content-MD5 sent with each upload; the newer default checksums aren't needed
                      request_checksum_calculation="when_required", response_checksum_validation="when_required"))


class R2Blobs:
    """Files in one namespace of the bucket, with the calls of core.storage.PostgresBlobs: put, get, get_many,
    delete, keys, plus exists and url_for."""

    def __init__(self, namespace: str, sealed: bool = False):
        self.namespace, self.sealed = namespace, sealed
        self._sem: Optional[asyncio.Semaphore] = None

    def _c(self):
        return _client(os.environ["R2_ENDPOINT"].strip(), os.environ["R2_ACCESS_KEY_ID"].strip(),
                       os.environ["R2_SECRET_ACCESS_KEY"].strip())

    @property
    def bucket(self) -> str:
        return os.environ["R2_BUCKET"].strip()

    def name(self, key: str) -> str:
        return f"{self.namespace}/{key}"

    async def _run(self, fn, *args):
        """`fn` on a worker thread (botocore is synchronous; its client is thread-safe), CONCURRENCY at a time."""
        if self._sem is None:
            self._sem = asyncio.Semaphore(CONCURRENCY)
        async with self._sem:
            return await asyncio.to_thread(fn, *args)

    # ------------------------------------------------------------------ synchronous calls, run on a worker thread

    def _put(self, key: str, data: bytes, content_type: str, sealed: bool) -> None:
        body = field_crypto.seal_bytes(data, self.name(key)) if self.sealed or sealed else data
        self._c().put_object(Bucket=self.bucket, Key=self.name(key), Body=body, ContentType=content_type,
                             ContentMD5=base64.b64encode(hashlib.md5(body).digest()).decode())  # noqa: S324 (R2's check)

    def _get(self, key: str):
        from botocore.exceptions import ClientError
        try:
            r = self._c().get_object(Bucket=self.bucket, Key=self.name(key))
        except ClientError as e:
            if e.response.get("Error", {}).get("Code") in ("NoSuchKey", "404"):
                return None
            raise
        with r["Body"] as body:
            data = body.read()
        if self.sealed or data.startswith(SEALED):  # a sealed namespace, or one sealed file (a disc photo)
            data = field_crypto.open_bytes(data, self.name(key))
        return data, r.get("ContentType") or "application/octet-stream"

    def _exists(self, key: str) -> bool:
        from botocore.exceptions import ClientError
        try:
            self._c().head_object(Bucket=self.bucket, Key=self.name(key))
            return True
        except ClientError as e:
            if e.response.get("Error", {}).get("Code") in ("NoSuchKey", "404", "NotFound"):
                return False
            raise

    def _delete(self, key: str) -> None:
        self._c().delete_object(Bucket=self.bucket, Key=self.name(key))

    def _keys(self) -> set:
        out, prefix = set(), self.namespace + "/"
        for page in self._c().get_paginator("list_objects_v2").paginate(Bucket=self.bucket, Prefix=prefix):
            out |= {o["Key"][len(prefix):] for o in page.get("Contents") or []}
        return out

    # ------------------------------------------------------------------ the store's calls

    async def put(self, key: str, data: bytes, content_type: str, sealed: bool = False) -> None:
        """Store `data` under `key`. Always uploaded (an upload of the same name replaces it), never skipped on a
        guess that it is there: a put that returns has stored these bytes. `sealed`: this one file is sealed (in a
        sealed namespace every file is)."""
        await self._run(self._put, key, data, content_type, sealed)

    async def get(self, key: str):
        """(bytes, content type), or None when there is no such file. A sealed file that won't open raises."""
        return await self._run(self._get, key)

    async def get_many(self, keys) -> dict:
        keys = sorted(set(keys))
        got = await asyncio.gather(*(self.get(k) for k in keys))
        return {k: g for k, g in zip(keys, got) if g is not None}

    async def exists(self, key: str) -> bool:
        return await self._run(self._exists, key)

    async def delete(self, keys) -> None:
        await asyncio.gather(*(self._run(self._delete, k) for k in sorted(set(keys or ()))))

    async def keys(self) -> set:
        return await self._run(self._keys)

    def url_for(self, key: str, seconds: int = LINK_SECONDS) -> str:
        """A link to one file that works for `seconds` (signed with the key; the bucket stays private). Not for a
        sealed namespace, whose files only TradeAPP can open (nor for a single sealed file, a disc photo: its link would
        give the sealed bytes). Unused (owner, 8 December 2026): every file is streamed through the app (see above)."""
        if self.sealed:
            raise ValueError("a sealed file has no direct link")
        return self._c().generate_presigned_url("get_object", Params={"Bucket": self.bucket, "Key": self.name(key)},
                                                ExpiresIn=seconds)


# ----------------------------------------------------------------------------- the one-time copy, and the clean-up

PROGRESS = "r2_copies"  # one row per file copied and verified: {"id": object name, "sha256", "size", "verified_at"}
BATCH = 50


def _sha(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


async def _verified(names) -> dict:
    from core.db import db
    names = list(names)
    rows = await db[PROGRESS].find({"id": {"$in": names}}, {"_id": 0, "id": 1, "sha256": 1}).to_list(None) if names else []
    return {r["id"]: r["sha256"] for r in rows}


async def _copy_one(store: R2Blobs, key: str, data: bytes, typ: str, sealed: bool = False) -> int:
    """Upload one file, read it back and compare its hash, then record it as verified. Returns its size. Raises when
    the copy doesn't match (nothing recorded, so the next run copies it again)."""
    from core.db import db
    from core.util import now_utc
    await store.put(key, data, typ, sealed=sealed)
    back = await store.get(key)
    if back is None or _sha(back[0]) != _sha(data) or back[1] != typ:
        raise RuntimeError(f"R2 copy of {store.name(key)} did not verify")
    await db[PROGRESS].update_one({"id": store.name(key)}, {"$set": {
        "sha256": _sha(data), "size": len(data), "verified_at": now_utc()}}, upsert=True)
    return len(data)


async def _ids(coll: str, last: str, flt: dict) -> list:
    from core.db import db
    return [r["id"] for r in await db[coll].find({**flt, "id": {"$gt": last}}, {"_id": 0, "id": 1})
            .sort("id", 1).limit(BATCH).to_list(BATCH)]


async def _disc_keys() -> set:
    """The blobs of every licence disc photo a manifest names, a live car's or a trashed one's: sealed in R2."""
    import governance
    from core import photo_store
    from core.db import db
    out = set()
    for doc in await db[photo_store.MEDIA].find({}, {"_id": 0, "license_disk_photo": 1}).to_list(None):
        out |= photo_store._keys({"license_disk_photo": doc.get("license_disk_photo")})
    for entry in await db[governance.TRASH_COLLECTION].find({"collection": "submissions"},
                                                            {"_id": 0, "bundle": 1}).to_list(None):
        for part in entry.get("bundle") or []:
            if part.get("collection") == photo_store.MEDIA:
                for doc in part.get("documents") or []:
                    out |= photo_store._keys({"license_disk_photo": doc.get("license_disk_photo")})
    return out


async def copy_photos(store: R2Blobs) -> dict:
    """Every photo blob in Postgres (photo_blobs) copied to `store` and verified, one at a time; a licence disc photo's
    blobs sealed. A blob whose bytes don't match its own content hash is reported, never copied (nor ever removed from
    Postgres)."""
    from core.db import db
    from core.storage import PostgresBlobs
    pg, out, last = PostgresBlobs(), {"copied": 0, "already": 0, "bytes": 0, "failed": 0}, ""
    discs = await _disc_keys()
    while ids := await _ids(PostgresBlobs.COLL, last, {}):
        done = await _verified(store.name(k) for k in ids)
        for key in ids:
            if store.name(key) in done and await store.exists(key):  # recorded, and still there
                out["already"] += 1
                continue
            try:
                got = await pg.get(key)
                if got is None:
                    continue  # swept meanwhile
                if _sha(got[0])[:len(key.split("/")[-1])] != key.split("/")[-1]:
                    raise RuntimeError(f"photo blob {key} doesn't match its own hash in Postgres; left as it is")
                out["bytes"] += await _copy_one(store, key, *got, sealed=key in discs)
                out["copied"] += 1
            except Exception:
                out["failed"] += 1
                logger.exception("R2 copy: photo %s not copied; run the copy again", key)
        last = ids[-1]
    out["in_postgres"] = len(await db[PostgresBlobs.COLL].find({}, {"_id": 0, "id": 1}).to_list(None))
    return out


def pdf_key(sha256: str) -> str:
    return f"pdf/{sha256}"


async def copy_documents(store: R2Blobs) -> dict:
    """Every stored PDF still held inline (stored_documents.stored.pdf_b64) copied to `store` (sealed) and verified,
    one row at a time. A row whose bytes don't match its own sha256 is reported, never copied."""
    from core.db import db
    out, last = {"copied": 0, "already": 0, "bytes": 0, "failed": 0, "inline": 0}, ""
    while ids := await _ids("stored_documents", last, {"stored.pdf_b64": {"$exists": True}}):
        for row_id in ids:
            out["inline"] += 1
            try:
                row = await db.stored_documents.find_one({"id": row_id}, {"_id": 0, "sha256": 1, "stored": 1})
                if not row or "pdf_b64" not in (row.get("stored") or {}):
                    continue
                key = pdf_key(row["sha256"])
                if store.name(key) in await _verified([store.name(key)]) and await store.exists(key):
                    out["already"] += 1
                    continue
                pdf = base64.b64decode(row["stored"]["pdf_b64"])
                if _sha(pdf) != row["sha256"]:
                    raise RuntimeError(f"stored PDF {row_id} doesn't match its sha256 in Postgres; left as it is")
                out["bytes"] += await _copy_one(store, key, pdf, "application/pdf")
                out["copied"] += 1
            except Exception:
                out["failed"] += 1
                logger.exception("R2 copy: stored PDF %s not copied; run the copy again", row_id)
        last = ids[-1]
    return out


async def copy_all() -> dict:
    """The one-time copy (scripts/r2_copy.py): photos and stored PDFs. Resumable and idempotent: a file recorded as
    verified is skipped, anything else is copied (again). Never changes or deletes anything in Postgres."""
    from core import storage
    if why := storage.r2_problem():
        raise RuntimeError(f"R2 can't be used: {why}")
    return {"photos": await copy_photos(storage.r2_store("photos")),
            "documents": await copy_documents(storage.documents())}


async def drop_postgres_copies() -> dict:
    """The clean-up after the copy (scripts/r2_drop_postgres_copies.py): Postgres's copies of photos and stored PDFs
    removed, so Neon keeps only records. Refuses, changing nothing, unless MEDIA_STORE=r2 (no new file lands in
    Postgres meanwhile) and every file is recorded as verified AND is in R2 now. Then photo_blobs rows are deleted
    and each stored PDF row points at its R2 copy. Stored PDFs in the trash stay inline until purged."""
    from core import storage
    from core.db import db
    if storage.MEDIA_STORE != "r2" or storage.r2_problem():
        raise RuntimeError("refused: set MEDIA_STORE=r2 (with the R2 settings) and restart first, so no new file "
                           "lands in Postgres")
    photos, docs = storage.r2_store("photos"), storage.documents()
    blob_rows = await db[storage.PostgresBlobs.COLL].find({}, {"_id": 0, "id": 1, "size": 1}).to_list(None)
    doc_rows = await db.stored_documents.find({"stored.pdf_b64": {"$exists": True}},
                                              {"_id": 0, "id": 1, "sha256": 1, "size_bytes": 1}).to_list(None)
    want = {photos.name(r["id"]): (photos, r["id"]) for r in blob_rows}
    want |= {docs.name(pdf_key(r["sha256"])): (docs, pdf_key(r["sha256"])) for r in doc_rows}
    verified, names = {}, list(want)
    for i in range(0, len(names), 500):
        verified |= await _verified(names[i:i + 500])
    unverified = [n for n in want if n not in verified]
    present = await asyncio.gather(*(s.exists(k) for n, (s, k) in want.items() if n in verified))
    if unverified or not all(present):
        raise RuntimeError(f"refused: {len(unverified)} files not verified, {present.count(False)} missing from R2; "
                           "run scripts/r2_copy.py again")
    for i in range(0, len(blob_rows), 200):
        await db[storage.PostgresBlobs.COLL].delete_many({"id": {"$in": [r["id"] for r in blob_rows[i:i + 200]]}})
    for r in doc_rows:
        await db.stored_documents.update_one({"id": r["id"], "stored.pdf_b64": {"$exists": True}},
                                             {"$set": {"stored": {"r2": pdf_key(r["sha256"])}}})
    return {"photo_blobs_deleted": len(blob_rows), "photo_bytes_freed": sum(int(r.get("size") or 0) for r in blob_rows),
            "pdfs_moved": len(doc_rows), "pdf_bytes_freed": sum(int(r.get("size_bytes") or 0) for r in doc_rows)}
