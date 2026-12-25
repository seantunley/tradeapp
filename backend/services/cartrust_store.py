"""How an ownership (CarTrust) report is stored (#466, #470, #471; owner, 7 December 2026).

What a dealer may see is decided elsewhere, by the allowlisted dealer views (core/cover_view: owners' names, initials,
dates and status; never ID or passport numbers, contact details, addresses or report links). This module decides what
is kept at all, and how.

- **The callback**: only SAFE_META fields, each of a strict shape (_SAFE: an identifier, a known status, a date, a
  type), stay in plain text. Everything else (the report JSON, names, file names, nested objects, any extra field, a
  SAFE_META field of the wrong shape) is sealed as one value. Top-level links and person ID fields are dropped.
- **Links**: removed recursively before sealing, from every object and from the report JSON's text (a field whose name
  ends in "url" is dropped; a link inside text becomes LINK_REMOVED). The supplier's PDF and certificate are binary
  originals and are kept whole, so any link printed inside them stays there, sealed: they are opened only for an admin
  (Kredo's original, the certificate) or to build TradeAPP's own report, whose cleaner removes links.
- **Sealed at rest** (SEC-03 field encryption, AES-256-GCM, each value bound to its kind): the callback content, the
  supplier's PDF and certificate, and the owner history derived from them (ownership_summary). The sealed originals
  still hold what the supplier sent, ID numbers included: they are the record of what was bought.
- **Retention** (#358, still open): sealed copies are kept as long as the report. Deleting a car moves it to the trash
  (sealed as it was; the migration below seals trash entries too) until purged. Database backups taken before this
  change hold plain copies until they age out; this code can't change them, and nothing here claims they are sealed.
- **A new encryption key**: `core/key_rotation.py` moves records and report files to it (#1499). The earlier keys stay needed
  for backups made with them, so keep them in escrow: docs/architecture/deployment-and-release.md, Protected data.
- **Certificate links** expire after an hour. A certificate not fetched in time can only come back if Kredo offers a
  way to issue a new link (an open question to Kredo); no link is ever stored to try later.

Formats. `callback_payload` = {SAFE_META…, "sealed": "fe1:…"} (a payload stored before this has no "sealed" and is read
as it is until the migration seals it). `pdf_b64` / `certificate_b64` = "fe1:…" in place (base64 never holds ":", so
only this code writes that prefix). `ownership_summary` = "fe1:…" (a dict stored before reads as it is).
"""
from __future__ import annotations

import asyncio
import json
import re
import uuid
from datetime import datetime, timedelta, timezone
from typing import Any, Optional

from core import field_crypto
from core.config import logger

_GUID = re.compile(r"[A-Za-z0-9][A-Za-z0-9_-]{0,63}")
_SAFE = {
    "client_guid": _GUID, "clientGuid": _GUID, "request_id": _GUID, "transaction_id": _GUID,
    "status": re.compile(r"(?i)completed|failed|error|rejected|pending|processing"),
    "created_at": re.compile(r"\d{4}-\d{2}-\d{2}([T ][0-9:.]{2,15}(Z|[+-]\d{2}:?\d{2})?)?"),
    "document_type": re.compile(r"[a-z][a-z_]{0,31}"),
    "file_type": re.compile(r"[a-z0-9]{1,10}"),
    "content_type": re.compile(r"[a-z]{1,20}/[a-z0-9.+-]{1,60}"),
}
SAFE_META = frozenset(_SAFE)
# Never kept, even sealed: a person's ID or passport number as a top-level field (compared without "_" or case).
_PERSON_ID_FIELDS = frozenset({"idnumber", "idno", "said", "saidnumber", "identitynumber", "passport",
                               "passportnumber", "ownerid", "previousownerid"})
_LINK = re.compile(r"(?i)\b(?:https?|s3|ftp)://[^\s\"'<>]+")
LINK_REMOVED = "[link removed]"
SUMMARY = "cartrust.ownership_summary"
CONTENT = "cartrust.callback_content"
MAX_SEALED = 2 * 1024 * 1024  # a sealed callback content at the callback's own cap (1 MB), with room: not opened if longer
# A supplier PDF (the report or the certificate): the one size source for the download (routes/cartrust), the reader
# (services/cartrust_ownership), the route (routes/cartrust_reports._decode) and the migration below.
# The records that hold a report, and where in them, whose supplier PDFs may live in the photo store by key
# (services/cartrust_files, #588). Here, not there, so core.photo_store (the sweep, the trash entries it reads) and
# trash.py (the transfers it locks) know every holder without an import cycle. A holder is added in the build whose
# sweep knows it.
HOLDERS = {"submissions": "reports.kredo_cartrust",
           "vin_report_orders": "result_data"}  # a standalone VIN order's ownership report (#589)
MAX_PDF_BYTES = 10 * 1024 * 1024                                  # downloaded, stored and read back at most
MAX_PDF_B64 = 4 * ((MAX_PDF_BYTES + 2) // 3)                      # its base64, as stored
# Sealed by field_crypto: "fe1:" + 8-character key id + ":" + base64 of (12-byte nonce + text + 16-byte tag).
MAX_SEALED_PDF = len(field_crypto.PREFIX) + 1 + 8 + 1 + 4 * ((MAX_PDF_B64 + 28 + 2) // 3)


def _safe(key: Any, value: Any) -> bool:
    rule = _SAFE.get(key)
    return rule is not None and isinstance(value, str) and len(value) <= 64 and rule.fullmatch(value) is not None


def _dropped(key: Any) -> bool:
    name = str(key).lower()
    return name.endswith("url") or name.replace("_", "") in _PERSON_ID_FIELDS


def without_links(value: Any) -> Any:
    """`value` with every link removed: fields named "…url" dropped, links inside text replaced, JSON text (the report
    JSON) cleaned inside and kept as text. Never raises; anything too deep to walk is cleaned as plain text."""
    try:
        return _strip(value)
    except RecursionError:
        return _LINK.sub(LINK_REMOVED, json.dumps(value, ensure_ascii=False, default=str))


def _strip(value: Any) -> Any:
    if isinstance(value, dict):
        return {k: _strip(v) for k, v in value.items() if not str(k).lower().endswith("url")}
    if isinstance(value, list):
        return [_strip(v) for v in value]
    if isinstance(value, str):
        if value[:1] in "{[":
            try:
                inner = json.loads(value)
            except (ValueError, RecursionError):
                inner = None
            if isinstance(inner, (dict, list)):
                return json.dumps(_strip(inner), ensure_ascii=False)
        return _LINK.sub(LINK_REMOVED, value)
    return value


def seal_payload(payload: dict) -> dict:
    """A callback as it is kept: the SAFE_META fields of the right shape in plain text; everything else, links removed,
    sealed as one value; top-level links and ID numbers dropped. Always seals what arrives: nothing the supplier sends
    is taken as already sealed."""
    plain, rest = {}, {}
    for k, v in payload.items():
        if _dropped(k):
            continue
        (plain if _safe(k, v) else rest)[k] = v
    if rest:
        plain["sealed"] = field_crypto.seal(json.dumps(without_links(rest), ensure_ascii=False, allow_nan=False), CONTENT)
    return plain


def envelope_ok(cb: Any) -> bool:
    """A stored callback in the sealed shape: SAFE_META fields of the right shape and one sealed value, nothing else."""
    return (isinstance(cb, dict) and isinstance(cb.get("sealed"), str)
            and cb["sealed"].startswith(field_crypto.PREFIX + ":")
            and all(_safe(k, v) for k, v in cb.items() if k != "sealed"))


def payload_content(cb: Any) -> dict:
    """A stored callback as its readers need it: the plain metadata with the sealed content opened. A payload stored
    before sealing (no "sealed") as it is. {} for anything else, or when the sealed part is malformed, too long or can't
    be opened (logged): never a half-trusted mix."""
    if not isinstance(cb, dict):
        return {}
    if "sealed" not in cb:
        return cb  # stored before sealing (the migration seals it)
    if not envelope_ok(cb) or len(cb["sealed"]) > MAX_SEALED:
        logger.error("cartrust: a stored callback isn't in the sealed shape; not opened")
        return {}
    text = field_crypto.reveal(cb["sealed"], CONTENT)
    try:
        rest = json.loads(text) if text else None
    except (ValueError, RecursionError):
        rest = None
    if not isinstance(rest, dict):
        logger.error("cartrust: a stored callback's sealed content can't be opened")
        return {}
    return {**rest, **{k: v for k, v in cb.items() if k != "sealed"}}


def seal_summary(summary: Any):
    """The owner history derived from a report (names, dates), sealed at rest. None stays None."""
    if summary is None or isinstance(summary, str):
        return summary
    return field_crypto.seal(json.dumps(summary, ensure_ascii=False, allow_nan=False), SUMMARY)


def open_summary(stored: Any) -> Optional[dict]:
    """A stored owner history: opened when sealed; a dict stored before sealing as it is; None otherwise."""
    if isinstance(stored, dict):
        return stored
    if not isinstance(stored, str) or len(stored) > MAX_SEALED or not stored.startswith(field_crypto.PREFIX + ":"):
        return None
    text = field_crypto.reveal(stored, SUMMARY)
    try:
        value = json.loads(text) if text else None
    except ValueError:
        value = None
    return value if isinstance(value, dict) else None


def seal_pdf(b64: Optional[str], kind: str) -> Optional[str]:
    """A supplier PDF (base64 we made from the bytes) sealed in place."""
    return field_crypto.seal(b64, kind) if isinstance(b64, str) and b64 else b64


def trimmed_ack(ack: Any) -> Optional[dict]:
    """Kredo's order acknowledgement as kept: only the client_guid that matches the callback to its order."""
    guid = ack.get("client_guid") if isinstance(ack, dict) else None
    return {"client_guid": guid} if isinstance(guid, str) and guid else None


# ---- Migration of reports stored before #466 (reviews of #472) ----
#
# Records are read with a narrow projection (no photos) to decide whether they need anything; after the first pass
# almost none do. One that does is changed in a transaction that first renews the migration's lease (a fenced update,
# which also locks the lease row, so a replica taking over waits) and then locks the record itself (find_locked) and
# works out its change again from the locked, current value: a callback, a re-derive or a restore landing meanwhile is
# never overwritten, without comparing large values. One record in memory at a time, its crypto in a worker thread.
#
# A step looks at no more than STEP_RECORDS records and returns; the background runner steps until done. Progress,
# counts and problems persist in db.migrations. "Done" means a full pass that changed nothing, lost nothing to a
# takeover and found nothing it couldn't verify, begun CLEAN_PASS_AFTER_S after the first (old processes from a deploy
# have stopped). A value that can't be verified (it doesn't open under any listed key, isn't in the sealed shape, or
# is too large) blocks "done": it is listed with its record and logged with what to do (restore the key that sealed it,
# or re-order the report, or delete the record), and the migration keeps checking it on every pass.

MIGRATION_ID = "cartrust-seal-466"
LEASE_S = 120
CLEAN_PASS_AFTER_S = 600
ID_PAGE = 100
STEP_RECORDS = 200  # records looked at per step, at most
RENEW_EVERY = 20    # records between lease renewals while only reading
PASS_PAUSE_S = 5.0  # between the background runner's steps
MAX_INVALID_LISTED = 200
REMEDY = ("restore the FIELD_ENCRYPTION_KEY that sealed it (listed keys open old values), or order the report again, "
          "or delete the record; then the next pass verifies it")
_SEALED_FIELDS = (("pdf_b64", field_crypto.CARTRUST_PDF), ("certificate_b64", field_crypto.CARTRUST_CERT))


def _opens_as_pdf_b64(sealed: str, kind: str) -> bool:
    if len(sealed) > MAX_SEALED_PDF:
        return False
    text = field_crypto.reveal(sealed, kind)
    if not text:
        return False
    try:
        import base64
        return base64.b64decode(text, validate=True)[:4] == b"%PDF"
    except ValueError:
        return False


def _opens_as_content(sealed: Any) -> bool:
    if not isinstance(sealed, str) or len(sealed) > MAX_SEALED:
        return False
    text = field_crypto.reveal(sealed, CONTENT)
    try:
        return isinstance(json.loads(text), dict) if text else False
    except (ValueError, RecursionError):
        return False


def report_changes(report: dict) -> tuple[dict, list, int]:
    """For one stored report: ($set, $unset, invalid). Each field is sealed once; every sealed value is verified (it
    opens, parses to the right shape, within its size). A value that can't be verified is counted invalid and left as
    it is, never re-sealed or dropped."""
    sets, unsets, invalid = {}, [], 0
    cb = report.get("callback_payload")
    if cb is not None and not isinstance(cb, dict):
        invalid += 1  # a payload that isn't an object at all
    elif isinstance(cb, dict) and "sealed" not in cb:
        sealed_cb = seal_payload(cb)
        if sealed_cb != cb:  # metadata only (or empty) is already as it should be: nothing to do, every pass
            sets["callback_payload"] = sealed_cb
    elif isinstance(cb, dict) and not envelope_ok(cb):
        # A sealed value beside unexpected plain fields: opened and sealed again properly, if it opens.
        if _opens_as_content(cb.get("sealed")):
            inner = json.loads(field_crypto.reveal(cb["sealed"], CONTENT))
            sets["callback_payload"] = seal_payload({**inner, **{k: v for k, v in cb.items() if k != "sealed"}})
        else:
            invalid += 1
    elif isinstance(cb, dict) and not _opens_as_content(cb["sealed"]):
        invalid += 1
    for field, kind in _SEALED_FIELDS:
        value = report.get(field)
        if value is None or value == "":
            continue
        if not isinstance(value, str):
            invalid += 1
        elif not value.startswith(field_crypto.PREFIX + ":"):
            sets[field] = field_crypto.seal(value, kind)
        elif not _opens_as_pdf_b64(value, kind):
            invalid += 1
    summary = report.get("ownership_summary")
    if isinstance(summary, dict):
        sets["ownership_summary"] = seal_summary(summary)
    elif summary is not None and open_summary(summary) is None:
        invalid += 1
    ack = report.get("ack")
    if isinstance(ack, dict) and ack != trimmed_ack(ack):
        sets["ack"] = trimmed_ack(ack)
    elif ack is not None and not isinstance(ack, dict):
        invalid += 1
    for field in ("pdf_url", "certificate_filename"):  # links and raw supplier file names are not kept
        if field in report:
            unsets.append(field)
    return sets, unsets, invalid


def _report_of(coll: str, doc: dict) -> tuple[Optional[dict], str]:
    if coll == "submissions":
        return ((doc.get("reports") or {}).get("kredo_cartrust")), "reports.kredo_cartrust."
    return doc.get("result_data"), "result_data."


def _doc_changes(coll: Optional[str], doc: dict) -> tuple[dict, int]:
    """A document's update ({path: value or _UNSET}) and its invalid count."""
    if coll == "cartrust_unmatched_callbacks":
        cb = doc.get("payload")
        if cb is None:
            return {}, 0
        if not isinstance(cb, dict):
            return {}, 1
        if "sealed" not in cb:
            sealed_cb = seal_payload(cb)
            return ({"payload": sealed_cb} if sealed_cb != cb else {}), 0  # metadata only: as it should be
        if envelope_ok(cb) and _opens_as_content(cb["sealed"]):
            return {}, 0
        if _opens_as_content(cb.get("sealed")):  # sealed, beside extra plain fields: sealed again properly
            inner = json.loads(field_crypto.reveal(cb["sealed"], CONTENT))
            return {"payload": seal_payload({**inner, **{k: v for k, v in cb.items() if k != "sealed"}})}, 0
        return {}, 1
    if coll not in ("submissions", "vin_report_orders"):
        return {}, 0
    report, prefix = _report_of(coll, doc)
    if report is None:
        return {}, 0
    if not isinstance(report, dict):
        return {}, 1
    sets, unsets, invalid = report_changes(report)
    out = {f"{prefix}{k}": v for k, v in sets.items()}
    out.update({f"{prefix}{k}": _UNSET for k in unsets})
    return out, invalid


_UNSET = object()
_TARGETS = (  # collection, which documents, the narrow projection read to decide
    ("submissions", {"reports.kredo_cartrust": {"$exists": True}}, {"_id": 0, "id": 1, "reports.kredo_cartrust": 1}),
    ("vin_report_orders", {"report_type": "kredo_cartrust"}, {"_id": 0, "id": 1, "result_data": 1}),
    ("cartrust_unmatched_callbacks", {}, {"_id": 0, "id": 1, "payload": 1}),
    ("trash", {"collection": {"$in": ["submissions", "vin_report_orders", "cartrust_unmatched_callbacks"]}},
     {"_id": 0, "id": 1, "bundle": 1}),
)


def _apply(doc: dict, changes: dict) -> None:
    for path, value in changes.items():
        parts = path.split(".")
        node = doc
        for p in parts[:-1]:
            node = node.setdefault(p, {})
        if value is _UNSET:
            node.pop(parts[-1], None)
        else:
            node[parts[-1]] = value


def _process(coll: str, doc: dict) -> tuple[dict, int]:
    """Worker thread: the update for one document ({} when nothing changes) and its invalid count. A trash entry's
    update is its whole bundle, changed in memory."""
    if coll != "trash":
        return _doc_changes(coll, doc)
    bundle, changed, invalid = doc.get("bundle") or [], False, 0
    for part in bundle:
        for d in part.get("documents") or []:
            changes, bad = _doc_changes(part.get("collection"), d)
            invalid += bad
            if changes:
                _apply(d, changes)
                changed = True
    return ({"bundle": bundle} if changed else {}), invalid


async def _renew(db, me: str, generation: int) -> bool:
    """Renew the lease, fenced on its owner and generation (inside a transaction this also locks the lease row, so a
    replica taking over waits for the transaction). False when it was taken over."""
    until = (datetime.now(timezone.utc) + timedelta(seconds=LEASE_S)).isoformat()
    res = await db.migrations.update_one({"id": MIGRATION_ID, "lease_owner": me, "generation": generation},
                                         {"$set": {"lease_until": until}})
    return bool(res.matched_count)


async def _change_one(db, me: str, generation: int, coll: str, doc_id: str) -> str:
    """Change one record under the lease, from its locked current value: 'changed', 'unchanged' (nothing to do once
    locked, or it is gone, e.g. a trash entry restored meanwhile) or 'lost' (the lease was taken over)."""
    import docstore
    async with docstore.transaction(db):
        if not await _renew(db, me, generation):
            return "lost"
        locked = await db[coll].find_locked({"id": doc_id})
        if not locked:
            return "unchanged"
        doc = locked[0]
        changes, _invalid = await asyncio.to_thread(_process, coll, doc)
        if not changes:
            return "unchanged"
        sets = {k: v for k, v in changes.items() if v is not _UNSET}
        unsets = {k: "" for k, v in changes.items() if v is _UNSET}
        res = await db[coll].update_one({"_id": doc["_id"]}, {**({"$set": sets} if sets else {}),
                                                               **({"$unset": unsets} if unsets else {})})
        return "changed" if res.modified_count else "unchanged"  # only a real modification counts


async def migrate_step(db, max_records: int = STEP_RECORDS) -> dict:
    """One bounded step: claim the lease (fenced on "not done" and on it being free or expired), read the state after
    the claim, look at no more than `max_records` records from the checkpoint, save, release only our own lease. Never
    loops, waits or sleeps; never raises (a failure is recorded). Returns the stored state ({} after a failure)."""
    me = uuid.uuid4().hex
    try:
        now = datetime.now(timezone.utc)
        if not await db.migrations.find_one({"id": MIGRATION_ID}, {"_id": 0, "id": 1}):
            try:
                await db.migrations.insert_one({"_id": MIGRATION_ID, "id": MIGRATION_ID, "done": False, "generation": 0,
                                                "first_started_at": now.isoformat(), "pass": _fresh_pass(now)})
            except Exception:  # noqa: BLE001  silent-ok: another replica created it first; the claim below decides
                pass
        claimed = await db.migrations.update_one(
            {"id": MIGRATION_ID, "done": {"$ne": True},
             "$or": [{"lease_until": None}, {"lease_until": {"$lt": now.isoformat()}}]},
            {"$set": {"lease_owner": me, "lease_until": (now + timedelta(seconds=LEASE_S)).isoformat()},
             "$inc": {"generation": 1}})
        state = await db.migrations.find_one({"id": MIGRATION_ID}, {"_id": 0}) or {}
        if not claimed.modified_count or state.get("lease_owner") != me:
            return state  # done, or another replica holds the lease
        generation = state.get("generation") or 0
        p = state.get("pass") or _fresh_pass(now)
        looked, lost = 0, False
        for coll, query, projection in _TARGETS:
            last = (p.get("checkpoint") or {}).get(coll, "")
            while last != "done" and looked < max_records and not lost:  # bounded: each round looks at >= 1 record
                page = min(ID_PAGE, max_records - looked)
                ids = [r["id"] for r in await db[coll].find({**query, "id": {"$gt": last}}, {"_id": 0, "id": 1})
                       .sort("id", 1).limit(page).to_list(page)]
                for doc_id in ids:
                    looked += 1
                    if looked % RENEW_EVERY == 0 and not await _renew(db, me, generation):
                        lost = True
                        break
                    doc = await db[coll].find_one({"id": doc_id}, projection)
                    changes, invalid = await asyncio.to_thread(_process, coll, doc) if doc else ({}, 0)
                    if invalid:
                        p["invalid"] += invalid
                        p["invalid_ids"] = ((p.get("invalid_ids") or []) + [f"{coll}:{doc_id}"])[:MAX_INVALID_LISTED]
                    if changes:
                        outcome = await _change_one(db, me, generation, coll, doc_id)
                        if outcome == "lost":
                            lost = True
                            break
                        if outcome == "changed":
                            p["changed"] += 1
                    last = doc_id
                    p.setdefault("checkpoint", {})[coll] = last
                if lost:
                    break
                last = ids[-1] if len(ids) == page else "done"
                p.setdefault("checkpoint", {})[coll] = last
            if lost or last != "done":
                break
        if lost:  # taken over: the new owner carries on from the checkpoint it saved
            logger.warning("cartrust seal (#466): the lease was taken over; this step stops")
            return await db.migrations.find_one({"id": MIGRATION_ID}, {"_id": 0}) or {}
        pass_done = all((p.get("checkpoint") or {}).get(c) == "done" for c, _q, _p in _TARGETS)
        update: dict = {"pass": p, "lease_until": None, "last_run_at": datetime.now(timezone.utc).isoformat()}
        if pass_done:
            first = datetime.fromisoformat(state.get("first_started_at") or now.isoformat())
            summary = {k: p[k] for k in ("changed", "invalid")}
            scanned_clean = p["changed"] == 0
            verified = p["invalid"] == 0
            late = datetime.fromisoformat(p["started_at"]) >= first + timedelta(seconds=CLEAN_PASS_AFTER_S)
            logger.info("cartrust seal (#466): pass done %s", summary)
            if not verified:
                logger.error("cartrust seal (#466): %d stored values can't be verified (listed on the migration as "
                             "last_pass.invalid_ids); the migration isn't done until they are resolved: %s",
                             p["invalid"], REMEDY)
            update["last_pass"] = {**summary, "invalid_ids": p.get("invalid_ids") or [], "verified": verified,
                                   "finished_at": datetime.now(timezone.utc).isoformat()}
            update["pass"] = _fresh_pass(datetime.now(timezone.utc))  # the next pass starts on the next step
            if scanned_clean and verified and late:
                update.update(done=True, done_at=datetime.now(timezone.utc).isoformat())
        await db.migrations.update_one({"id": MIGRATION_ID, "lease_owner": me, "generation": generation},
                                       {"$set": update})
        return await db.migrations.find_one({"id": MIGRATION_ID}, {"_id": 0}) or {}
    except Exception as e:  # noqa: BLE001  (the next step resumes from the checkpoint)
        logger.exception("cartrust seal (#466): a step failed; the next one resumes")
        try:
            await db.migrations.update_one({"id": MIGRATION_ID, "lease_owner": me}, {"$set": {
                "last_error": type(e).__name__, "last_error_at": datetime.now(timezone.utc).isoformat(),
                "lease_until": None}})
        except Exception:  # noqa: BLE001  silent-ok: the step's failure is already logged above; the lease expires anyway
            pass
        return {}


async def seal_stored_reports(db) -> None:
    """The background runner (started by core/startup, never under tests): steps until the migration is done, pausing
    PASS_PAUSE_S between steps. A restart picks up from the checkpoint."""
    while not (await migrate_step(db)).get("done"):
        await asyncio.sleep(PASS_PAUSE_S)


def _fresh_pass(now: datetime) -> dict:
    return {"started_at": now.isoformat(), "checkpoint": {}, "changed": 0, "invalid": 0, "invalid_ids": []}
