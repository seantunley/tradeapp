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
- **Key rotation**: not done. FIELD_ENCRYPTION_KEY must not be rotated until there is an escrow plan for old keys
  (needed for old ciphertext and for backups); a re-seal job comes with that plan.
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


# ---- Migration of reports stored before #466 (review of #472) ----
#
# One record in memory at a time (ids paged first, each record read with a narrow projection), its crypto in a worker
# thread. Progress, counts and invalid records persist in db.migrations, so a restart resumes where it stopped. One
# replica works at a time (a lease). Each write is a compare-and-swap on the record's version fields, so a callback or
# a re-derive landing meanwhile wins and the record is looked at again. Done only after a full pass that changed
# nothing and lost no race, begun CLEAN_PASS_AFTER_S after the first: by then any old process writing plain copies
# during a deploy has stopped.

MIGRATION_ID = "cartrust-seal-466"
LEASE_S = 120
CLEAN_PASS_AFTER_S = 600
ID_PAGE = 100
PASS_PAUSE_S = 30.0  # between passes that found work
MAX_INVALID_LISTED = 200
_SEALED_FIELDS = (("pdf_b64", field_crypto.CARTRUST_PDF), ("certificate_b64", field_crypto.CARTRUST_CERT))
# A report's version: every writer changes one of these (callbacks: last_callback_at / callback_signed_at /
# certificate_signed_at; re-derives: ownership_status). Scalars only: a stored object's key order isn't kept by the
# database (JSONB), so it can't be compared for equality.
_VERSION = ("status", "last_callback_at", "callback_signed_at", "certificate_signed_at", "ownership_status",
            "pdf_size_bytes", "certificate_size_bytes")


def report_changes(report: dict) -> tuple[dict, list, int]:
    """For one stored report: ($set, $unset, invalid). Each field is sealed once; a sealed field is checked to open
    (one that doesn't is counted invalid and left as it is, never re-sealed or dropped)."""
    sets, unsets, invalid = {}, [], 0
    cb = report.get("callback_payload")
    if isinstance(cb, dict):
        if "sealed" not in cb:
            sets["callback_payload"] = seal_payload(cb)
        elif not envelope_ok(cb):  # a sealed value beside unexpected plain fields: opened and sealed again properly
            opened = field_crypto.reveal(cb.get("sealed"), CONTENT) if isinstance(cb.get("sealed"), str) else None
            try:
                inner = json.loads(opened) if opened else None
            except ValueError:
                inner = None
            if isinstance(inner, dict):
                sets["callback_payload"] = seal_payload({**inner, **{k: v for k, v in cb.items() if k != "sealed"}})
            else:
                invalid += 1
        elif not field_crypto.reveal(cb["sealed"], CONTENT):
            invalid += 1
    for field, kind in _SEALED_FIELDS:
        value = report.get(field)
        if isinstance(value, str) and value:
            if not value.startswith(field_crypto.PREFIX + ":"):
                sets[field] = field_crypto.seal(value, kind)
            elif not field_crypto.reveal(value, kind):
                invalid += 1
    summary = report.get("ownership_summary")
    if isinstance(summary, dict):
        sets["ownership_summary"] = seal_summary(summary)
    elif isinstance(summary, str) and open_summary(summary) is None:
        invalid += 1
    ack = report.get("ack")
    if isinstance(ack, dict) and ack != trimmed_ack(ack):
        sets["ack"] = trimmed_ack(ack)
    for field in ("pdf_url", "certificate_filename"):  # links and raw supplier file names are not kept
        if field in report:
            unsets.append(field)
    return sets, unsets, invalid


def _report_of(coll: str, doc: dict) -> tuple[Optional[dict], str]:
    if coll == "submissions":
        return ((doc.get("reports") or {}).get("kredo_cartrust")), "reports.kredo_cartrust."
    return doc.get("result_data"), "result_data."


def _doc_changes(coll: str, doc: dict) -> tuple[dict, int]:
    """A whole document's update (for a trash bundle: the document changed in memory) and its invalid count."""
    if coll == "cartrust_unmatched_callbacks":
        cb = doc.get("payload")
        if isinstance(cb, dict) and not envelope_ok(cb):
            if "sealed" in cb:
                return {}, 1
            return {"payload": seal_payload(cb)}, 0
        if isinstance(cb, dict) and not field_crypto.reveal(cb["sealed"], CONTENT):
            return {}, 1
        return {}, 0
    report, prefix = _report_of(coll, doc)
    if not isinstance(report, dict):
        return {}, 0
    sets, unsets, invalid = report_changes(report)
    out = {f"{prefix}{k}": v for k, v in sets.items()}
    out.update({f"{prefix}{k}": _UNSET for k in unsets})
    return out, invalid


_UNSET = object()
_TARGETS = (  # collection, which documents, the narrow projection read for one
    ("submissions", {"reports.kredo_cartrust": {"$exists": True}}, {"_id": 0, "id": 1, "reports.kredo_cartrust": 1}),
    ("vin_report_orders", {"report_type": "kredo_cartrust"},
     {"_id": 0, "id": 1, "result_data": 1, "status": 1, "callback_signed_at": 1}),
    ("cartrust_unmatched_callbacks", {}, {"_id": 0, "id": 1, "payload": 1, "resolved": 1}),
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
    """Worker thread: the update for one document ({} when nothing changes) and its invalid count."""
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


async def _write(db, coll: str, doc: dict, changes: dict) -> bool:
    """The compare-and-swap: lands only if the document's version is what was read."""
    if coll == "trash":
        cas = {"id": doc["id"]}  # a trash entry never changes; a restore or purge removes it
    elif coll == "cartrust_unmatched_callbacks":
        cas = {"id": doc["id"], "resolved": doc.get("resolved")}
    else:
        report, prefix = _report_of(coll, doc)
        cas = {"id": doc["id"], **{f"{prefix}{k}": (report or {}).get(k) for k in _VERSION}}
        if coll == "vin_report_orders":
            cas.update(status=doc.get("status"), callback_signed_at=doc.get("callback_signed_at"))
    sets = {k: v for k, v in changes.items() if v is not _UNSET}
    unsets = {k: "" for k, v in changes.items() if v is _UNSET}
    update = {**({"$set": sets} if sets else {}), **({"$unset": unsets} if unsets else {})}
    return bool((await db[coll].update_one(cas, update)).modified_count)


async def seal_stored_reports(db, max_records: Optional[int] = None, max_passes: Optional[int] = None) -> dict:
    """Run the migration (one replica at a time) until it is done, or `max_records` records were looked at, or
    `max_passes` passes ended (tests).
    Never raises: a failure is recorded on the migration and the next start resumes. Returns the stored state."""
    me = uuid.uuid4().hex
    try:
        now = datetime.now(timezone.utc)
        if not await db.migrations.find_one({"id": MIGRATION_ID}, {"_id": 0, "id": 1}):
            try:
                await db.migrations.insert_one({"_id": MIGRATION_ID, "id": MIGRATION_ID, "done": False,
                                                "first_started_at": now.isoformat(), "pass": _fresh_pass(now)})
            except Exception:  # noqa: BLE001  (another replica created it first)
                pass
        looked = passes = 0
        while True:
            now = datetime.now(timezone.utc)
            state = await db.migrations.find_one({"id": MIGRATION_ID}, {"_id": 0}) or {}
            if state.get("done"):
                return state
            lease = await db.migrations.update_one(
                {"id": MIGRATION_ID, "$or": [{"lease_until": None}, {"lease_until": {"$lt": now.isoformat()}},
                                             {"lease_owner": me}]},
                {"$set": {"lease_owner": me, "lease_until": (now + timedelta(seconds=LEASE_S)).isoformat()}})
            if not lease.modified_count:
                return state  # another replica is running it
            p = state.get("pass") or _fresh_pass(now)
            for coll, query, projection in _TARGETS:
                last = (p.get("checkpoint") or {}).get(coll, "")
                while last != "done":
                    ids = [r["id"] for r in await db[coll].find({**query, "id": {"$gt": last}}, {"_id": 0, "id": 1})
                           .sort("id", 1).limit(ID_PAGE).to_list(ID_PAGE)]
                    for doc_id in ids:
                        if max_records is not None and looked >= max_records:
                            await _save(db, me, p)
                            return await db.migrations.find_one({"id": MIGRATION_ID}, {"_id": 0})
                        looked += 1
                        doc = await db[coll].find_one({"id": doc_id}, projection)
                        if not doc:
                            continue
                        changes, invalid = await asyncio.to_thread(_process, coll, doc)
                        if invalid:
                            p["invalid"] += invalid
                            p["invalid_ids"] = (p.get("invalid_ids") or []) + [f"{coll}:{doc_id}"]
                            p["invalid_ids"] = p["invalid_ids"][:MAX_INVALID_LISTED]
                        if changes:
                            p["changed" if await _write(db, coll, doc, changes) else "lost_race"] += 1
                        p.setdefault("checkpoint", {})[coll] = doc_id
                    last = ids[-1] if len(ids) == ID_PAGE else "done"
                    p.setdefault("checkpoint", {})[coll] = last
                    if not await _save(db, me, p):
                        return await db.migrations.find_one({"id": MIGRATION_ID}, {"_id": 0})  # lease lost
            # A full pass. Clean and late enough: done. Otherwise another pass, after the wait if any.
            first = datetime.fromisoformat(state.get("first_started_at") or now.isoformat())
            clean = p["changed"] == 0 and p["lost_race"] == 0
            late = datetime.fromisoformat(p["started_at"]) >= first + timedelta(seconds=CLEAN_PASS_AFTER_S)
            summary = {k: p[k] for k in ("changed", "lost_race", "invalid")}
            logger.info("cartrust seal (#466): pass done %s", summary)
            if p["invalid"]:
                logger.error("cartrust seal (#466): %d stored values can't be opened (listed on the migration)",
                             p["invalid"])
            update = {"last_pass": {**summary, "invalid_ids": p.get("invalid_ids") or [],
                                    "finished_at": datetime.now(timezone.utc).isoformat()},
                      "pass": _fresh_pass(datetime.now(timezone.utc))}
            if clean and late:
                update.update(done=True, done_at=datetime.now(timezone.utc).isoformat())
            await db.migrations.update_one({"id": MIGRATION_ID, "lease_owner": me}, {"$set": update})
            if clean and late:
                return await db.migrations.find_one({"id": MIGRATION_ID}, {"_id": 0})
            passes += 1
            if max_records is not None or (max_passes is not None and passes >= max_passes):
                return await db.migrations.find_one({"id": MIGRATION_ID}, {"_id": 0})
            wait = (first + timedelta(seconds=CLEAN_PASS_AFTER_S) - datetime.now(timezone.utc)).total_seconds()
            await db.migrations.update_one({"id": MIGRATION_ID, "lease_owner": me}, {"$set": {"lease_until": None}})
            await asyncio.sleep(max(PASS_PAUSE_S, wait if clean else PASS_PAUSE_S))
    except Exception as e:  # noqa: BLE001  (resumes from its checkpoint on the next start)
        logger.exception("cartrust seal (#466) stopped; it resumes on the next start")
        try:
            await db.migrations.update_one({"id": MIGRATION_ID}, {"$set": {
                "last_error": type(e).__name__, "last_error_at": datetime.now(timezone.utc).isoformat(),
                "lease_until": None}})
        except Exception:  # noqa: BLE001
            pass
        return {}


def _fresh_pass(now: datetime) -> dict:
    return {"started_at": now.isoformat(), "checkpoint": {}, "changed": 0, "lost_race": 0, "invalid": 0,
            "invalid_ids": []}


async def _save(db, me: str, p: dict) -> bool:
    """Persist progress and renew the lease; False when another replica took it over."""
    until = (datetime.now(timezone.utc) + timedelta(seconds=LEASE_S)).isoformat()
    res = await db.migrations.update_one({"id": MIGRATION_ID, "lease_owner": me},
                                         {"$set": {"pass": p, "lease_until": until,
                                                   "last_run_at": datetime.now(timezone.utc).isoformat()}})
    return bool(res.matched_count)
