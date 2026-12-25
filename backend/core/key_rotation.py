"""Verify and rewrap protected values. Run with python -m core.key_rotation from backend.

It covers every database value sealed with the record, authenticator and AI keys, and every file sealed with the record
key (S10 of #1499). tests_docstore/test_key_rotation.py fails when code seals somewhere this job doesn't look.

Verification is the default. An apply pass only replaces a row if all its selected fields still match.
There is no cursor to lose: a subsequent pass verifies completed rows without writing them again.
Files are counted by the key each one names, from its first bytes. Only an ownership report is opened, because it holds
a second seal. An apply pass seals those on an earlier key again with the first one. That reads and stores each of them
once more, and the independent copy takes them again, so run it only to retire a key. Count and pass keep the place they
reached in `migrations`, so an interrupted one goes on from there.
What it can't check it says each time (`not_checked`). No key is removed here.
"""
from __future__ import annotations

import argparse
import asyncio
import base64
import copy
import json
import re
from collections import Counter

from cryptography.fernet import InvalidToken

from core import field_crypto as fields
from core.keyrings import Unreadable, validate_keys, write_v2

FACTORS = ("totp_secret", "pending_totp_secret")
CREDENTIALS = ("anthropic.api_key_enc", "chatgpt.token_enc", "chatgpt_login.login_token_enc", "revoke_backlog_enc")
# Each entry is a complete subtree. Only these subtrees can be replaced. Match the identity and tenant too.
TARGETS = {
    "helpdesk_tickets": ("field", ("content_enc",)),
    "helpdesk_events": ("field", ("content_enc",)),
    "helpdesk_images": ("field", ("content_enc",)),
    "users": ("field", ("sa_id_number", "sa_id_number_enc", "dealer_info")),
    "dealerships": ("field", ("bank_account_no", "bank_account_no_enc", "bank_account_no_last4")),
    "user_mfa": ("mfa", FACTORS),
    "ai_settings": ("credentials", CREDENTIALS),
    "submissions": ("field", ("reports.kredo_cartrust",)),
    "vin_report_orders": ("field", ("result_data",)),
    "cartrust_unmatched_callbacks": ("field", ("payload",)),
    "access_requests": ("field", ("draft_payload_enc", "contact_email_enc", "onboarding_details_enc", "info_requests")),
    "outside_contacts": ("field", ("contact_enc", "fingerprint")),
    "outside_sales": ("field", ("buyer_enc",)),
    "notification_settings": ("field", ("providers",)),
    "operations_settings": ("field", ("payload",)),  # the cost book's rows only (`_rows`)
    "trash": ("all", ("bundle",)),
}
SMALL = ("users", "dealerships", "user_mfa", "ai_settings", "access_requests", "outside_contacts", "outside_sales")
FILES = "key-rotation-files"  # db.migrations: how far the count of files has come, and what it found
MOVE = "key-rotation-files-move"  # and how far the apply pass has come
REPORT_FILES = "cartrust/"    # an ownership report file is sealed before it is stored (services/cartrust_files)
ALWAYS_UNCHECKED = ("Backups, exports and the independent copies of files. Each needs the key it was made with until it "
                    "expires.")


def _key_index(sealed: str) -> int:
    # Only called after authenticated decryption. Output uses positions, never key material or record identifiers.
    kid = sealed.split(":", 2)[1]
    return next(i for i, key in enumerate(fields.KEYS) if fields._kid(key) == kid)


def _identity(coll: str, doc: dict, counts: Counter) -> None:
    for owner, path, masked in fields.FIELDS:
        if coll != owner:
            continue
        node = doc.get("dealer_info") if "." in path else doc
        if node is None:
            continue
        if not isinstance(node, dict):
            raise Unreadable()
        name = path.split(".")[-1]
        encrypted = name + "_enc"
        plain, sealed = node.get(name), node.get(encrypted)
        if plain not in (None, ""):
            if sealed is not None:
                raise Unreadable("Conflicting copies")
            text = fields.legacy_value(plain)
            counts["plaintext"] += 1
            node.pop(name)
        elif sealed is not None:
            text = fields.reveal_record(sealed, coll, doc, path)
            index = _key_index(sealed)
            counts[f"field_key_{index + 1}"] += 1
            legacy = sealed.startswith(fields.PREFIX + ":")
            counts["legacy_fields"] += int(legacy)
            if not write_v2() or (not index and not legacy):
                continue
        elif masked and node.get(name + "_last4"):
            raise Unreadable("Missing bank value")
        else:
            continue
        node[encrypted] = fields.seal_record(text, coll, doc, path)
        if masked:
            node[name + "_last4"] = text[-4:]


def _factors(doc: dict, counts: Counter) -> None:
    from core.mfa import _KEYS
    for path in FACTORS:
        sealed = doc.get(path)
        if sealed is None:
            continue
        raw, kid = _KEYS.read(sealed)
        index = list(_KEYS.keys).index(kid)
        counts[f"mfa_key_{index + 1}"] += 1
        if write_v2() and (index or sealed.startswith("1:")):
            doc[path] = _KEYS.seal(raw)


def _credentials(doc: dict, counts: Counter) -> None:
    from services import ai_settings
    for path in CREDENTIALS:
        sealed = fields.get(doc, path)
        if sealed is None:
            continue
        try:
            keys = ai_settings.credential_keys()
        except ai_settings.AiConfigError:
            raise Unreadable() from None
        if not isinstance(sealed, str):
            raise Unreadable()
        for index, key in enumerate(keys):
            try:
                raw = key.decrypt(sealed.encode())
            except InvalidToken:
                continue
            json.loads(raw)  # the application must be able to parse the authenticated value
            counts[f"credentials_key_{index + 1}"] += 1
            if index:
                node = doc if "." not in path else doc[path.split(".")[0]]
                node[path.split(".")[-1]] = keys[0].encrypt(raw).decode()
            break
        else:
            raise Unreadable()


def _whole(coll: str, doc: dict):
    """(node, field, context) of each value these stores seal whole, under the context their own module gives it."""
    if coll == "access_requests":  # core.onboarding
        about = lambda kind: f"onboarding:{kind}:{doc['id']}"  # noqa: E731
        for name, kind in (("draft_payload_enc", "draft"), ("contact_email_enc", "contact"),
                           ("onboarding_details_enc", "submitted")):
            yield doc, name, about(kind)
        for item in doc.get("info_requests") or []:
            yield item, "message_enc", about("info:" + item["id"])
            yield item, "reply_enc", about("reply:" + item["id"])
    elif coll == "notification_settings":
        from notifications import settings
        for provider, node in (doc.get("providers") or {}).items():
            yield (node, settings.SECRET[provider] + "_enc",
                   settings._field(provider, int(node.get("generation") or 0)))
    elif coll == "operations_settings":  # core.running_costs.store
        yield doc, "payload", doc["id"]
    else:  # core.outside_sales
        yield doc, TARGETS[coll][1][0], f"{TARGETS[coll][1][0]}/{doc['id']}"


def _resealed(coll: str, doc: dict, counts: Counter) -> None:
    for node, name, context in _whole(coll, doc):
        sealed = node.get(name)
        if sealed is None:
            continue
        value = fields._open(sealed, context.encode(), fields.PREFIX)
        index = _key_index(sealed)
        counts[f"field_key_{index + 1}"] += 1
        if index:
            node[name] = fields.seal(value, context)
            if coll == "outside_contacts":  # what stops the same buyer being added twice is keyed too
                from core.outside_sales import contact_fingerprint
                doc["fingerprint"] = contact_fingerprint(doc["tenant"], json.loads(value), fields.KEYS[0])


def _report(coll: str, doc: dict, counts: Counter) -> None:
    """Reuse the report ingestion rules and size checks, including for documents inside a trash bundle."""
    from services import cartrust_store as reports
    if coll == "vin_report_orders" and doc.get("report_type") != "kredo_cartrust":
        return
    changes, invalid = reports._doc_changes(coll, doc)
    if invalid:
        raise Unreadable()
    if changes:
        reports._apply(doc, changes)
        counts["legacy_reports"] += 1
        # Newly sealed content must also pass the report reader's shape and size checks.
        remaining, bad = reports._doc_changes(coll, doc)
        if bad or remaining:
            raise Unreadable()
    pairs = []
    if coll == "cartrust_unmatched_callbacks":
        callback = doc.get("payload")
    else:
        report, _ = reports._report_of(coll, doc)
        if not report:
            return
        callback = report.get("callback_payload")
        pairs.extend((report, name, kind) for name, kind in reports._SEALED_FIELDS)
        pairs.append((report, "ownership_summary", reports.SUMMARY))
    if callback:
        pairs.append((callback, "sealed", reports.CONTENT))
    for node, name, kind in pairs:
        sealed = node.get(name)
        if sealed is None or sealed == "":
            continue
        index = _key_index(sealed)
        counts[f"field_key_{index + 1}"] += 1
        if index:
            node[name] = fields.seal(fields._open(sealed, kind.encode(), fields.PREFIX), kind)


def upgrade(coll: str, doc: dict, counts: Counter, kind: str = "all") -> None:
    """Mutate a private copy or a locked, as yet unrestored document. No writes on any validation error."""
    if coll not in TARGETS or (coll != "trash" and kind not in ("all", TARGETS[coll][0])):
        return
    try:
        if coll == "trash":
            if not isinstance(doc.get("bundle"), list):
                raise Unreadable()
            for part in doc["bundle"]:
                if part["collection"] == "trash" or not isinstance(part["documents"], list):
                    raise Unreadable()
                for child in part["documents"]:
                    upgrade(part["collection"], child, counts, kind)
        elif coll.startswith("helpdesk_"):
            sealed = doc["content_enc"]
            value = fields.reveal_record(sealed, coll, doc, "content")
            index = _key_index(sealed)
            counts[f"field_key_{index + 1}"] += 1
            if index or (write_v2() and sealed.startswith(fields.PREFIX + ":")):
                doc["content_enc"] = fields.seal_record(value, coll, doc, "content")
        elif coll in ("users", "dealerships"):
            _identity(coll, doc, counts)
        elif coll == "user_mfa":
            _factors(doc, counts)
        elif coll == "ai_settings":
            _credentials(doc, counts)
        elif coll in ("submissions", "vin_report_orders", "cartrust_unmatched_callbacks"):
            _report(coll, doc, counts)
        else:
            _resealed(coll, doc, counts)
    except (ValueError, KeyError, IndexError, TypeError, AttributeError, StopIteration, RecursionError):
        raise Unreadable() from None


def _projection(coll: str) -> dict:
    return {k: 1 for k in ("_id", "id", "dealership_id", "user_id", "report_type", "tenant", *TARGETS[coll][1])}


async def _rows(db, coll: str):
    """Page by the immutable storage sequence, including rows without business ids. Never create a table to scan it."""
    import docstore
    table = db[coll]._tbl
    pool = await db.client._pool.get()
    if not await pool.fetchval("SELECT to_regclass($1)", table):
        return
    high = await pool.fetchval(f"SELECT max(seq) FROM {table}")
    projection = _projection(coll)
    args = []
    col = docstore._read_col(projection, {}, None, args)
    batch = 64 if coll in SMALL else 1
    # A large report or bundle is read one at a time. Skip the vehicles with no matching report in SQL.
    where = {"submissions": "AND doc #> '{reports,kredo_cartrust}' IS NOT NULL ",
             "vin_report_orders": "AND doc->>'report_type' = 'kredo_cartrust' ",
             "operations_settings": "AND doc->>'id' LIKE 'costs-%' "}.get(coll, "")
    query = (f"SELECT seq, {col} FROM {table} WHERE seq > ${len(args) + 1} AND seq <= ${len(args) + 2} {where}"
             f"ORDER BY seq LIMIT {batch}")
    after = 0
    while high and after < high:
        rows = await pool.fetch(query, *args, after, high)
        if not rows:
            break
        for row in rows:
            after = row["seq"]
            yield docstore._project(docstore._load(row["raw"]), projection)


async def _replace(db, coll: str, original: dict, updated: dict) -> bool:
    """Compare under a row lock. A different projected value, owner, or missing row means retry next pass."""
    import docstore
    import governance
    from services import cartrust_files
    if coll == "trash":  # a car's advert text stays current: only the seals of its report change (#1499)
        await cartrust_files.restamp_trashed(original["bundle"], updated["bundle"])
    sets, unsets = {}, {}
    for path in TARGETS[coll][1]:
        value = fields.get(updated, path)
        if fields.get(original, path) != value:
            if value is None:
                unsets[path] = ""
            else:
                sets[path] = value
    await docstore.prepare(db, [coll, governance.AUDIT_COLLECTION])
    async with docstore.transaction(db):
        query = {"_id": original["_id"]}
        if await db[coll].find_locked(query, _projection(coll)) != [original]:
            return False
        if coll == "submissions":
            sets |= await cartrust_files.restamp_resealed(
                await db[coll].find_one(query), fields.get(updated, "reports.kredo_cartrust"))
        change = {name: patch for name, patch in (("$set", sets), ("$unset", unsets)) if patch}
        if not change or (await db[coll].update_one(query, change)).modified_count != 1:
            raise RuntimeError("Protected record could not be updated")
        await governance.record("security.keys_rewrapped", "Protected record re-encrypted", entity_type=coll,
                                db=db, must_commit_with_change=True)
    return True


async def scan(db, *, apply: bool = False, kind: str = "all", limit: int = 250) -> Counter:
    validate_keys()
    if apply and (not write_v2() or limit < 1):
        raise RuntimeError("Enable version two writes and choose a positive write limit before applying.")
    totals = Counter()
    for coll, (family, _) in TARGETS.items():
        if kind not in ("all", family) and coll != "trash":
            continue
        async for original in _rows(db, coll):
            totals["scanned"] += 1
            updated = copy.deepcopy(original)
            try:
                upgrade(coll, updated, totals, kind)
                if updated == original:
                    continue
                # Prove the replacement itself verifies and is a fixed point before committing it.
                checked = copy.deepcopy(updated)
                upgrade(coll, checked, Counter(), kind)
                if checked != updated:
                    raise Unreadable()
            except Unreadable:
                totals["invalid"] += 1
                fields.logger.error("Key verification failed in %s. Record left unchanged.", coll)
                continue
            totals["needs_update"] += 1
            if apply:
                changed = await _replace(db, coll, original, updated)
                totals["updated" if changed else "conflict"] += 1
                if totals["updated"] >= limit:
                    totals["partial"] = 1
                    return totals
    return totals


def _file_count(kids: list, *found) -> str:
    """The counter for one file from the key ids its seals name (None: not a seal): the earliest key among them, so a
    file counts for the new key only when nothing of it needs an older one."""
    found = [kid for kid in found if kid is not None]
    if any(kid not in kids for kid in found):
        return "files_unknown_key"
    return f"files_key_{max(kids.index(kid) for kid in found) + 1}" if found else "files_not_sealed"


async def _inner(blobs, name: str):
    """The key id of the seal inside an ownership report file in the bucket: None when it has none or is gone, "" when
    the file won't open."""
    try:
        got = await blobs.read(name.removeprefix(blobs.name("")))
    except ValueError:
        return ""
    return fields.label_kid(got[0]) if got else None


async def scan_files(db) -> Counter:
    """Files sealed with the record key, by the key each names: the whole private bucket, then the ownership reports
    still in the database's own file table. A finished count starts again; an interrupted one goes on, as long as the
    list of keys is the same."""
    from core import storage
    kids = [fields._kid(key) for key in fields.KEYS]
    blobs = storage.r2_store("photos")
    row = await db.migrations.find_one({"id": FILES}) or {}
    if row.get("done") or row.get("keys") != kids:
        row = {}
    counts, after = Counter(row.get("counts") or {}), row.get("after") or ""
    while blobs and (page := await blobs.labels(after)):
        for name, label in page.items():
            if label is None:
                continue
            found = [fields.label_kid(label)]
            if name.startswith(blobs.name(REPORT_FILES)) and found[0] in kids:
                found.append(await _inner(blobs, name))
            counts[_file_count(kids, *found)] += 1
        after = max(page)
        await db.migrations.update_one({"id": FILES}, {"$set": {"keys": kids, "after": after, "counts": dict(counts),
                                                                "done": False}}, upsert=True)
    if blobs:
        await db.migrations.update_one({"id": FILES}, {"$set": {"keys": kids, "counts": dict(counts), "done": True}},
                                       upsert=True)
    counts.update(_file_count(kids, kid) for kid in (await _report_files(db)).values())
    return counts


async def _report_files(db) -> dict:
    """{file key: the key id it names} for the ownership reports in the database's own file table."""
    from core import storage
    table = db[storage.PostgresBlobs.COLL]._tbl
    pool = await db.client._pool.get()
    if not await pool.fetchval("SELECT to_regclass($1)", table):
        return {}
    rows = await pool.fetch(f"SELECT doc->>'id' AS key, left(doc->>'data', 16) AS head FROM {table} "
                            "WHERE doc->>'id' LIKE $1 ORDER BY 1", REPORT_FILES + "%")
    # 16 base64 characters are the 12 bytes "fe1:" + key id
    return {r["key"]: fields.label_kid(base64.b64decode(r["head"]) + b":") for r in rows}


async def move_files(db, limit: int) -> Counter:
    """Seal the files that name an earlier key again with the first one: at most `limit`, going on from where the last
    pass stopped. Empty when none is left to move. A file is replaced under its own name, only while it is still the one
    read (`R2Blobs.reseal`). An ownership report becomes a new file (`cartrust_files.reseal`). Its old file goes with
    the next sweep, and so does one that no record names, which is left alone here.

    One round goes through the bucket and then the database's own file table, over as many passes as `limit` takes. A
    file that won't open is passed by, so it never keeps the others waiting. Every later pass of the round still says so
    (`files_unreadable`), and the next round tries it again."""
    import governance
    from core import r2, storage
    from services import cartrust_files
    validate_keys()
    if limit < 1:
        raise RuntimeError("Choose a positive limit before applying.")
    kids = [fields._kid(key) for key in fields.KEYS]
    blobs, totals, tried, named = storage.r2_store("photos"), Counter(), 0, None
    place = await db.migrations.find_one({"id": MOVE}) or {}
    if place.get("keys") != kids:
        place = {"id": MOVE, "keys": kids, "part": "bucket", "after": "", "unreadable": 0}

    async def keep(**now) -> None:
        place.update(now)
        await db.migrations.update_one({"id": MOVE}, {"$set": {k: v for k, v in place.items() if k != "_id"}},
                                       upsert=True)

    async def one(kid: str, work, *args) -> None:
        totals[f"files_key_{kids.index(kid) + 1}"] += 1
        try:
            totals["files_updated" if await work(*args) else "files_changed"] += 1
        except ValueError:
            place["unreadable"] += 1
            fields.logger.error("Key verification failed for a stored file. File left unchanged.")

    async def reports(jobs: list) -> None:  # one at a time: each holds the sweep's lock
        for kid, key in jobs:
            await one(kid, cartrust_files.reseal, key, named.pop(key))

    while place["part"] == "bucket":
        page = await blobs.labels(place["after"]) if blobs and len(kids) > 1 else {}
        if not page:
            await keep(part="database", after="")
            break
        jobs = []  # (object name, the earlier key it needs, its report key)
        for name, label in page.items():
            kid = fields.label_kid(label) if label is not None else None
            if kid not in kids:
                continue
            if name.startswith(blobs.name(REPORT_FILES)) and (inner := await _inner(blobs, name)) not in (None, kids[0]):
                if named is None:
                    named = await cartrust_files.named_by()
                key = name.removeprefix(blobs.name(""))
                if key in named:
                    jobs.append((name, inner if inner in kids else kid, key))
            elif kid != kids[0]:
                jobs.append((name, kid, None))
        batch = jobs[:limit - tried]
        await reports([(kid, key) for _name, kid, key in batch if key])
        plain = [(name, kid) for name, kid, key in batch if not key]
        for start in range(0, len(plain), r2.CONCURRENCY):
            await r2.all_of(one(kid, blobs.reseal, name) for name, kid in plain[start:start + r2.CONCURRENCY])
        tried += len(batch)
        if batch:  # what an unfinished count found no longer holds
            await db.migrations.delete_one({"id": FILES})
        if len(batch) < len(jobs):
            totals["partial"] = 1
            await keep(after=batch[-1][0] if batch else place["after"])
            break
        await keep(after=max(page))
    if place["part"] == "database":
        jobs = [(key, kid) for key, kid in sorted((await _report_files(db)).items())
                if kid in kids[1:] and key > place["after"]]
        if jobs and named is None:
            named = await cartrust_files.named_by()
        jobs = [(kid, key) for key, kid in jobs if key in named]
        batch = jobs[:limit - tried]
        await reports(batch)
        if len(batch) < len(jobs):
            totals["partial"] = 1
            await keep(after=batch[-1][1] if batch else place["after"])
        else:  # the round is over
            await db.migrations.delete_one({"id": MOVE})
    totals["files_unreadable"] = place["unreadable"]
    totals = +totals  # without the zeros: empty means that nothing was left to move
    if totals["files_updated"]:
        await governance.record("security.keys_rewrapped", "Stored files re-encrypted", entity_type="stored_files",
                                details={"files": totals["files_updated"]}, db=db)
    return totals


async def unchecked(db, kind: str) -> list:
    """What this run could not check, in plain words. Empty only for keys that nothing outside the database uses."""
    from core import storage
    if kind not in ("all", "field", "files"):
        return []
    out = [ALWAYS_UNCHECKED]
    if kind == "files":
        out.append("Values in the database: this run only looked at files.")
    if kind == "field":
        out.append("Files in private storage: this run only read the database.")
    elif why := storage.r2_problem():
        out.append(f"Files in private storage: this server has no access to them ({why}).")
    if len(fields.KEYS) > 1 and kind != "files":
        old = await db.outside_blocks.count_documents({"key": {"$ne": fields._kid(fields.KEYS[0])}})
        if old:
            out.append(f"{old} outside buyers' requests to receive nothing more. Each is kept only as a code made with "
                       "the key in use at the time, so removing that key forgets it.")
        from notifications import deliveries
        waiting = await deliveries.on_earlier_key(db)
        if waiting:
            out.append(f"{waiting} messages still waiting to be sent. Each knows its recipient's address only by an "
                       "earlier key, or doesn't say by which, so it would never go once that key is removed. Run this "
                       "again when they have gone or expired.")
    return out


def verdict(totals: Counter, not_checked: list) -> tuple[int, str]:
    """(exit code, the answer for the person who wants to remove a key). 0 only when everything this run can reach was
    checked and is on the first key; it never suggests that a key can go when something was not looked at."""
    if any(totals[name] for name in ("invalid", "conflict", "files_unknown_key", "files_unreadable")):
        return 2, "Some values could not be verified. Keep every key listed."
    if totals["updated"] or totals["files_updated"]:
        what = " and ".join(word for word, name in (("records", "updated"), ("files", "files_updated")) if totals[name])
        return 1, (f"{what.capitalize()} were re-encrypted. Run this again without --apply to check them. "
                   "Keep every key listed.")
    if any(n and re.fullmatch(r"(field|mfa|credentials|files)_key_([2-9]|\d\d+)", name) for name, n in totals.items()):
        return 1, "An earlier key is still needed. Keep every key listed."
    if not_checked not in ([], [ALWAYS_UNCHECKED]):
        return 1, "Nothing that was checked needs an earlier key, but not everything was checked. Keep every key listed."
    return int(bool(totals["needs_update"])), "Nothing that was checked needs an earlier key." + (
        " Keep it until the backups and copies made with it have expired." if not_checked else "")


async def main() -> int:
    import governance
    from core.db import db
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--apply", action="store_true")
    parser.add_argument("--kind", choices=["all", "field", "mfa", "credentials", "files"], default="all")
    parser.add_argument("--limit", type=int, default=250,
                        help="maximum committed rows per apply pass, and as many stored files")
    args = parser.parse_args()
    governance.use_database(db)
    totals = Counter()
    if args.kind != "files":
        totals += await scan(db, **vars(args))
    if args.kind in ("all", "files"):
        moved = await move_files(db, args.limit) if args.apply else None
        totals += moved or await scan_files(db)  # counted once none is left to move
    not_checked = await unchecked(db, args.kind)
    code, result = verdict(totals, not_checked)
    print(json.dumps({"scope": args.kind, "apply": args.apply, "counts_before_write": totals,
                      "not_checked": not_checked, "result": result}, sort_keys=True))
    return code


if __name__ == "__main__":
    import governance
    raise SystemExit(asyncio.run(governance.run_script("key-rotation", main)))
