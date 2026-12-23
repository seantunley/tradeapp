"""Verify and rewrap protected database values. Run with python -m core.key_rotation from backend.

Verification is the default. An apply pass only replaces a row if all its selected fields still match.
There is no cursor to lose: a subsequent pass verifies completed rows without writing them again.
Object storage, backups and exports have separate lifetimes. No key is removed here.
"""
from __future__ import annotations

import argparse
import asyncio
import copy
import json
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
    "trash": ("all", ("bundle",)),
}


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
        else:
            _report(coll, doc, counts)
    except (ValueError, KeyError, IndexError, TypeError, AttributeError, StopIteration, RecursionError):
        raise Unreadable() from None


def _projection(coll: str) -> dict:
    return {k: 1 for k in ("_id", "id", "dealership_id", "user_id", "report_type", *TARGETS[coll][1])}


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
    batch = 64 if coll in ("users", "dealerships", "user_mfa", "ai_settings") else 1
    # A large report or bundle is read one at a time. Skip the vehicles with no matching report in SQL.
    where = {"submissions": "AND doc #> '{reports,kredo_cartrust}' IS NOT NULL ",
             "vin_report_orders": "AND doc->>'report_type' = 'kredo_cartrust' "}.get(coll, "")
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


async def main() -> int:
    import governance
    from core.db import db
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--apply", action="store_true")
    parser.add_argument("--kind", choices=["all", "field", "mfa", "credentials"], default="all")
    parser.add_argument("--limit", type=int, default=250, help="maximum committed rows per apply pass")
    args = parser.parse_args()
    governance.use_database(db)
    totals = await scan(db, **vars(args))
    print(json.dumps({"scope": "database only", "apply": args.apply, "kind": args.kind,
                      "counts_before_write": totals}, sort_keys=True))
    return 2 if totals["invalid"] or totals["conflict"] else int(bool(totals["needs_update"]))


if __name__ == "__main__":
    import governance
    raise SystemExit(asyncio.run(governance.run_script("key-rotation", main)))
