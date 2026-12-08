"""Private file storage on Cloudflare R2 (#148), over its S3 API. botocore signs every call (SigV4); nothing here does
its own crypto beyond core.field_crypto.

- **The bucket is private**: no r2.dev link, no custom domain, and no signed links. Files reach people only through
  TradeAPP's own permission-checked routes, which read them here and send them on (owner, 8 December 2026: photos are
  revalidated on every view, ETag/304).
- **The key** is an Object Read & Write token for this one bucket (R2_ACCESS_KEY_ID / R2_SECRET_ACCESS_KEY). Never
  logged: botocore's own logger is held at WARNING, which never prints a request.
- **The endpoint** is Cloudflare R2's own https address, checked by parsing it (`endpoint_problem`); plain http only to
  this machine, and only in tests (the fake server).
- **Object names** carry no personal data: "<namespace>/<kind>/<content hash>", e.g. "photos/display/3fa9…",
  "documents/pdf/91c2…". A namespace is one file type; a later file type is a new namespace, not new plumbing.
- **Every file is sealed** before upload with the field encryption key (core/field_crypto, AES-256-GCM bound to the
  object's name) and opened after download, so the bucket key alone never reads one, and a file that isn't sealed
  is refused. The owner asked for licence disc photos and stored PDFs to be encrypted (8 December 2026); photos are
  stored by content hash, so a disc photo and a car photo with the same bytes are one object, and sealing every
  photo is what keeps the disc sealed whichever is uploaded last (#593 review). Cost: CPU only, about 1 ms per MB.
- **Bounded**: 5 s to connect, 30 s to read, 3 attempts in all (botocore's standard retry mode), and at most
  CONCURRENCY calls running at once per store, counted on their threads (see `_run`).

The one-time copy from Postgres (`copy_all`), the removal of the Postgres copies (`drop_postgres_copies`) and the way
back (`back_to_postgres`) are here too, run by scripts/r2_copy.py, scripts/r2_drop_postgres_copies.py and
scripts/r2_back_to_postgres.py.
"""
from __future__ import annotations

import asyncio
import base64
import binascii
import functools
import hashlib
import logging
import os
import re
from concurrent.futures import ThreadPoolExecutor
from typing import Optional
from urllib.parse import urlsplit

from core import field_crypto

logger = logging.getLogger(__name__)
logging.getLogger("botocore").setLevel(logging.WARNING)  # its DEBUG output prints signed requests: never shown

VARS = ("R2_ACCESS_KEY_ID", "R2_SECRET_ACCESS_KEY", "R2_ENDPOINT", "R2_BUCKET")
CONCURRENCY = 8
# R2's S3 address: https://<account id>.r2.cloudflarestorage.com, or in a jurisdiction (.eu., .fedramp.).
R2_HOST = re.compile(r"[0-9a-f]{32}(\.(eu|fedramp))?\.r2\.cloudflarestorage\.com")
LOOPBACK = ("127.0.0.1", "::1", "localhost")


def missing() -> list:
    """The R2 settings not set (all four are needed)."""
    return [v for v in VARS if not (os.environ.get(v) or "").strip()]


def endpoint_problem() -> Optional[str]:
    """Why R2_ENDPOINT can't be used, or None. Parsed, never matched as text: exactly Cloudflare R2's https host (no
    user, port, path or query), or, in tests only, plain http to this machine for the fake server."""
    from core.config import APP_ENV
    try:
        url = urlsplit((os.environ.get("R2_ENDPOINT") or "").strip())
        host, port = url.hostname or "", url.port
    except ValueError:
        return "R2_ENDPOINT is not a valid address"
    if url.username is not None or url.password is not None or url.path not in ("", "/") or url.query or url.fragment:
        return "R2_ENDPOINT must be the bucket's S3 address alone: no user, path or query"
    if url.scheme == "https" and port in (None, 443) and R2_HOST.fullmatch(host):
        return None
    if APP_ENV == "test" and url.scheme == "http" and host in LOOPBACK:
        return None  # the tests' fake server on this machine
    return "R2_ENDPOINT must be https://<account id>.r2.cloudflarestorage.com (or .eu. for the EU jurisdiction)"


def destination() -> str:
    """Where files go: the endpoint and bucket. A verified copy counts only for the destination it was made to."""
    return f"{os.environ['R2_ENDPOINT'].strip().rstrip('/')}/{os.environ['R2_BUCKET'].strip()}"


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


def _missing(e) -> bool:
    return e.response.get("Error", {}).get("Code") in ("NoSuchKey", "404", "NotFound")


async def all_of(coros) -> list:
    """Run `coros` at once and return their results, in order, once every one has ended. Unlike asyncio.gather, a
    cancellation or an error never leaves the rest running behind the caller's back: they are cancelled and waited
    for (a TaskGroup), each waiting for its own R2 call (`_run`). The first error is raised as itself."""
    try:
        async with asyncio.TaskGroup() as group:
            tasks = [group.create_task(c) for c in coros]
    except ExceptionGroup as e:
        raise e.exceptions[0] from None
    return [t.result() for t in tasks]


class R2Blobs:
    """Files in one namespace of the bucket, all sealed, with the calls of core.storage.PostgresBlobs: put, get,
    get_many, delete, keys, plus exists, and `read` (bytes, type and ETag) for the copy's checks."""

    def __init__(self, namespace: str):
        self.namespace = namespace
        # CONCURRENCY threads: at most that many calls running at once, however many callers gave up waiting.
        self._pool = ThreadPoolExecutor(max_workers=CONCURRENCY, thread_name_prefix=f"r2-{namespace}")

    def _c(self):
        return _client(os.environ["R2_ENDPOINT"].strip(), os.environ["R2_ACCESS_KEY_ID"].strip(),
                       os.environ["R2_SECRET_ACCESS_KEY"].strip())

    @property
    def bucket(self) -> str:
        return os.environ["R2_BUCKET"].strip()

    def name(self, key: str) -> str:
        return f"{self.namespace}/{key}"

    async def _run(self, fn, *args):
        """`fn` on one of this store's threads (botocore is synchronous; its client is thread-safe). A caller cancelled
        while its call runs waits for the call to end (botocore's timeouts bound that) before the cancellation goes
        on, so nothing it holds (a lock, a transaction) is let go while the call can still change the bucket. A call
        not started yet is dropped."""
        job = self._pool.submit(fn, *args)
        done = asyncio.wrap_future(job)
        try:
            return await asyncio.shield(done)
        except asyncio.CancelledError:
            job.cancel()  # not started: never runs
            while not done.done():
                try:
                    await asyncio.wait({done})
                except asyncio.CancelledError:
                    continue  # cancelled again: the call still has to end first
            if not done.cancelled() and done.exception() is not None:
                logger.warning("R2: a cancelled call to %s also failed (%s)", self.namespace,
                               type(done.exception()).__name__)
            raise

    # ------------------------------------------------------------------ synchronous calls, run on a worker thread

    def _put(self, key: str, data: bytes, content_type: str) -> Optional[str]:
        body = field_crypto.seal_bytes(data, self.name(key))
        r = self._c().put_object(Bucket=self.bucket, Key=self.name(key), Body=body, ContentType=content_type,
                                 ContentMD5=base64.b64encode(hashlib.md5(body).digest()).decode())  # noqa: S324 (R2's check)
        return r.get("ETag")

    def _read(self, key: str):
        from botocore.exceptions import ClientError
        try:
            r = self._c().get_object(Bucket=self.bucket, Key=self.name(key))
        except ClientError as e:
            if _missing(e):
                return None
            raise
        with r["Body"] as body:
            data = body.read()
        # Opened under its own name with the field key: a file not sealed, sealed for another name, or changed raises.
        return field_crypto.open_bytes(data, self.name(key)), r.get("ContentType") or "application/octet-stream", \
            r.get("ETag")

    def _etag(self, key: str) -> Optional[str]:
        from botocore.exceptions import ClientError
        try:
            return self._c().head_object(Bucket=self.bucket, Key=self.name(key)).get("ETag")
        except ClientError as e:
            if _missing(e):
                return None
            raise

    def _delete(self, key: str) -> None:
        self._c().delete_object(Bucket=self.bucket, Key=self.name(key))

    def _keys(self) -> set:
        out, prefix = set(), self.namespace + "/"
        for page in self._c().get_paginator("list_objects_v2").paginate(Bucket=self.bucket, Prefix=prefix):
            out |= {o["Key"][len(prefix):] for o in page.get("Contents") or []}
        return out

    # ------------------------------------------------------------------ the store's calls

    async def put(self, key: str, data: bytes, content_type: str) -> Optional[str]:
        """Store `data` under `key`, sealed. Always uploaded (an upload of the same name replaces it), never skipped
        on a guess that it is there: a put that returns has stored these bytes. Returns the object's ETag."""
        return await self._run(self._put, key, data, content_type)

    async def read(self, key: str):
        """(bytes, content type, ETag), or None when there is no such file. A file that won't open raises."""
        return await self._run(self._read, key)

    async def get(self, key: str):
        """(bytes, content type), or None when there is no such file. A file that won't open raises."""
        got = await self.read(key)
        return got and got[:2]

    async def get_many(self, keys) -> dict:
        keys = sorted(set(keys))
        got = await all_of((self.get(k) for k in keys))
        return {k: g for k, g in zip(keys, got) if g is not None}

    async def etag(self, key: str) -> Optional[str]:
        return await self._run(self._etag, key)

    async def exists(self, key: str) -> bool:
        return await self.etag(key) is not None

    async def delete(self, keys) -> None:
        await all_of((self._run(self._delete, k) for k in sorted(set(keys or ()))))

    async def keys(self) -> set:
        return await self._run(self._keys)


# ----------------------------------------------------------------------------- the one-time copy, and the clean-up

PROGRESS = "r2_copies"  # one row per file copied and verified: {"id": object name, "dest", "sha256", "etag", ...}
BATCH = 50


def _sha(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


async def _marks(names) -> dict:
    """{object name: its record} for the files verified at this destination, sealed."""
    from core.db import db
    names = list(names)
    if not names:
        return {}
    rows = await db[PROGRESS].find({"id": {"$in": names}, "dest": destination(), "sealed": True},
                                   {"_id": 0}).to_list(None)
    return {r["id"]: r for r in rows}


async def _copy_one(store: R2Blobs, key: str, data: bytes, typ: str) -> int:
    """Upload one file, read it back (it opens: sealed) and compare its hash, type and ETag, then record it as verified
    for this destination and that very object (its ETag). Returns its size. Raises when the copy doesn't match
    (nothing recorded, so the next run copies it again)."""
    from core.db import db
    from core.util import now_utc
    etag = await store.put(key, data, typ)
    back = await store.read(key)
    if back is None or _sha(back[0]) != _sha(data) or back[1] != typ or back[2] != etag:
        raise RuntimeError(f"R2 copy of {store.name(key)} did not verify")
    await db[PROGRESS].update_one({"id": store.name(key)}, {"$set": {
        "dest": destination(), "sealed": True, "etag": etag, "sha256": _sha(data), "size": len(data),
        "verified_at": now_utc()}}, upsert=True)
    return len(data)


async def _ids(coll: str, last: str, flt: dict) -> list:
    from core.db import db
    return [r["id"] for r in await db[coll].find({**flt, "id": {"$gt": last}}, {"_id": 0, "id": 1})
            .sort("id", 1).limit(BATCH).to_list(BATCH)]


def _hash_of(key: str) -> str:
    return key.rsplit("/", 1)[-1]


async def _already(store: R2Blobs, key: str) -> bool:
    """Recorded as verified here, and the object is still that one (same ETag). One HEAD."""
    mark = (await _marks([store.name(key)])).get(store.name(key))
    return bool(mark) and await store.etag(key) == mark.get("etag")


async def copy_photos(store: R2Blobs) -> dict:
    """Every photo blob in Postgres (photo_blobs) copied to `store` and verified, one at a time. A blob whose bytes
    don't match its own content hash is reported, never copied (nor ever removed from Postgres)."""
    from core.db import db
    from core.storage import PostgresBlobs
    pg, out, last = PostgresBlobs(), {"copied": 0, "already": 0, "bytes": 0, "failed": 0}, ""
    while ids := await _ids(PostgresBlobs.COLL, last, {}):
        for key in ids:
            try:
                if await _already(store, key):
                    out["already"] += 1
                    continue
                got = await pg.get(key)
                if got is None:
                    continue  # swept meanwhile
                if not _sha(got[0]).startswith(_hash_of(key)):
                    raise RuntimeError(f"photo blob {key} doesn't match its own hash in Postgres; left as it is")
                out["bytes"] += await _copy_one(store, key, *got)
                out["copied"] += 1
            except Exception:
                out["failed"] += 1
                logger.exception("R2 copy: photo %s not copied; run the copy again", key)
        last = ids[-1]
    out["in_postgres"] = await db[PostgresBlobs.COLL].count_documents({})
    return out


def pdf_key(sha256: str) -> str:
    return f"pdf/{sha256}"


async def copy_documents(store: R2Blobs) -> dict:
    """Every stored PDF still held inline (stored_documents.stored.pdf_b64) copied to `store` and verified, one row at
    a time. A row whose bytes don't match its own sha256 is reported, never copied."""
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
                if await _already(store, key):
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
    verified here, whose object is unchanged since, is skipped; anything else is copied (again).

    Needs no lock and no drained window: it never changes or deletes anything in Postgres, and it only ever uploads
    bytes it has just checked against their own hash, sealed. So, run alongside the app's writes and sweeps, the worst
    it can leave is an object nothing names (the next sweep deletes it) or a record of an object replaced or deleted
    since; the drop, the only step that removes anything, rejects that by its GET and its HEAD under the lock."""
    from core import storage
    if why := storage.r2_problem():
        raise RuntimeError(f"R2 can't be used: {why}")
    return {"photos": await copy_photos(storage.r2_store("photos")),
            "documents": await copy_documents(storage.documents())}


async def _current(store: R2Blobs, key: str, typ: str, mark: Optional[dict], sha: str) -> bool:
    """Whether R2 holds the very file the copy verified: recorded for this destination, the same object since (ETag),
    it opens under its own name with the field key (sealed), and its bytes hash to the SHA-256 recorded, which starts
    with `sha` (the content hash in its key, or a stored PDF row's whole sha256). One GET, made with no lock held."""
    if not mark or not str(mark.get("sha256") or "").startswith(sha):
        return False
    try:
        got = await store.read(key)
    except Exception as e:  # noqa: BLE001 (left in Postgres, said here; the next run tries it again)
        logger.warning("R2: %s couldn't be read back (%s); its Postgres copy is kept", store.name(key),
                       type(e).__name__)
        return False
    return got is not None and got[2] == mark.get("etag") and _sha(got[0]) == mark["sha256"] and got[1] == typ


async def _unchanged(store: R2Blobs, key: str, mark: dict) -> bool:
    """Still that object (same ETag) now. One HEAD: made under the lock, after the GET checked its bytes."""
    try:
        return await store.etag(key) == mark.get("etag")
    except Exception as e:  # noqa: BLE001 (left in Postgres, said here; the next run tries it again)
        logger.warning("R2: %s couldn't be checked (%s); its Postgres copy is kept", store.name(key), type(e).__name__)
        return False


async def _hold_transfer_locks(pdfs: bool) -> None:
    """Inside a transaction: the photo sweep's lock, then (for stored PDFs) TOTAL_LOCK, the order every trash move,
    restore and sweep takes them (trash.py, photo_store.sweep, stored_documents.sweep_r2), so no cycle."""
    import docstore
    from core import photo_store, stored_documents
    await docstore.lock(photo_store.SWEEP_LOCK)
    if pdfs:
        await docstore.lock(stored_documents.TOTAL_LOCK)


async def drop_postgres_copies() -> dict:
    """The clean-up after the copy (scripts/r2_drop_postgres_copies.py): Postgres's copies of photos and stored PDFs
    removed, so Neon keeps only records. Refuses unless MEDIA_STORE=r2 (no new file lands in Postgres meanwhile).

    In batches of BATCH. For each file, with no lock held, its bytes are read from R2 (`_current`: one GET). Then, in
    one short transaction holding the locks every sweep, write and trash transfer of those files takes (the photo
    sweep's, then TOTAL_LOCK for PDFs), each file that passed is checked to be still that object (one HEAD) and only
    then loses its Postgres copy: a photo_blobs row is deleted, a stored PDF row (still the same row: id, sha256,
    still inline) points at its R2 copy. So the lock is never held over a download, and a run stopped anywhere loses
    nothing (the next run carries on). Anything else is kept and counted in `left`. Stored PDFs in the trash stay
    inline until purged. scripts/r2_back_to_postgres.py undoes it."""
    import docstore
    from core import storage
    from core.db import db
    if storage.MEDIA_STORE != "r2" or storage.r2_problem():
        raise RuntimeError("refused: set MEDIA_STORE=r2 (with the R2 settings) and restart first, so no new file "
                           "lands in Postgres")
    photos, docs, coll = storage.r2_store("photos"), storage.documents(), storage.PostgresBlobs.COLL
    await docstore.prepare(db, [coll, PROGRESS, "stored_documents"])
    out = {"photo_blobs_deleted": 0, "photo_bytes_freed": 0, "pdfs_moved": 0, "pdf_bytes_freed": 0, "left": 0}

    async def passed(store, rows, key_of, typ, sha_of) -> tuple[list, dict]:
        marks = await _marks(store.name(key_of(r)) for r in rows)
        ok = await all_of(_current(store, key_of(r), typ(r), marks.get(store.name(key_of(r))), sha_of(r))
                          for r in rows)
        return [r for r, good in zip(rows, ok) if good], marks

    async def still(store, rows, key_of, marks) -> list:
        same = await all_of(_unchanged(store, key_of(r), marks[store.name(key_of(r))]) for r in rows)
        return [r for r, good in zip(rows, same) if good]

    last = ""
    while ids := await _ids(coll, last, {}):
        last = ids[-1]
        rows = await db[coll].find({"id": {"$in": ids}}, {"_id": 0, "id": 1, "type": 1, "size": 1}).to_list(None)
        good, marks = await passed(photos, rows, lambda r: r["id"], lambda r: r.get("type"), lambda r: _hash_of(r["id"]))
        gone = []
        if good:
            async with docstore.transaction(db):
                await _hold_transfer_locks(pdfs=False)  # no sweep deletes from R2, nor any write lands, meanwhile
                gone = await still(photos, good, lambda r: r["id"], marks)
                if gone:
                    await db[coll].delete_many({"id": {"$in": [r["id"] for r in gone]}})
        out["photo_blobs_deleted"] += len(gone)
        out["photo_bytes_freed"] += sum(int(r.get("size") or 0) for r in gone)
        out["left"] += len(rows) - len(gone)
    last = ""
    while ids := await _ids("stored_documents", last, {"stored.pdf_b64": {"$exists": True}}):
        last = ids[-1]
        rows = await db.stored_documents.find({"id": {"$in": ids}, "stored.pdf_b64": {"$exists": True}},
                                              {"_id": 0, "id": 1, "sha256": 1, "size_bytes": 1}).to_list(None)
        key_of = lambda r: pdf_key(r["sha256"])  # noqa: E731
        good, marks = await passed(docs, rows, key_of, lambda r: "application/pdf", lambda r: r["sha256"])
        moved = []
        if good:
            async with docstore.transaction(db):
                await _hold_transfer_locks(pdfs=True)  # no PDF sweep, store, trash move or restore meanwhile
                for r in await still(docs, good, key_of, marks):
                    if (await db.stored_documents.update_one(
                            {"id": r["id"], "sha256": r["sha256"], "stored.pdf_b64": {"$exists": True}},
                            {"$set": {"stored": {"r2": key_of(r)}}})).modified_count:
                        moved.append(r)
        out["pdfs_moved"] += len(moved)
        out["pdf_bytes_freed"] += sum(int(r.get("size_bytes") or 0) for r in moved)
        out["left"] += len(rows) - len(moved)
    if out["left"]:
        logger.warning("R2 drop: %d files kept in Postgres (not verified in R2 now); run scripts/r2_copy.py, then "
                       "this again", out["left"])
    return out


async def _fetch(store: R2Blobs, key: str, sha: str):
    """(bytes, type) from R2 when the file is there, opens, and its SHA-256 starts with `sha`; otherwise None."""
    try:
        got = await store.get(key)
    except Exception as e:  # noqa: BLE001 (counted as missing and said by the caller; the next run tries it again)
        logger.warning("R2 back: %s couldn't be read (%s)", store.name(key), type(e).__name__)
        return None
    return got if got and _sha(got[0]).startswith(sha) else None


def _inline_ok(stored: dict, sha: str) -> bool:
    try:
        return "pdf_b64" in stored and _sha(base64.b64decode(stored["pdf_b64"], validate=True)) == sha
    except binascii.Error:
        return False


async def back_to_postgres() -> dict:
    """The way back (scripts/r2_back_to_postgres.py): every file anything names, intact in Postgres again, so R2 can
    be switched off with nothing lost. Refuses unless MEDIA_STORE=postgres (new files land in Postgres).

    What is named is what the sweeps keep: every photo blob a live or trashed manifest or a pending upload names
    (photo_store._wanted, the one sweep's own list), and every stored PDF, live or in the trash. Each one's Postgres
    copy is checked (its bytes hash to its key or its row's sha256). One that is missing or doesn't match is read from
    R2 with no lock held (it must open, and hash right), then written under the transfer locks (the photo sweep's,
    then TOTAL_LOCK for PDFs; a trash entry's own row first, as a restore takes it), replacing a damaged copy, and
    read back from Postgres. Fails closed: a file in neither store intact is counted in `missing` (and logged), and
    anything still pointing at R2 or not in Postgres after the run is counted in `unresolved`; the script exits 1
    while either is above 0. The R2 copies stay (MEDIA_STORE=postgres still reads them); the sweep deletes them once
    nothing names them."""
    import docstore
    import governance
    from core import photo_store, storage
    from core.db import db
    if storage.MEDIA_STORE != "postgres" or storage.r2_problem():
        raise RuntimeError("refused: set MEDIA_STORE=postgres (with the R2 settings still set) and restart first, so "
                           "new files land in Postgres")
    photos, docs, pg, trash = storage.r2_store("photos"), storage.documents(), storage.PostgresBlobs(), \
        governance.TRASH_COLLECTION
    await docstore.prepare(db, [pg.COLL, "stored_documents", trash])
    out = {"photos_named": 0, "photos_intact": 0, "photos_copied": 0, "photos_repaired": 0,
           "pdfs_named": 0, "pdfs_intact": 0, "pdfs_copied": 0, "pdfs_repaired": 0, "bytes": 0,
           "missing": 0, "unresolved": 0}

    def lost(what: str, ref: str) -> None:
        out["missing"] += 1
        logger.error("R2 back: %s %s is in neither store intact; not recoverable from storage", what, ref)

    # Photos: every blob named, in batches.
    named = sorted(await photo_store._wanted(trash))
    out["photos_named"] = len(named)
    for i in range(0, len(named), BATCH):
        batch = named[i:i + BATCH]
        have = await pg.get_many(batch)
        bad = [k for k in batch if k not in have or not _sha(have[k][0]).startswith(_hash_of(k))]
        out["photos_intact"] += len(batch) - len(bad)
        got = dict(zip(bad, await all_of(_fetch(photos, k, _hash_of(k)) for k in bad)))  # no lock held
        fix = {k: g for k, g in got.items() if g is not None}
        if fix:
            async with docstore.transaction(db):
                await _hold_transfer_locks(pdfs=False)
                await pg.delete([k for k in fix if k in have])  # a damaged copy is replaced (put keeps an existing one)
                for k, g in fix.items():
                    await pg.put(k, *g)
        back = await pg.get_many(fix)
        for k in bad:
            if k in fix and k in back and _sha(back[k][0]) == _sha(fix[k][0]):
                out["photos_repaired" if k in have else "photos_copied"] += 1
                out["bytes"] += len(fix[k][0])
            else:
                lost("photo", k)

    async def pdf_back(stored: dict, sha: str) -> tuple:
        """(how, new stored or None): 'intact', 'copied' or 'repaired' (with the inline form), or 'missing'."""
        if _inline_ok(stored, sha):
            return "intact", None
        got = await _fetch(docs, stored.get("r2") or pdf_key(sha), sha)  # no lock held
        if got is None or _sha(got[0]) != sha:
            return "missing", None
        return ("repaired" if "pdf_b64" in stored else "copied"), {"pdf_b64": base64.b64encode(got[0]).decode("ascii")}

    def counted(how: str, sha: str, ref: str, written: Optional[dict]) -> None:
        if how == "intact":
            out["pdfs_intact"] += 1
        elif how != "missing" and written is not None and _inline_ok(written, sha):  # read back from Postgres
            out[f"pdfs_{how}"] += 1
            out["bytes"] += len(base64.b64decode(written["pdf_b64"]))
        else:
            lost("stored PDF", ref)

    # Stored PDFs, live: one row at a time (a PDF is up to 10 MB).
    last = ""
    while ids := await _ids("stored_documents", last, {}):
        last = ids[-1]
        for row_id in ids:
            row = await db.stored_documents.find_one({"id": row_id}, {"_id": 0, "sha256": 1, "stored": 1})
            if not row:
                continue  # pruned or trashed meanwhile: the trash pass, or the check at the end, sees it
            out["pdfs_named"] += 1
            how, new = await pdf_back(row.get("stored") or {}, row["sha256"])
            if new is not None:
                async with docstore.transaction(db):
                    await _hold_transfer_locks(pdfs=True)
                    await db.stored_documents.update_one({"id": row_id, "sha256": row["sha256"]},
                                                         {"$set": {"stored": new}})
                now = await db.stored_documents.find_one({"id": row_id}, {"_id": 0, "stored": 1})  # read back
                if now is None:
                    continue  # pruned or trashed meanwhile: the trash pass, or the check at the end, sees it
                new = now.get("stored")
            counted(how, row["sha256"], f"row {row_id}", new)

    async def trash_ids() -> list:
        return [e["id"] for e in await db[trash].find({"collection": "submissions"}, {"_id": 0, "id": 1}).to_list(None)]

    # Stored PDFs in the trash (a car deleted with its PDFs; restored, they must open without R2). One entry at a time.
    for entry_id in await trash_ids():
        entry = await db[trash].find_one({"id": entry_id}, {"_id": 0, "bundle": 1})
        found = [(pi, di, d) for pi, part in enumerate((entry or {}).get("bundle") or [])
                 if part.get("collection") == "stored_documents"
                 for di, d in enumerate(part.get("documents") or []) if d.get("sha256")]
        results = []
        for pi, di, d in found:
            out["pdfs_named"] += 1
            results.append((pi, di, d, *await pdf_back(d.get("stored") or {}, d["sha256"])))
        after = entry
        if any(new is not None for *_, new in results):
            async with docstore.transaction(db):
                locked = await db[trash].find_locked({"id": entry_id})  # its row first, as a restore takes it
                await _hold_transfer_locks(pdfs=True)
                if locked:
                    bundle = locked[0]["bundle"]
                    for pi, di, d, how, new in results:
                        if new is not None and bundle[pi]["documents"][di].get("sha256") == d["sha256"]:
                            bundle[pi]["documents"][di]["stored"] = new
                    await db[trash].update_one({"id": entry_id}, {"$set": {"bundle": bundle}})
            after = await db[trash].find_one({"id": entry_id}, {"_id": 0, "bundle": 1})  # read back from Postgres
        for pi, di, d, how, new in results:
            if new is not None and not after:
                continue  # restored (the check at the end sees it) or purged meanwhile
            now = after["bundle"][pi]["documents"][di].get("stored") if new is not None else None
            counted(how, d["sha256"], f"in trash entry {entry_id}", now)

    # Coverage, at the end: anything named now and not in Postgres, or a PDF still pointing at R2, live or in the
    # trash (moved or restored while this ran), is unresolved: run this again.
    out["unresolved"] = len(await photo_store._wanted(trash) - await pg.keys())
    out["unresolved"] += await db.stored_documents.count_documents({"stored.r2": {"$exists": True}})
    for entry_id in await trash_ids():
        entry = await db[trash].find_one({"id": entry_id}, {"_id": 0, "bundle": 1}) or {}
        out["unresolved"] += sum(1 for part in entry.get("bundle") or [] if part.get("collection") == "stored_documents"
                                 for d in part.get("documents") or [] if "r2" in (d.get("stored") or {}))
    if out["missing"] or out["unresolved"]:
        logger.error("R2 back: %d files missing from both stores, %d not in Postgres yet: keep R2 switched on and "
                     "its settings set; run this again", out["missing"], out["unresolved"])
    return out
