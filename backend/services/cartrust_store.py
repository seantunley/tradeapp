"""How an ownership (CarTrust) report is stored (#466, #470, #471; owner, 7 December 2026).

What a dealer may see is decided elsewhere, by the allowlisted dealer views (core/cover_view: owners' names, initials,
dates and status; never ID or passport numbers, contact details, addresses or report links). This module decides what
is kept at all, and how:

- **No links, ever.** A presigned report link is a credential until it expires; the report and the certificate are
  fetched, so no link is kept (any field whose name ends in "url", at any depth of the callback is sealed with the
  rest; the top-level ones are dropped). No ID number is kept as a field either.
- **Personal data sealed at rest** (SEC-03 field encryption, AES-256-GCM, each value bound to its kind):
  the callback's content (everything but an explicit allowlist of plain metadata: SAFE_META), the supplier's PDF
  and certificate, and the owner history derived from them (ownership_summary). The sealed callback, PDF and
  certificate are the supplier's original record and still hold what the supplier sent, ID numbers included: they
  are opened only to build TradeAPP's own report (whose dealer view hides identifiers) or, the PDF and certificate,
  for an admin.
- **Retention** (#358, still open): sealed copies are kept as long as the report is; deleting a car deletes them with
  it. Backups hold the sealed form only. Rotating FIELD_ENCRYPTION_KEY keeps old keys listed until re-sealed (core
  /field_crypto); there is no re-seal job yet.

Formats. `callback_payload` = {SAFE_META plain…, "sealed": "fe1:…"} (a payload stored before this has no "sealed": read
as it is until the start-up migration seals it). `pdf_b64` / `certificate_b64` = "fe1:…" in place: base64 never holds
":" so only this code writes that prefix. `ownership_summary` = "fe1:…" (a dict stored before reads as it is).
"""
from __future__ import annotations

import asyncio
import json
from typing import Any, Optional

from core import field_crypto
from core.config import logger

# Callback fields kept in plain text: identifiers and types only, no person, vehicle or link.
SAFE_META = frozenset({"client_guid", "clientGuid", "request_id", "transaction_id", "status", "created_at",
                       "document_type", "file_type", "content_type"})
# Never kept, even sealed: a person's ID or passport number as a top-level field (compared without "_" or case).
_PERSON_ID_FIELDS = frozenset({"idnumber", "idno", "said", "saidnumber", "identitynumber", "passport",
                               "passportnumber", "ownerid", "previousownerid"})
SUMMARY = "cartrust.ownership_summary"
CONTENT = "cartrust.callback_content"
MAX_SEALED = 2 * 1024 * 1024  # a sealed callback content at the callback's own cap (1 MB), with room: not opened if longer


def _dropped(key: Any) -> bool:
    name = str(key).lower()
    return name.endswith("url") or name.replace("_", "") in _PERSON_ID_FIELDS


def seal_payload(payload: dict) -> dict:
    """A callback as it is kept: SAFE_META in plain text; everything else (the report JSON, names, files, any extra
    field the supplier adds) sealed as one value; top-level links and ID numbers dropped. Always seals what arrives:
    nothing the supplier sends is taken as already sealed."""
    plain = {k: v for k, v in payload.items() if k in SAFE_META}
    rest = {k: v for k, v in payload.items() if k not in SAFE_META and not _dropped(k)}
    if rest:
        plain["sealed"] = field_crypto.seal(json.dumps(rest, ensure_ascii=False, allow_nan=False), CONTENT)
    return plain


def payload_content(cb: Any) -> dict:
    """A stored callback as its readers need it: the plain metadata with the sealed content opened. {} when there is
    none, or the sealed part is too long or can't be opened (logged)."""
    if not isinstance(cb, dict):
        return {}
    if "sealed" not in cb:
        return cb  # stored before sealing (the start-up migration seals it)
    sealed = cb.get("sealed")
    out = {k: v for k, v in cb.items() if k != "sealed"}
    if not isinstance(sealed, str) or len(sealed) > MAX_SEALED:
        logger.error("cartrust: a stored callback's sealed content is malformed or too long; not opened")
        return out
    text = field_crypto.reveal(sealed, CONTENT)
    try:
        rest = json.loads(text) if text else None
    except ValueError:
        rest = None
    if not isinstance(rest, dict):
        logger.error("cartrust: a stored callback's sealed content can't be opened")
        return out
    return {**rest, **out}


def seal_summary(summary: Any):
    """The owner history derived from a report (names, dates), sealed at rest. None stays None."""
    if summary is None or isinstance(summary, str):
        return summary
    return field_crypto.seal(json.dumps(summary, ensure_ascii=False, allow_nan=False), SUMMARY)


def open_summary(stored: Any) -> Optional[dict]:
    """A stored owner history: opened when sealed; a dict stored before sealing as it is; None otherwise."""
    if isinstance(stored, dict):
        return stored
    if not isinstance(stored, str) or len(stored) > MAX_SEALED:
        return None
    text = field_crypto.open_text(stored, SUMMARY)
    try:
        value = json.loads(text) if text and text != stored else None
    except ValueError:
        value = None
    return value if isinstance(value, dict) else None


def seal_pdf(b64: Optional[str], kind: str) -> Optional[str]:
    """A supplier PDF (base64 we made from the bytes) sealed in place."""
    return field_crypto.seal(b64, kind) if isinstance(b64, str) and b64 else b64


# ---- Start-up migration: reports stored before sealing (#466 review: bounded, resumable, verified) ----

MIGRATION_ID = "cartrust-seal-466"
BATCH = 25            # records read at a time: at most this many PDFs in memory
PASSES = 2            # a second full pass, on a later start, catches anything an old process wrote during a deploy
_SEALED_FIELDS = (("pdf_b64", field_crypto.CARTRUST_PDF), ("certificate_b64", field_crypto.CARTRUST_CERT))


def report_changes(report: dict) -> tuple[dict, list, int]:
    """For one stored report: ($set, $unset, invalid). Each field is sealed once; a sealed field is checked to open
    (a value that doesn't is counted invalid and left for an admin: never re-sealed or dropped)."""
    sets, unsets, invalid = {}, [], 0
    cb = report.get("callback_payload")
    if isinstance(cb, dict):
        if "sealed" not in cb:
            sets["callback_payload"] = seal_payload(cb)
        elif not field_crypto.reveal(cb.get("sealed"), CONTENT):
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
    for field in ("pdf_url", "certificate_filename"):  # links and raw supplier file names are not kept
        if field in report:
            unsets.append(field)
    return sets, unsets, invalid


async def seal_stored_reports(db, batch: int = BATCH, max_batches: int = 200) -> dict:
    """Reports stored before #466 are sealed and their links removed: on cars, standalone VIN orders and quarantined
    callbacks. Keyset order by id from a checkpoint (db.migrations), `batch` records at a time, at most `max_batches`
    per run (the rest on the next start); each write is a compare-and-swap on the exact old values of the fields it
    changes, so a callback landing meanwhile wins. Done after PASSES full passes on separate starts. Never raises.
    Returns counts."""
    counts = {"changed": 0, "invalid": 0, "lost_race": 0}
    try:
        state = await db.migrations.find_one({"id": MIGRATION_ID}, {"_id": 0}) or {"id": MIGRATION_ID, "passes": 0}
        if state.get("passes", 0) >= PASSES:
            return counts
        targets = (("submissions", {"reports.kredo_cartrust": {"$exists": True}}, "reports.kredo_cartrust."),
                   ("vin_report_orders", {"report_type": "kredo_cartrust"}, "result_data."),
                   ("cartrust_unmatched_callbacks", {}, None))
        runs = 0
        for coll, query, prefix in targets:
            last = state.get(coll) or ""
            if last == "done":
                continue
            while runs < max_batches:
                runs += 1
                rows = await db[coll].find({**query, "id": {"$gt": last}}, {"_id": 0}).sort("id", 1).limit(batch) \
                    .to_list(batch)
                for row in rows:
                    await _seal_row(db, coll, prefix, row, counts)
                last = rows[-1]["id"] if rows else "done"
                state[coll] = last
                await db.migrations.update_one({"id": MIGRATION_ID}, {"$set": {coll: last}}, upsert=True)
                if len(rows) < batch:
                    state[coll] = "done"
                    await db.migrations.update_one({"id": MIGRATION_ID}, {"$set": {coll: "done"}}, upsert=True)
                    break
                await asyncio.sleep(0)
            if state.get(coll) != "done":
                break
        if all(state.get(c) == "done" for c, _q, _p in targets):  # a full pass: the next one starts on a later start
            await db.migrations.update_one({"id": MIGRATION_ID}, {
                "$set": {"passes": state.get("passes", 0) + 1, **{c: "" for c, _q, _p in targets}}}, upsert=True)
        logger.info("cartrust seal (#466): %s (pass %s)", counts, state.get("passes", 0) + 1)
        if counts["invalid"]:
            logger.error("cartrust seal (#466): %d stored values can't be opened (wrong key?); left as they are",
                         counts["invalid"])
    except Exception:  # noqa: BLE001  (resumes from its checkpoint on the next start)
        logger.exception("cartrust seal (#466) stopped; it resumes on the next start")
    return counts


async def _seal_row(db, coll: str, prefix: Optional[str], row: dict, counts: dict) -> None:
    if prefix is None:  # a quarantined callback: only its payload
        cb = row.get("payload")
        if not isinstance(cb, dict) or "sealed" in cb:
            return
        res = await db[coll].update_one({"id": row["id"], "payload": cb, "resolved": row.get("resolved")},
                                        {"$set": {"payload": seal_payload(cb)}})
        counts["changed" if res.modified_count else "lost_race"] += 1
        return
    report = row.get("reports", {}).get("kredo_cartrust") if prefix.startswith("reports.") else row.get("result_data")
    if not isinstance(report, dict):
        return
    sets, unsets, invalid = report_changes(report)
    counts["invalid"] += invalid
    if not sets and not unsets:
        return
    cas = {"id": row["id"], **{f"{prefix}{k}": report.get(k) for k in [*sets, *unsets]}}
    update: dict = {"$set": {f"{prefix}{k}": v for k, v in sets.items()}} if sets else {}
    if unsets:
        update["$unset"] = {f"{prefix}{k}": "" for k in unsets}
    res = await db[coll].update_one(cas, update)
    counts["changed" if res.modified_count else "lost_race"] += 1
