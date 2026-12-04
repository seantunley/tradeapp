"""The audit trail is append-only and tamper-evident (#284).

Three layers, each honest about what it stops:

1. A database trigger refuses UPDATE, DELETE and TRUNCATE on the audit table and on the seals below. It stops a
   bug, a stray script or a hand-typed statement. It does not stop someone who owns the database: they can drop
   the trigger. Layer 3 is for that.

2. Maintenance is the one door for the two changes the trail legitimately needs: redacting values that should
   never have been kept (SEC-03) and deleting entries whose retention has ended (#241). `maintenance(db, reason)`
   opens a transaction, switches the trigger off for that transaction only, and writes an `audit.maintenance`
   event with who and why. So a change to the trail is itself on the trail.

3. Seals. A background job gives every entry a seal once it is 30 seconds old: a digest of the entry, chained to
   the seal before it (each chain value covers the previous one, so removing or reordering a seal breaks every
   value after it). `verify` recomputes digests and the chain and reports entries that were altered, entries
   that are missing without a maintenance record, and breaks in the chain. The newest chain value (the "head")
   is logged daily: a copy outside the database that a later rewrite of both tables cannot match.

Sealing runs after the fact, not inside each write, on purpose: chaining inside every write would make every
transaction in the system wait its turn on one lock. The cost is a window (about a minute) in which a new entry
is guarded by the trigger but not yet sealed.

An entry committed late by a slow transaction (its number lower than one already sealed) is sealed on a later
pass and marked `late`; the chain follows sealing order, so nothing is reordered."""
from __future__ import annotations

import contextlib
import hashlib
import json
import logging
from datetime import datetime, timedelta, timezone
from typing import Optional

import docstore

logger = logging.getLogger("audit.integrity")
SEALS = "audit_seals"
GUARDED = (docstore.AUDIT_COLLECTION, SEALS)
SEAL_AFTER_S = 30  # an entry is sealed once it is this old: transactions that wrote it have long committed
SEAL_EVERY_S = 60
VERIFY_EVERY_S = 24 * 3600
LOOKBACK = 5000  # how far below the newest sealed entry a late commit is still looked for
BATCH = 2000
GENESIS = "0" * 64
STATE: dict = {"guard": "not installed", "last_seal_at": None, "sealed_last_pass": 0, "last_verify": None}
_SETTING = "tradeapp.audit_maintenance"
# A seal's storage key is its entry's id as docstore stores a string key (docstore.values._key).
_KEY_PREFIX = docstore.values._key("")


def digest(entry: dict) -> str:
    """A stable fingerprint of one audit entry (everything but the storage key)."""
    body = {k: v for k, v in entry.items() if k != "_id"}
    return hashlib.sha256(json.dumps(body, sort_keys=True, separators=(",", ":"), default=str).encode()).hexdigest()


def _chain(previous: str, entry_id: str, entry_digest: str) -> str:
    return hashlib.sha256(f"{previous}:{entry_id}:{entry_digest}".encode()).hexdigest()


# ----------------------------------------------------------------------------- the trigger

async def install_guard(db) -> bool:
    """Create the append-only trigger on the audit table and the seals, if missing. A failure is logged as an
    ERROR and shown by health (STATE["guard"]): the server still starts, because refusing to serve would turn a
    permissions problem into an outage, but it is never silent."""
    try:
        tables = []
        for name in GUARDED:
            await db[name]._conn_pool()  # the table exists
            tables.append(db[name]._tbl)
        schema = docstore._ident(db._schema)
        fn = f"{schema}.tradeapp_audit_guard"
        pool = await db.client._pool.get()
        async with docstore._pooled(pool) as conn:
            have = await conn.fetchval(
                "SELECT count(*) FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid JOIN pg_namespace n ON n.oid = c.relnamespace "
                "WHERE n.nspname = $1 AND t.tgname LIKE 'tradeapp_audit_guard%' AND NOT t.tgisinternal", db._schema)
            if have < 2 * len(tables):
                async with conn.transaction():
                    await conn.execute(f"""
                        CREATE OR REPLACE FUNCTION {fn}() RETURNS trigger LANGUAGE plpgsql AS $$
                        BEGIN
                          IF coalesce(current_setting('{_SETTING}', true), '') <> '' THEN
                            IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
                            IF TG_OP = 'TRUNCATE' THEN RETURN NULL; END IF;
                            RETURN NEW;
                          END IF;
                          RAISE EXCEPTION 'The audit trail is append-only: % on % refused. Use core.audit_integrity.maintenance().',
                            TG_OP, TG_TABLE_NAME USING ERRCODE = '42501';
                        END $$""")
                    for tbl in tables:
                        await conn.execute(f"DROP TRIGGER IF EXISTS tradeapp_audit_guard ON {tbl}")
                        await conn.execute(f"CREATE TRIGGER tradeapp_audit_guard BEFORE UPDATE OR DELETE ON {tbl} "
                                           f"FOR EACH ROW EXECUTE FUNCTION {fn}()")
                        await conn.execute(f"DROP TRIGGER IF EXISTS tradeapp_audit_guard_truncate ON {tbl}")
                        await conn.execute(f"CREATE TRIGGER tradeapp_audit_guard_truncate BEFORE TRUNCATE ON {tbl} "
                                           f"FOR EACH STATEMENT EXECUTE FUNCTION {fn}()")
        STATE["guard"] = "installed"
        return True
    except Exception as e:
        STATE["guard"] = f"failed: {type(e).__name__}"
        logger.exception("The audit trail's append-only trigger could not be installed: entries can be changed or deleted")
        return False


@contextlib.asynccontextmanager
async def maintenance(db, reason: str):
    """The one door for changing the trail: a transaction with the trigger off, and an `audit.maintenance` event
    saying who and why, committed with the change or not at all."""
    import governance
    reason = (reason or "").strip()
    if len(reason) < 5:
        raise ValueError("audit maintenance needs a reason")
    await docstore.prepare(db, list(GUARDED))
    async with docstore.transaction(db):
        conn = docstore._TX_CONN.get()
        await conn.execute("SELECT set_config($1, $2, true)", _SETTING, reason[:200])
        await governance.record("audit.maintenance", f"Audit trail maintenance: {reason}"[:300], entity_type="audit_events", db=db)
        yield


async def remove_entries(db, flt: dict, reason: str) -> int:
    """Delete the audit entries matching `flt` (retention), leaving their seals marked as removed with the reason,
    so verify can tell a deliberate deletion from a missing entry."""
    async with maintenance(db, reason):
        audit = db[docstore.AUDIT_COLLECTION]
        ids = [e["id"] for e in await audit.find(flt, {"_id": 0, "id": 1}).to_list(None) if e.get("id")]
        if not ids:
            return 0
        now = datetime.now(timezone.utc).isoformat()
        for i in range(0, len(ids), 1000):
            part = ids[i:i + 1000]
            await db[SEALS].update_many({"id": {"$in": part}}, {"$set": {"removed": {"at": now, "reason": reason[:200]}}})
            await audit.delete_many({"id": {"$in": part}})
        return len(ids)


async def rewrite_entry(db, entry_id: str, fields: dict, reason: str) -> None:
    """Change fields of one entry (redaction) inside an open maintenance() block, and bring its seal up to date.
    The seal keeps the original digest for the chain and records that the entry was rewritten."""
    audit = db[docstore.AUDIT_COLLECTION]
    await audit.update_one({"id": entry_id}, {"$set": fields})
    entry = await audit.find_one({"id": entry_id})
    if entry is not None:
        await db[SEALS].update_one({"id": entry_id}, {"$set": {
            "digest": digest(entry), "rewritten": {"at": datetime.now(timezone.utc).isoformat(), "reason": reason[:200]}}})


# ----------------------------------------------------------------------------- seals

async def _head(conn, seals_tbl: str) -> tuple[int, str]:
    raw = await conn.fetchval(f"SELECT raw FROM {seals_tbl} ORDER BY seq DESC LIMIT 1")
    if raw is None:
        return 0, GENESIS
    seal = docstore._load(raw)
    return int(seal.get("entry_seq") or 0), seal["chain"]


async def seal(db, now: Optional[datetime] = None, batch: int = BATCH) -> int:
    """Seal entries older than SEAL_AFTER_S that have no seal yet. One sealer at a time (a database lock), so two
    servers can't fork the chain. Returns how many were sealed; call again while it returns `batch`."""
    now = now or datetime.now(timezone.utc)
    horizon = (now - timedelta(seconds=SEAL_AFTER_S)).isoformat()
    audit, seals = db[docstore.AUDIT_COLLECTION], db[SEALS]
    await docstore.prepare(db, list(GUARDED))
    sealed = 0
    async with docstore.transaction(db):
        await docstore.lock("audit-seal")
        conn = docstore._TX_CONN.get()
        head_seq, chain = await _head(conn, seals._tbl)
        rows = await conn.fetch(
            f"SELECT a.seq, a.raw FROM {audit._tbl} a WHERE a.seq > $1 AND a.doc->>'at' < $2 "
            f"AND NOT EXISTS (SELECT 1 FROM {seals._tbl} s WHERE s._id = $4 || (a.doc->>'id')) ORDER BY a.seq LIMIT $3",
            max(0, head_seq - LOOKBACK), horizon, batch, _KEY_PREFIX)
        docs = []
        for r in rows:
            entry = docstore._load(r["raw"])
            if not entry.get("id"):
                continue
            d = digest(entry)
            chain = _chain(chain, entry["id"], d)
            docs.append({"_id": entry["id"], "id": entry["id"], "entry_seq": r["seq"], "digest0": d, "digest": d,
                         "chain": chain, "sealed_at": now.isoformat(), **({"late": True} if r["seq"] < head_seq else {})})
        if docs:
            await seals.insert_many(docs)
            sealed = len(docs)
    STATE.update(last_seal_at=now.isoformat(), sealed_last_pass=sealed)
    return sealed


async def verify(db, limit: int = 50000) -> dict:
    """Check the newest `limit` seals: each entry still matches its digest, each seal's chain value follows from
    the one before, and no sealed entry is missing unless maintenance removed it. Reads only."""
    audit, seals = db[docstore.AUDIT_COLLECTION], db[SEALS]
    await docstore.prepare(db, list(GUARDED))
    pool = await db.client._pool.get()
    altered, missing, breaks, checked = [], [], 0, 0
    async with docstore._pooled(pool) as conn:
        rows = await conn.fetch(f"SELECT seq, raw FROM {seals._tbl} ORDER BY seq DESC LIMIT $1", limit + 1)
        rows = list(reversed(rows))
        previous = GENESIS
        if len(rows) > limit:  # the seal just before the window anchors its first link
            previous = docstore._load(rows[0]["raw"])["chain"]
            rows = rows[1:]
        chain_seals = [docstore._load(r["raw"]) for r in rows]
        for i in range(0, len(chain_seals), 1000):
            part = chain_seals[i:i + 1000]
            found = {}
            for r in await conn.fetch(f"SELECT raw FROM {audit._tbl} WHERE doc->>'id' = ANY($1::text[])", [s["id"] for s in part]):
                entry = docstore._load(r["raw"])
                found[entry["id"]] = entry
            for s in part:
                checked += 1
                if _chain(previous, s["id"], s["digest0"]) != s["chain"]:
                    breaks += 1
                previous = s["chain"]
                entry = found.get(s["id"])
                if entry is None:
                    if not s.get("removed"):
                        missing.append(s["id"])
                elif digest(entry) != s["digest"]:
                    altered.append(s["id"])
        unsealed = await conn.fetchval(
            f"SELECT count(*) FROM {audit._tbl} a WHERE a.doc->>'at' < $1 AND NOT EXISTS "
            f"(SELECT 1 FROM {seals._tbl} s WHERE s._id = $2 || (a.doc->>'id'))",
            (datetime.now(timezone.utc) - timedelta(seconds=10 * SEAL_EVERY_S)).isoformat(), _KEY_PREFIX)
    head = chain_seals[-1] if chain_seals else None
    result = {"at": datetime.now(timezone.utc).isoformat(), "checked": checked, "altered": altered[:200],
              "altered_count": len(altered), "missing": missing[:200], "missing_count": len(missing),
              "chain_breaks": breaks, "unsealed_overdue": unsealed,
              "head": {"chain": head["chain"], "entry_seq": head["entry_seq"], "sealed_at": head["sealed_at"]} if head else None,
              "ok": not (altered or missing or breaks)}
    STATE["last_verify"] = result
    return result


async def verify_and_say(db) -> dict:
    """The scheduled check: a problem is an ERROR (system log, and from there the log scans); the head is logged
    so a copy of it exists outside the database."""
    result = await verify(db)
    if not result["ok"]:
        logger.error("AUDIT TRAIL INTEGRITY: %d altered, %d missing, %d chain break(s) in the newest %d sealed entries",
                     result["altered_count"], result["missing_count"], result["chain_breaks"], result["checked"])
    elif result["head"]:
        logger.info("Audit trail verified: %d sealed entries intact; head %s at entry %s",
                    result["checked"], result["head"]["chain"], result["head"]["entry_seq"])
    if result["unsealed_overdue"]:
        logger.warning("Audit trail: %d entries older than %d minutes are not sealed", result["unsealed_overdue"], 10 * SEAL_EVERY_S // 60)
    return result


def start(db, background: set) -> None:
    """The sealing and verifying jobs, tracked like every other (core/job_loop.py)."""
    from core import job_loop

    async def seal_all():
        while await seal(db) >= BATCH:
            pass

    job_loop.start("audit_seal", SEAL_EVERY_S, seal_all, background, logger)
    job_loop.start("audit_verify", VERIFY_EVERY_S, lambda: verify_and_say(db), background, logger)
