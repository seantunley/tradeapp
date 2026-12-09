"""Transactional scoped invalidation tokens, never business payloads.

One random token per audience shard, updated inside the business write's transaction.
The future transport reads batches of these tokens. This storage layer does not enable
a shared transport or change existing local polling. Old writers must be upgraded first.
"""
from __future__ import annotations

import hashlib
import os
import secrets

import docstore
from core import live_changes

TABLE = "tradeapp_change_versions"
SHARDS = 16
CHUNK = 100
MAX_KEYS = 100_000
WATCHED = live_changes.WATCHED | {"saved_cars"}
GLOBAL_AUTH = "auth:global"
EPOCH_KEY = "meta:epoch"


def enabled() -> bool:
    return os.getenv("DURABLE_CHANGE_ENABLED", "").lower() == "true"


def _table(db) -> str:
    # Database._schema is normalized and quoted by the canonical docstore identifier helper.
    return f"{docstore._ident(db._schema)}.{docstore._ident(TABLE)}"


def user_auth_key(uid: str) -> str:
    return "auth:user:" + hashlib.sha256(uid.encode()).hexdigest()


def scope_keys(scope: str) -> tuple[str, ...]:
    digest = hashlib.sha256(scope.encode()).hexdigest()
    return tuple(f"data:{digest}:{i}" for i in range(SHARDS))


def _scope_key(scope: str, record: str) -> str:
    shard = int.from_bytes(hashlib.sha256(record.encode()).digest()[:4], "big") % SHARDS
    return scope_keys(scope)[shard]


async def prepare(db) -> None:
    if not enabled():
        return
    # Prepare the canonical lookup collections outside any transaction. No background worker or connection.
    await docstore.prepare(db, ["submissions", "users"])
    pool = await db.client._pool.get()
    await db._ensure_schema(pool)
    async with docstore._acquire(pool) as conn, conn.transaction():
        await conn.execute("SELECT pg_advisory_xact_lock(hashtext($1))", "change-versions:" + db._schema)
        await conn.execute(f"""CREATE TABLE IF NOT EXISTS {_table(db)} (
            key text PRIMARY KEY, token text NOT NULL, touched_at timestamptz NOT NULL DEFAULT now()
        )""")
        # A durable, opaque, shared epoch and digest key across replicas; retained on restarts.
        await conn.execute(f"INSERT INTO {_table(db)} (key, token) VALUES ($1, $2) ON CONFLICT DO NOTHING",
                           EPOCH_KEY, secrets.token_hex(32))


def _strings(values) -> set[str]:
    return {v for v in values if isinstance(v, str) and v and len(v) <= 512}


async def _identities(db, conn, collection: str, ids: set[str]) -> dict[str, dict]:
    """Reuse the canonical exact filter/projection on the write connection; bounded ID sets, no media."""
    result = {}
    ordered = sorted(ids)
    for offset in range(0, len(ordered), CHUNK):
        rows = await db[collection]._select({"id": {"$in": ordered[offset:offset + CHUNK]}}, conn=conn,
                                            proj={"_id": 0, "id": 1, "dealership_id": 1, "dealer_id": 1})
        for _, row in rows:
            if isinstance(row.get("id"), str) and row["id"] in ids:
                result[row["id"]] = row
    return result


async def record(db, conn, collection: str, op: str, pairs: list) -> None:
    """Called from Collection._record inside the same SQL transaction, including nested savepoints."""
    if not enabled() or not pairs or collection not in WATCHED | {"users", "dealerships", "dealer_groups"}:
        return
    keys: set[str] = set()
    if op == "drop" or collection in {"dealerships", "dealer_groups"}:
        # No row identity survives a collection drop. A conservative auth reset is safe and rare.
        keys.add(GLOBAL_AUTH)
    elif collection == "users":
        keys.update(user_auth_key(uid) for uid in _strings(
            row.get("id") for pair in pairs for row in pair if row
        ))
        if not keys:
            keys.add(GLOBAL_AUTH)
    else:
        documents = [row for pair in pairs for row in pair if row]
        owners = {}
        agents = {}
        if collection == "cover_offers":
            owners = await _identities(db, conn, "submissions", _strings(d.get("submission_id") for d in documents))
        if collection in {"cover_offers", "cover_declines"}:
            agents = await _identities(db, conn, "users", _strings(d.get("agent_user_id") for d in documents))
        for before, after in pairs:
            scopes = live_changes.scopes_of_write(collection, before, after) if collection in live_changes.WATCHED else set()
            for row in (before or {}, after or {}):
                if collection in {"cover_offers", "cover_declines"}:
                    uid = row.get("agent_user_id")
                    if isinstance(uid, str) and uid:
                        scopes.add("u:" + uid)
                        dealership = agents.get(uid, {}).get("dealership_id")
                        if isinstance(dealership, str) and dealership:
                            scopes.add("d:" + dealership)
                    sid = row.get("submission_id")
                    if collection == "cover_offers" and isinstance(sid, str) and sid in owners:
                        owner = owners[sid]
                        dealership, dealer = owner.get("dealership_id"), owner.get("dealer_id")
                        if isinstance(dealership, str) and dealership:
                            scopes.add("d:" + dealership)
                        elif isinstance(dealer, str) and dealer:
                            scopes.add("u:" + dealer)
                elif collection == "submissions":
                    dealer = row.get("dealer_id")
                    if not row.get("dealership_id") and isinstance(dealer, str) and dealer:
                        scopes.add("u:" + dealer)  # legacy own-user records
                elif collection == "saved_cars":
                    uid = row.get("user_id")
                    if isinstance(uid, str) and uid:
                        scopes.add("u:" + uid)
            row = after or before or {}
            record_id = str(row.get("id") or row.get("submission_id") or row.get("_id") or collection)
            keys.update(_scope_key(scope, record_id) for scope in scopes)
    if not keys:
        return
    # Sorted lock acquisition within one write; no one hot global business counter.
    # No best-effort write: failure aborts the original transaction rather than losing its signal.
    await conn.executemany(f"""INSERT INTO {_table(db)} (key, token) VALUES ($1, $2)
        ON CONFLICT (key) DO UPDATE SET token = EXCLUDED.token, touched_at = now()""",
        [(key, secrets.token_hex(16)) for key in sorted(keys)])


async def read_versions(db, keys: set[str]) -> dict[str, str]:
    if len(keys) > MAX_KEYS:
        raise ValueError("Change hint batch capacity exceeded")
    if not keys:
        return {}
    pool = await db.client._pool.get()
    async with docstore._acquire(pool) as conn:
        rows = await conn.fetch(f"SELECT key, token FROM {_table(db)} WHERE key = ANY($1::text[])", sorted(keys))
    return {row["key"]: row["token"] for row in rows}


async def profile_fence(db, uid: str) -> tuple[str, str]:
    key = user_auth_key(uid)
    values = await read_versions(db, {GLOBAL_AUTH, key})
    return values.get(GLOBAL_AUTH, ""), values.get(key, "")
