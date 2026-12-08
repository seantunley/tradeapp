"""The supplier's ownership report PDF and its certificate, on a car (#588) or a standalone VIN order (#589), kept
beside the record, not in it.

They used to live on the record itself, sealed in place (`pdf_b64` / `certificate_b64` = "fe1:…", services/
cartrust_store), so every full read of a car moved up to two 13 MB values. Now, once the cutover is recorded (below):

* the bytes are a file in the photo store (core.storage.BLOBS: Postgres's `photo_blobs`, or private R2 with
  MEDIA_STORE=r2), sealed first with the field encryption key under their own kind (CARTRUST_PDF / CARTRUST_CERT, so
  a certificate never opens as a report), and in R2 sealed again under the object's name like every file there;
* the key is `cartrust/pdf/<hash>` or `cartrust/certificate/<hash>`, the hash of the sealed file (as every key in that
  store is the hash of what it holds, which the R2 copy, drop and way back check). Sealing is randomised, so the same
  PDF written twice is two files; the one no record names any more goes with the next sweep;
* the record keeps only the key (`pdf_key` / `certificate_key`) beside its other report fields.

Files are read only through the existing permission-checked routes (routes/cartrust_reports), never a link. A value
on the record itself wins over a key: a record not moved yet, or one an older server wrote (#552's rule).

The cutover (#552's pattern, safe for older servers): an older server's sweep doesn't know these keys and would delete
their files, and it reads only the record's own value. So new PDFs go off the record only once the photo cutover is in
force for this process (photo_store.off_record: PHOTOS_OFF_RECORD=1 and recorded) and the cutover was also recorded
by a build whose sweep knows the holder (HOLDERS, recorded with it by scripts/photos_cutover.py, which states every
older server is drained). Until then they are written exactly as before, sealed in place. The start-up move (with the
photos') takes existing ones off the records; the way back (scripts/photos_back_on_records.py) puts them back.
Trash entries keep the values they were deleted with: inline from before the cutover, a key after (the sweep keeps
what a trash entry names).
"""
from __future__ import annotations

import base64
import binascii
import hashlib
import logging
from typing import Optional

import docstore
from core import field_crypto, photo_store
from core.db import db
from services.cartrust_store import MAX_PDF_BYTES

logger = logging.getLogger(__name__)

# The records that hold a CarTrust report, and where in them. A holder is added here, in the build whose sweep knows it.
HOLDERS = {"submissions": "reports.kredo_cartrust",
           "vin_report_orders": "result_data"}  # a standalone VIN order's ownership report (#589)
# Each supplier document: the record's inline field -> (its key field, its field-encryption kind, its folder).
FILES = {"pdf_b64": ("pdf_key", field_crypto.CARTRUST_PDF, "cartrust/pdf"),
         "certificate_b64": ("certificate_key", field_crypto.CARTRUST_CERT, "cartrust/certificate")}
TYPE = "application/pdf"
TABLES = ("photo_blobs",)  # core.storage.PostgresBlobs.COLL: a write's transaction stores there; made before it
MAX_SEALED = MAX_PDF_BYTES + 64   # a sealed file: the PDF plus "fe1:<key id>:", the nonce and the tag
MOVE_BATCH = 20


class Unavailable(RuntimeError):
    """The store couldn't be read just now (not a missing or damaged file): try again later."""


# ----------------------------------------------------------------------------- the cutover

CUTOVER = "cartrust-files-cutover"  # db.migrations: {"confirmed", "holders": [...]}, recorded with the photo cutover
_RECORDED: list = [None]  # the holders recorded, as this process read them at start-up (None: not read: none)


async def recorded() -> set:
    """The holders the cutover was recorded for, read now (the destructive steps read it every time)."""
    doc = await db.migrations.find_one({"id": CUTOVER, "confirmed": True}, {"_id": 0, "holders": 1})
    return set((doc or {}).get("holders") or ()) & set(HOLDERS)


async def load_cutover() -> set:
    """Start-up: read the recorded holders into this process."""
    _RECORDED[0] = await recorded()
    return _RECORDED[0]


async def confirm_cutover(by: str) -> None:
    """Recorded by scripts/photos_cutover.py with this build's holders: every running server knows them."""
    from core.util import now_utc
    await db.migrations.update_one({"id": CUTOVER}, {"$set": {"confirmed": True, "holders": sorted(HOLDERS), "by": by,
                                                              "confirmed_at": now_utc()}}, upsert=True)
    _RECORDED[0] = set(HOLDERS)


async def withdraw_cutover() -> None:
    await db.migrations.update_one({"id": CUTOVER}, {"$set": {"confirmed": False}}, upsert=True)
    _RECORDED[0] = set()


def off_record(coll: str) -> bool:
    """New supplier PDFs for `coll` go to the store, not the record."""
    return photo_store.off_record() and coll in (_RECORDED[0] or ())


# ----------------------------------------------------------------------------- writes

def _sealed_file(pdf: bytes, name: str) -> tuple[str, bytes]:
    _key_field, kind, folder = FILES[name]
    blob = field_crypto.seal_bytes(pdf, kind)
    return photo_store._key(folder, blob), blob


def fields(coll: str, name: str, b64: Optional[str], blobs: dict) -> dict:
    """A newly downloaded supplier document (`name`: "pdf_b64" or "certificate_b64"; `b64`: its plain base64) as the
    record stores it: {inline field: value, key field: value}. Off the record (off_record): {name: None, key field:
    key}, its sealed file added to `blobs` for `store`. Otherwise sealed in place, as before the cutover."""
    key_field, kind, _folder = FILES[name]
    if not b64:
        return {name: b64, key_field: None}
    if off_record(coll):
        key, blob = _sealed_file(base64.b64decode(b64), name)
        blobs[key] = blob
        return {name: None, key_field: key}
    return {name: field_crypto.seal(b64, kind), key_field: None}


async def store(blobs: dict) -> None:
    """Store sealed files, inside the caller's transaction and after its row writes (rows first, then the sweep lock,
    as photo_store.put takes them): the sweep never sees a file without the record naming it."""
    if not blobs:
        return
    await docstore.lock(photo_store.SWEEP_LOCK)
    for key, blob in blobs.items():
        await photo_store.BLOBS.put(key, blob, TYPE)


# ----------------------------------------------------------------------------- reads

async def _file(key: str) -> bytes:
    """The sealed file `key` names, checked against its hash; b"" when it is missing or damaged (logged)."""
    try:
        got = await photo_store.BLOBS.get(key)
    except ValueError:  # R2: the object won't open under its name (changed, or not sealed)
        got = None
    except Exception as e:
        raise Unavailable(type(e).__name__) from None
    if not got or hashlib.sha256(got[0]).hexdigest()[:40] != key.rsplit("/", 1)[-1]:
        logger.error("cartrust files: %s is missing from the store or damaged", key)
        return b""
    return got[0]


async def value(report: dict, name: str):
    """A stored supplier document for its reader (routes/cartrust_reports._decode): the record's own value when it has
    one (sealed in place, or plain base64 from before #472), else the sealed file its key names, as bytes (b"" when
    the store hasn't got it intact); None when neither is stored. Raises Unavailable when the store can't be read
    just now."""
    inline = (report or {}).get(name)
    if inline:
        return inline
    key = (report or {}).get(FILES[name][0])
    return await _file(key) if isinstance(key, str) and key else None


def stored(report: dict, name: str) -> bool:
    """Whether the report holds this document, on the record or in the store."""
    return bool((report or {}).get(name) or (report or {}).get(FILES[name][0]))


def open_file(sealed: bytes, kind: str) -> bytes:
    """The PDF in a sealed file, opened under its field-encryption kind (b"" when it is empty, too long or won't open
    under that kind: logged)."""
    if not sealed or len(sealed) > MAX_SEALED:
        return b""
    try:
        return field_crypto.open_bytes(bytes(sealed), kind)
    except ValueError:
        logger.error("cartrust files: a stored %s file can't be opened (was FIELD_ENCRYPTION_KEY changed?)", kind)
        return b""


def _inline_pdf(v, kind: str) -> Optional[bytes]:
    """The PDF in a record's own value (sealed in place, or plain), or None when it can't be opened."""
    text = field_crypto.open_text(v, kind) if isinstance(v, str) else None
    try:
        pdf = base64.b64decode(text, validate=True) if text else None
    except (binascii.Error, ValueError):
        pdf = None
    return pdf if pdf and len(pdf) <= MAX_PDF_BYTES else None


# ----------------------------------------------------------------------------- the sweep

def _keys(report) -> set:
    return {report[k] for k, _kind, _f in FILES.values()
            if isinstance(report, dict) and isinstance(report.get(k), str) and report[k]}


def _at(doc, path: str):
    for part in path.split("."):
        doc = doc.get(part) if isinstance(doc, dict) else None
    return doc


async def live_keys() -> set:
    """The files live records name (photo_store's sweep and R2's references(), under the sweep lock). Reads only the
    key fields."""
    out = set()
    for coll, prefix in HOLDERS.items():
        paths = [f"{prefix}.{k}" for k, _kind, _f in FILES.values()]
        rows = await db[coll].find({"$or": [{p: {"$nin": [None, ""]}} for p in paths]},
                                   {"_id": 0, **{p: 1 for p in paths}}).to_list(None)
        for r in rows:
            out |= _keys(_at(r, prefix))
    return out


def bundle_keys(entry: dict) -> set:
    """The files one trash entry names (its records as they were deleted)."""
    out = set()
    for part in entry.get("bundle") or []:
        prefix = HOLDERS.get(part.get("collection"))
        for doc in (part.get("documents") or []) if prefix else []:
            out |= _keys(_at(doc, prefix))
    return out


# ----------------------------------------------------------------------------- the cutover move and the way back

async def _restamped(before: dict, after: dict) -> dict:
    """AI results whose input fingerprint is `before`'s, re-stamped with `after`'s: the same car, its supplier PDFs
    moved off its record or put back (the report is an AI input; what it holds hasn't changed)."""
    from routes import submission_ai as ai
    keys = [k for k in ai.AI_RESULTS if isinstance(before.get(k), dict) and before[k].get("input_fp")]
    if not keys:
        return {}
    try:
        reports = await ai._reports(before)
    except Exception as e:  # noqa: BLE001  (unreadable reports: results stay as they are; making them again fixes it)
        logger.warning("cartrust files: the reports of %s couldn't be read (%s); its AI results keep their stamps",
                       before.get("id"), type(e).__name__)
        return {}
    old, new = ai._input_fp(before, reports), ai._input_fp(after, reports)
    return {f"{k}.input_fp": new for k in keys if before[k]["input_fp"] == old}


def _changed(doc: dict, prefix: str, report: dict) -> dict:
    """`doc` with its report at `prefix` replaced by `report`."""
    out = dict(doc)
    node, parts = out, prefix.split(".")
    for p in parts[:-1]:
        node[p] = dict(node.get(p) or {})
        node = node[p]
    node[parts[-1]] = report
    return out


async def _move_one(coll: str, doc_id: str) -> bool:
    """One record's supplier PDFs into the store: sealed, stored and read back, then the record's own values replaced
    by keys, in one transaction on the locked row, only while it still holds the very values read (a callback landing
    meanwhile wins; the next run moves what is there then). A value that can't be opened stays (logged)."""
    prefix = HOLDERS[coll]
    rec = await db[coll].find_one({"id": doc_id}, {"_id": 0, "id": 1, **{f"{prefix}.{n}": 1 for n in FILES}})
    report = _at(rec, prefix) or {}
    files, blobs = {}, {}
    for name, (_k, kind, _f) in FILES.items():
        if not report.get(name):
            continue
        pdf = _inline_pdf(report[name], kind)
        if pdf is None:
            logger.warning("cartrust files: the %s of %s %s can't be opened; left on its record", name, coll, doc_id)
            continue
        files[name], sealed = _sealed_file(pdf, name)
        blobs[files[name]] = sealed
    if not files:
        return False
    await photo_store.tables()
    await docstore.prepare(db, [coll, "report_orders", "vin_report_orders"])
    async with docstore.transaction(db):
        locked = (await db[coll].find_locked({"id": doc_id}) or [None])[0]
        now = _at(locked, prefix)
        if not isinstance(now, dict) or any(now.get(n) != report[n] for n in files):
            return False
        await store(blobs)
        for key, blob in blobs.items():  # read back before the record lets go of its own copy
            if await _file(key) != blob:
                raise RuntimeError(f"cartrust files: the copy of {coll} {doc_id} did not verify")  # rolled back
        after = {**{k: v for k, v in now.items() if k not in files}, **{FILES[n][0]: key for n, key in files.items()}}
        sets = {f"{prefix}.{FILES[n][0]}": key for n, key in files.items()}
        if coll == "submissions":
            sets |= await _restamped(locked, _changed(locked, prefix, after))
        await db[coll].update_one({"id": doc_id}, {"$set": sets, "$unset": {f"{prefix}.{n}": "" for n in files}})
    return True


def _holding(prefix: str, inline: bool) -> dict:
    """Records whose report holds a supplier document on the record (`inline`) or by key."""
    return {"$or": [{f"{prefix}.{n if inline else k}": {"$nin": [None, ""]}} for n, (k, _kind, _f) in FILES.items()]}


async def _ids(coll: str, flt: dict, last: str, batch: int) -> list:
    return [r["id"] for r in await db[coll].find({**flt, "id": {"$gt": last}}, {"_id": 0, "id": 1})
            .sort("id", 1).limit(batch).to_list(batch)]


async def move_existing(batch: int = MOVE_BATCH) -> int:
    """The cutover move (run with the photos', photo_store.move_existing): every record of a recorded holder that
    still holds its supplier PDFs, in id order, one at a time. Idempotent; safe on two servers at once."""
    moved = 0
    for coll in sorted(await recorded()):
        last = ""
        while ids := await _ids(coll, _holding(HOLDERS[coll], True), last, batch):
            for doc_id in ids:
                try:
                    moved += await _move_one(coll, doc_id)
                except Exception:
                    logger.exception("cartrust files: %s %s left on its record; the next start tries again", coll, doc_id)
            last = ids[-1]
    if moved:
        logger.info("cartrust files: supplier PDFs moved off %d records (#588)", moved)
    return moved


async def _back(report: dict) -> dict:
    """{inline field: value sealed in place} for each document `report` names only by key, from the store; raises if
    any is missing or damaged (the way back never leaves part of a report behind)."""
    out = {}
    for name, (key_field, kind, _f) in FILES.items():
        if report.get(name) or not report.get(key_field):
            continue
        pdf = open_file(await _file(report[key_field]), kind)
        if not pdf:
            raise RuntimeError(f"cartrust files: {report[key_field]} is not intact in the store")
        out[name] = field_crypto.seal(base64.b64encode(pdf).decode("ascii"), kind)
    return out


def _refs(report) -> dict:
    """What a report holds of its supplier documents: {inline field: (its value, its key)}."""
    r = report if isinstance(report, dict) else {}
    return {n: (r.get(n), r.get(k)) for n, (k, _kind, _f) in FILES.items()}


async def _restore_one(coll: str, doc_id: str) -> bool:
    """One record's supplier PDFs back on it, sealed in place as before the cutover: read from the store with no lock
    held, then written in one transaction on the locked row while its report still names the same files, and read
    back before it commits. The key stays (the record's own value wins; the store keeps the file)."""
    prefix = HOLDERS[coll]
    paths = [f"{prefix}.{x}" for n, (k, _kind, _f) in FILES.items() for x in (n, k)]
    report = _at(await db[coll].find_one({"id": doc_id}, {"_id": 0, **{p: 1 for p in paths}}), prefix)
    back = await _back(report) if isinstance(report, dict) else {}
    if not back:
        return False
    await docstore.prepare(db, [coll, "report_orders", "vin_report_orders"])
    async with docstore.transaction(db):
        locked = (await db[coll].find_locked({"id": doc_id}) or [None])[0]
        now = _at(locked, prefix)
        if _refs(now) != _refs(report):
            return False  # changed meanwhile: the next run puts back what it names then
        sets = {f"{prefix}.{n}": v for n, v in back.items()}
        if coll == "submissions":
            sets |= await _restamped(locked, _changed(locked, prefix, {**now, **back}))
        await db[coll].update_one({"id": doc_id}, {"$set": sets})
        after = _at(await db[coll].find_one({"id": doc_id}, {"_id": 0, **{p: 1 for p in sets}}), prefix) or {}
        if any(after.get(n) != v for n, v in back.items()):
            raise RuntimeError(f"cartrust files: {coll} {doc_id} did not verify")  # rolled back
    return True


async def _restore_trashed() -> tuple[int, list]:
    """Records in the trash: their supplier PDFs back on them inside the entry, so an older server restoring one gets
    them. Read from the store with no lock held; written on the entry's locked row while it is unchanged. (entries
    fixed, failed ids)."""
    import governance
    trash = governance.TRASH_COLLECTION
    fixed, failed = 0, []
    for entry in await db[trash].find({"collection": {"$in": sorted(HOLDERS)}}, {"_id": 0, "id": 1}).to_list(None):
        try:
            seen = await db[trash].find_one({"id": entry["id"]}, {"_id": 0, "bundle": 1}) or {}
            backs = {}
            for pi, part in enumerate(seen.get("bundle") or []):
                prefix = HOLDERS.get(part.get("collection"))
                for di, doc in enumerate(part.get("documents") or []) if prefix else []:
                    if back := await _back(_at(doc, prefix) or {}):
                        backs[(pi, di)] = back
            if not backs:
                continue
            async with docstore.transaction(db):
                locked = (await db[trash].find_locked({"id": entry["id"]}) or [None])[0]
                if not locked or locked.get("bundle") != seen.get("bundle"):
                    raise RuntimeError("restored, purged or changed meanwhile")  # counted; the next run looks again
                bundle = locked["bundle"]
                for (pi, di), back in backs.items():
                    _at(bundle[pi]["documents"][di], HOLDERS[bundle[pi]["collection"]]).update(back)
                await db[trash].update_one({"id": entry["id"]}, {"$set": {"bundle": bundle}})
            fixed += 1
        except Exception:
            logger.exception("cartrust files: trash entry %s not restored", entry["id"])
            failed.append(f"trash:{entry['id']}")
    return fixed, failed


def _uncovered(report) -> bool:
    return isinstance(report, dict) and any(report.get(k) and not report.get(n) for n, (k, _kind, _f) in FILES.items())


async def uncovered() -> list:
    """Every record, live or in the trash, naming a supplier PDF only by key: what a server from before #588 would
    show without it. Empty: safe to deploy an older server."""
    import governance
    out = []
    for coll, prefix in HOLDERS.items():
        last = ""
        while ids := await _ids(coll, _holding(prefix, False), last, 500):
            rows = await db[coll].find({"id": {"$in": ids}}, {"_id": 0, "id": 1, **{
                f"{prefix}.{x}": 1 for n, (k, _kind, _f) in FILES.items() for x in (n, k)}}).to_list(None)
            out += [r["id"] for r in rows if _uncovered(_at(r, prefix))]
            last = ids[-1]
    for entry in await db[governance.TRASH_COLLECTION].find({"collection": {"$in": sorted(HOLDERS)}},
                                                            {"_id": 0, "id": 1, "bundle": 1}).to_list(None):
        if any(_uncovered(_at(d, HOLDERS[p.get("collection")])) for p in entry.get("bundle") or []
               if p.get("collection") in HOLDERS for d in p.get("documents") or []):
            out.append(f"trash:{entry['id']}")
    return out


async def restore_inline(batch: int = MOVE_BATCH) -> dict:
    """The way back (with the photos', photo_store.restore_inline): every supplier PDF back on its record, live and
    in the trash, then checked (`uncovered`). Never changes the store. {"restored", "trash", "failed", "uncovered"}."""
    restored, failed = 0, []
    for coll, prefix in HOLDERS.items():
        last = ""
        while ids := await _ids(coll, _holding(prefix, False), last, batch):
            for doc_id in ids:
                try:
                    restored += await _restore_one(coll, doc_id)
                except Exception:
                    logger.exception("cartrust files: %s %s not restored", coll, doc_id)
                    failed.append(doc_id)
            last = ids[-1]
    trash, trash_failed = await _restore_trashed()
    return {"restored": restored, "trash": trash, "failed": failed + trash_failed, "uncovered": await uncovered()}
