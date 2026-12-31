"""The audit trail is tamper-evident, and append-only against mistakes (#284).

Evident, not preventive: with the deployment as it is, the application's database role owns the audit tables and
holds UPDATE and DELETE on them, so it can change the trail. What this module guarantees is that such a change is
recorded and found. Preventing it needs the separate owner role of #325, under which the application's role holds
only INSERT and SELECT; test_audit_integrity.py checks that, with such a role, a change is refused by the database
itself, maintenance setting or not. Until then `production_gaps()` lists it.

What each layer stops, and what it does not:

1. A database trigger refuses UPDATE, DELETE and TRUNCATE on the audit table and on the seals below. It stops a
   bug, a stray script or an accidental statement. It does not stop a deliberate one: whoever owns the tables can
   drop or disable the trigger, and the application's own database role is that owner unless the deployment gives
   the tables a separate owner (docs/architecture/audit-and-logging.md). `check_guard` therefore reads the actual
   triggers on every verification (the exact tables, events, function body and that each is enabled), and says
   whether the application's role could remove them.

2. Maintenance is the one door for the two changes the trail legitimately needs: redacting values that should
   never have been kept (SEC-03) and deleting entries whose retention has ended (#241). The door is a setting the
   trigger reads, and any session can set it, so the trigger itself keeps the record: every statement it lets
   through adds a row to `tradeapp_audit_bypass` (transaction, table, operation, role, reason), a table with no
   door at all. `maintenance(db, reason)` writes an `audit.maintenance` event carrying its transaction id, its
   reason and a signature. Verification matches the two: a change let through with no event signed for the same
   transaction and the same reason is reported. Once a seal key is in use, a plain (unkeyed) signature, which
   anyone can compute, is accepted only from the sealed history before the key.
   TRUNCATE is refused even in maintenance. The changes themselves go through two narrow functions
   (`tradeapp_audit_remove`, `tradeapp_audit_redact`, SECURITY DEFINER): only inside maintenance, never on the record
   of maintenance, only the fields in REDACTABLE and only by removing values or replacing them with the one marker
   "[REDACTED]" (never adding a key or value, fail-closed), an entry compared as the app reads it (NULs included), and a seal only marked (with this
   maintenance's reason and a current time) and signed again. Under #325 they are owned by the owner role and the
   app's role may only call them, so it needs no UPDATE or DELETE at all. `check_guard` checks each function's exact
   arguments and result, its body, SECURITY DEFINER, its fixed search_path, that it is owned by the audit table's
   owner, that no overload exists and that nobody but the owner and the app's role may call it.

   The maintenance setting is NOT authorization. Any session, the app's role included, can set it, and so can call
   the two functions. What the setting and the functions buy is a narrow, recorded door: a change is limited in what
   it can be, is written to the bypass record, and must match a signed `audit.maintenance` event. Against someone
   holding the app's role on purpose, the proof is the seals signed with AUDIT_SEAL_KEY (held outside the database)
   and the anchor kept outside TradeAPP; verifying both stays mandatory.

3. Seals. A background job gives every entry a seal once it is 30 seconds old: a digest of the entry, chained to
   the seal before it, with a running number. Each seal is signed over everything in it that can change (the
   current digest, the "removed" and "rewritten" marks), so a forged mark or digest is found. A checkpoint row holds
   the newest seal's number and chain value, signed, so seals cut from the end are found; so are seals cut from the
   middle (the chain and the numbers break) and all seals gone (the checkpoint remains, or sealing would have to
   start again, which is logged and marks every entry `overdue`).

   The signatures are keyed with AUDIT_SEAL_KEY (HMAC-SHA256), a secret the server holds and the database does
   not. Without the key they are plain SHA-256: that still finds an accident or a partial edit, but someone who
   can write to the database could recompute everything, and `state()["keyed"]` says so. With the key, forging
   needs the server's secret as well as the database.

   What no check inside the database can find is a rollback of everything at once to an earlier, consistent
   state. For that the newest seal is kept outside it: each server process remembers the highest it has seen and
   compares, the daily verification logs it as `anchor <n>:<chain>` to the hosting console, and
   `verify(db, anchor=...)` checks any anchor saved earlier (a log line, an e-mail) against the chain.

Sealing runs after the fact, not inside each write, on purpose: chaining inside every write would make every
transaction in the system wait its turn on one lock. The cost is a window (about a minute) in which a new entry
is guarded by the trigger but not yet sealed.

An entry committed late by a slow transaction is sealed on a later pass and marked `late`; the chain follows
sealing order, so nothing is reordered. The minute-by-minute pass looks only a little below the newest sealed
entry, to stay cheap; an hourly pass looks at the whole table, so no entry stays unsealed however late it
committed. Verification counts entries that are overdue for a seal, and a trail with any is not reported as
verified."""
from __future__ import annotations

import asyncio
import contextlib
import hashlib
import hmac
import json
import logging
import os
from datetime import datetime, timedelta, timezone
from typing import Optional

import docstore
from core import audit_r2, ops_telemetry

logger = logging.getLogger("audit.integrity")
SEALS = "audit_seals"
CHECKPOINT = "audit_seal_checkpoint"  # one signed row: the newest seal's number and chain value
BYPASS = "tradeapp_audit_bypass"  # written by the trigger itself: every change it let through
GUARDED = (docstore.AUDIT_COLLECTION, SEALS)
SEAL_AFTER_S = 30  # an entry is sealed once it is this old: transactions that wrote it have long committed
SEAL_EVERY_S = 60
RECONCILE_EVERY_S = 3600  # the pass over the whole table, for entries committed too late for the quick pass
VERIFY_EVERY_S = 24 * 3600
OVERDUE_S = 10 * SEAL_EVERY_S  # an entry this old with no seal is overdue
LOOKBACK = 5000  # how far below the newest sealed entry the quick pass looks for a late commit
BATCH = 2000
# verify()'s problem when this hosted server has no seal key: a setting, the same at every check until it is set (#934)
UNSIGNED = "the seals are not signed (AUDIT_SEAL_KEY is not set), so this check cannot rule out a rewrite"
FIRST_COMPARISON = "waiting for first comparison"  # with the independent copy: nothing compared since this server started
GENESIS = "0" * 64
STATE: dict = {"guard": "not installed", "guard_problems": [], "app_role_can_remove_guard": None,
               "privilege_problems": [], "external_anchor": "not configured",
               "app_role_can_change_rows": None, "app_role_can_replace_functions": None, "sealing": "not started",
               "last_seal_at": None, "sealed_last_pass": 0, "waiting_to_age": 0, "last_reconcile_at": None, "last_verify": None}
_SEEN: dict = {}  # per database schema: the highest seal this process has seen (number, chain)
_SAID: set = set()  # problems already logged by the sealer, so a standing one is said once, not every minute
_SETTING = "tradeapp.audit_maintenance"
# A seal's storage key is its entry's id as docstore stores a string key (docstore.values._key).
_KEY_PREFIX = docstore.values._key("")


# ----------------------------------------------------------------------------- keys and signatures

def _keys() -> dict:
    """{key id: key} for the current seal key and every earlier one: AUDIT_SEAL_KEY_PREVIOUS holds them separated by
    commas. Seals are never signed again, so a key stays listed for as long as the trail holds seals made with it.
    Empty when none is set."""
    out = {}
    for name, value in (("AUDIT_SEAL_KEY", os.environ.get("AUDIT_SEAL_KEY")),
                        *(("each key in AUDIT_SEAL_KEY_PREVIOUS", v) for v in os.environ.get("AUDIT_SEAL_KEY_PREVIOUS", "").split(","))):
        value = (value or "").strip()
        if value:
            if len(value) < 32:
                raise RuntimeError(f"{name} must be at least 32 characters")
            out.setdefault(hashlib.sha256(b"tradeapp-audit-seal-key:" + value.encode()).hexdigest()[:12], value.encode())
    return out


def current_kid() -> str:
    """The id of the key new seals are signed with; "" when no key is set (plain digests)."""
    return next(iter(_keys()), "") if (os.environ.get("AUDIT_SEAL_KEY") or "").strip() else ""


def _mac(kid: str, *parts) -> Optional[str]:
    """A signature over `parts` with the key `kid` (plain SHA-256 for ""), or None when that key isn't known here."""
    message = json.dumps(parts, sort_keys=True, separators=(",", ":"), default=str).encode()
    if not kid:
        return hashlib.sha256(message).hexdigest()
    key = _keys().get(kid)
    return None if key is None else hmac.new(key, message, hashlib.sha256).hexdigest()


def _same(a: Optional[str], b: Optional[str]) -> bool:
    return a is not None and b is not None and hmac.compare_digest(a, b)


def digest(entry: dict) -> str:
    """A stable fingerprint of one audit entry (everything but the storage key)."""
    body = {k: v for k, v in entry.items() if k != "_id"}
    return hashlib.sha256(json.dumps(body, sort_keys=True, separators=(",", ":"), default=str).encode()).hexdigest()


def _chain(kid: str, previous: str, entry_id: str, entry_digest: str) -> Optional[str]:
    return _mac(kid, "chain", previous, entry_id, entry_digest)


def _seal_mac(seal: dict) -> Optional[str]:
    """The signature over everything in a seal, including the parts maintenance may change."""
    return _mac(seal.get("kid") or "", "seal", seal["id"], seal.get("entry_seq"), seal.get("n"), seal.get("digest0"),
                seal.get("digest"), seal.get("chain"), seal.get("sealed_at"), bool(seal.get("late")), bool(seal.get("overdue")),
                seal.get("removed"), seal.get("rewritten"))


def _checkpoint_mac(cp: dict) -> Optional[str]:
    return _mac(cp.get("kid") or "", "checkpoint", cp.get("n"), cp.get("entry_seq"), cp.get("chain"), cp.get("unkeyed_through"))


def _maintenance_mac(kid: str, txid: str, reason: str) -> Optional[str]:
    return _mac(kid, "maintenance", str(txid), reason)


def anchor_of(n: int, chain: str) -> str:
    """The newest seal as one short value to keep outside the database and check later (verify(anchor=...))."""
    return f"{n}:{chain}"


def _external_status() -> str:
    status = STATE.get("external_anchor", "not configured")
    if status == "not configured" and audit_r2.configured():
        return FIRST_COMPARISON
    return status


def production_gaps() -> list[str]:
    """What still stands between this trail and one that can be relied on in production. None of these is optional
    hardening there: without the key anyone with database access can recompute the seals, and while the app's own
    role owns the audit tables it can remove their trigger (#325)."""
    gaps = []
    try:
        if not current_kid():
            gaps.append("AUDIT_SEAL_KEY is not set: seals are plain digests that someone with database access could recompute")
    except RuntimeError as e:
        gaps.append(str(e))
    if STATE.get("app_role_can_remove_guard"):
        gaps.append("the application's database role owns the audit tables, so it could remove their append-only trigger (#325)")
    elif STATE.get("app_role_can_change_rows"):
        gaps.append("the application's database role holds UPDATE or DELETE on the audit tables, so by setting the maintenance "
                    "setting it can change them; the change is recorded and fails verification, but is not prevented (#325)")
    elif STATE.get("privilege_problems"):
        gaps.append("the audit grants need attention (#642): " + ", ".join(STATE["privilege_problems"]))
    if STATE.get("guard") != "installed":
        gaps.append("the append-only guard has not passed its catalogue check (#642)")
    external = _external_status()
    if external == "confirmed":
        at = STATE.get("external_anchor_at")
        if not at or datetime.now(timezone.utc) - datetime.fromisoformat(at) > timedelta(hours=36):
            external = "last comparison is stale"
    if external not in ("not configured", "confirmed"):
        gaps.append("independent anchor (#641): " + external)
    # AUDIT_GUARD_REQUIRED is not a gap: the owner chose to warn, not refuse to start (#325, 5 December 2026)
    return gaps


def in_production() -> bool:
    return os.environ.get("APP_ENV", "production").strip().lower() == "production"


def state() -> dict:
    """What the admin health screen shows: the guard, sealing, whether seals are keyed, what production still needs,
    how sealing is scheduled, and the last verification."""
    from core import economy
    gaps = production_gaps()
    health = STATE.copy()
    health.pop("comparisons", None)
    health.pop("confirmed_uploads", None)
    return {**health, "guard_problems": list(STATE.get("guard_problems") or []), "keyed": not any("AUDIT_SEAL_KEY" in g for g in gaps),
            "external_anchor": _external_status(),
            "production_gaps": gaps, "production_ready": not gaps, "in_production": in_production(),
            "seal_every_seconds": SEAL_EVERY_S, "verify_every_seconds": VERIFY_EVERY_S, "economy_mode": economy.enabled()}


# ----------------------------------------------------------------------------- the trigger

_GUARD_BODY = f"""
BEGIN
  IF TG_OP <> 'TRUNCATE' AND coalesce(current_setting('{_SETTING}', true), '') <> '' THEN
    INSERT INTO %(bypass)s (txid, tbl, op, at, usr, reason)
      VALUES (txid_current(), TG_TABLE_NAME, TG_OP, now(), session_user, left(current_setting('{_SETTING}', true), 200))
      ON CONFLICT DO NOTHING;
    IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'The audit trail is append-only: %% on %% refused. Use core.audit_integrity.maintenance().',
    TG_OP, TG_TABLE_NAME USING ERRCODE = '42501';
END """
_BYPASS_GUARD_BODY = """
BEGIN
  RAISE EXCEPTION 'The audit trail is append-only: % on % refused. This record of maintenance can never be changed.',
    TG_OP, TG_TABLE_NAME USING ERRCODE = '42501';
END """
# Retention and redaction go through two narrow functions, not UPDATE or DELETE (owner's decision on #325, 5 December
# 2026). Under the separate owner role they are owned by it and run with its rights (SECURITY DEFINER); the app's role
# may only call them. Each does one thing and checks it: only inside maintenance (so the trigger records it and
# verification matches it to a signed event); never the record of maintenance itself; an entry's identity (what
# happened, who, when, to what) never changes, only the fields that can hold personal details; and a seal may only be
# marked and signed again, never re-chained.
REDACTABLE = ("changes", "document", "details", "summary", "actor_name", "actor_email", "ip", "user_agent", "sec03_scrubbed")
_REMOVE_FN, _REDACT_FN = "tradeapp_audit_remove", "tradeapp_audit_redact"
_ADVANCE_FN = "tradeapp_audit_advance"
_FN_ARGS = {_REMOVE_FN: ("ids text[], seal_raws text[]", "integer"),
            _REDACT_FN: ("entry_id text, new_raw text, seal_raw text", "boolean"),
            _ADVANCE_FN: ("checkpoint_raw text", "void")}
_FN_CONFIG = ["search_path=pg_catalog, pg_temp"]
_FN_BATCH = 1000
_NUL_SQL = r"'(?<!\\)((?:\\\\)*)\\u0000'"  # docstore.values._NUL_ESCAPE: jsonb can't hold an escaped NUL; raw keeps it
# A redaction may keep a value, remove it (null, or the key left out) or replace it with the one marker the trail's
# redaction writes, "[REDACTED]": never write new text into the trail, never add a key (#373 reviews). Python: _masked.
MARKER = "[REDACTED]"


_SOH_SQL = r"'(?<!\\)((?:\\\\)*)\\u0001'"  # a real \u0001 escape (an even run of backslashes before it)


def _parsed(x: str) -> str:
    """SQL: the stored text `x` read as jsonb, losing nothing. jsonb can't hold a NUL, so docstore's `doc` column drops
    it, and two texts differing only by a NUL would look the same there (a NUL slipped into who did it would pass a
    comparison of `doc`). Here only real escapes change, and only two: each U+0001 becomes two U+0001s, then each NUL
    becomes U+0001 followed by "0". Decoded, that is a prefix code, so it is one-to-one: a real NUL, the literal text
    backslash-u0000 and a real U+0001 all stay distinct, and the comparison sees exactly what the app reads from `raw`.
    Every other escape (quotes, backslashes, \\uXXXX) is left as it is, so any valid JSON stays valid. (JSON can
    carry U+0001 and NUL only as these escapes: a raw control character is invalid and the cast refuses it.)"""
    return (rf"regexp_replace(regexp_replace({x}, {_SOH_SQL}, '\1\\u0001\\u0001', 'g'), {_NUL_SQL}, "
            rf"'\1\\u00010', 'g')::jsonb")


def _stored_doc(x: str) -> str:
    """SQL: the `doc` column for stored text `x`, as docstore writes it (NULs dropped)."""
    return rf"regexp_replace({x}, {_NUL_SQL}, '\1', 'g')::jsonb"


def _mark_ok(m: str) -> str:
    """SQL: `m` is a well-formed removed/rewritten mark: exactly {at, reason}, the reason this maintenance was opened
    with, and a time within a day of now (#373 review: the mark's shape and meaning, not only its presence)."""
    # CASE, not AND: SQL doesn't promise to test the type before reading the keys or casting the time
    return (f"(CASE WHEN jsonb_typeof({m}) IS DISTINCT FROM 'object' THEN false "
            f"WHEN (SELECT array_agg(k ORDER BY k) FROM jsonb_object_keys({m}) k) IS DISTINCT FROM ARRAY['at', 'reason'] THEN false "
            f"WHEN {m} ->> 'reason' IS DISTINCT FROM left(current_setting('{_SETTING}', true), 200) THEN false "
            f"WHEN coalesce({m} ->> 'at' !~ '^\\d{{4}}-\\d{{2}}-\\d{{2}}T\\d{{2}}:\\d{{2}}', true) THEN false "
            f"ELSE ({m} ->> 'at')::timestamptz BETWEEN now() - interval '1 day' AND now() + interval '1 day' END)")


_HEX64 = r"'^[0-9a-f]{64}$'"
# Only the sealer's single checkpoint may advance, to the exact newest seal. No direct UPDATE grant.
# The database has no signing secret. The sealer and verifier check the MAC independently of these bounds.
_ADVANCE_BODY = """
DECLARE
  cp jsonb := checkpoint_raw::jsonb;
  tip jsonb;
BEGIN
  SELECT raw::jsonb INTO tip FROM %(seals)s ORDER BY seq DESC LIMIT 1;
  IF tip IS NULL OR (cp ->> '_id') IS DISTINCT FROM 'head'
     OR (cp -> 'n') IS DISTINCT FROM (tip -> 'n')
     OR (cp -> 'entry_seq') IS DISTINCT FROM (tip -> 'entry_seq')
     OR (cp -> 'kid') IS DISTINCT FROM (tip -> 'kid')
     OR (cp -> 'chain') IS DISTINCT FROM (tip -> 'chain')
     OR (cp -> 'at') IS DISTINCT FROM (tip -> 'sealed_at')
     OR NOT coalesce((cp ->> 'n')::bigint > 0, false)
     OR NOT coalesce(cp ->> 'chain' ~ %(hex64)s, false)
     OR NOT coalesce(cp ->> 'mac' ~ %(hex64)s, false) THEN
    RAISE EXCEPTION 'checkpoint must identify the newest seal' USING ERRCODE = '42501';
  END IF;
  INSERT INTO %(checkpoint)s AS old_cp (_id, raw, doc) VALUES ('%(head)s', checkpoint_raw, %(checkpoint_doc)s)
  ON CONFLICT (_id) DO UPDATE SET raw = excluded.raw, doc = excluded.doc
  WHERE (old_cp.doc ->> 'n')::bigint < (cp ->> 'n')::bigint
    AND (coalesce(old_cp.doc ->> 'kid', '') = '' OR coalesce(cp ->> 'kid', '') <> '');
  IF NOT FOUND THEN
    RAISE EXCEPTION 'checkpoint must move forward' USING ERRCODE = '42501';
  END IF;
END """
_REMOVE_BODY = """
DECLARE
  n integer := 0; i integer; ev text; old_seal_raw text; old_seal jsonb; new_seal jsonb;
BEGIN
  IF coalesce(current_setting('%(setting)s', true), '') = '' THEN
    RAISE EXCEPTION 'tradeapp_audit_remove runs only inside audit maintenance' USING ERRCODE = '42501';
  END IF;
  IF coalesce(array_length(ids, 1), 0) = 0 THEN RETURN 0; END IF;
  IF array_length(ids, 1) > %(batch)s OR array_length(ids, 1) <> coalesce(array_length(seal_raws, 1), 0) THEN
    RAISE EXCEPTION 'tradeapp_audit_remove takes at most %(batch)s entries, each with its seal (or null)' USING ERRCODE = '22023';
  END IF;
  FOR i IN 1 .. array_length(ids, 1) LOOP
    SELECT doc ->> 'event' INTO ev FROM %(audit)s WHERE doc ->> 'id' = ids[i] FOR UPDATE;
    IF NOT FOUND THEN CONTINUE; END IF;
    IF ev = 'audit.maintenance' THEN
      RAISE EXCEPTION 'the record of audit maintenance is never removed' USING ERRCODE = '42501';
    END IF;
    SELECT raw INTO old_seal_raw FROM %(seals)s WHERE doc ->> 'id' = ids[i] FOR UPDATE;
    IF FOUND THEN
      IF seal_raws[i] IS NULL THEN
        RAISE EXCEPTION 'entry %% is sealed: its seal must be marked removed', ids[i] USING ERRCODE = '22023';
      END IF;
      old_seal := %(old_seal)s;
      new_seal := %(new_seal_rm)s;
      IF old_seal ? 'removed' OR (old_seal - ARRAY['removed', 'mac']) IS DISTINCT FROM (new_seal - ARRAY['removed', 'mac'])
         OR NOT %(removed_ok)s OR NOT coalesce(new_seal ->> 'mac' ~ %(hex64)s, false) THEN
        RAISE EXCEPTION 'a removed entry''s seal may only be marked removed (at, and this maintenance''s reason) and signed again'
          USING ERRCODE = '42501';
      END IF;
      UPDATE %(seals)s SET raw = seal_raws[i], doc = %(seal_doc_rm)s WHERE doc ->> 'id' = ids[i];
    END IF;
    DELETE FROM %(audit)s WHERE doc ->> 'id' = ids[i];
    n := n + 1;
  END LOOP;
  RETURN n;
END """
_REDACT_BODY = """
DECLARE
  old_raw text; o jsonb; nd jsonb; old_seal_raw text; old_seal jsonb; new_seal jsonb;
  allowed text[] := ARRAY[%(redactable)s];
BEGIN
  IF coalesce(current_setting('%(setting)s', true), '') = '' THEN
    RAISE EXCEPTION 'tradeapp_audit_redact runs only inside audit maintenance' USING ERRCODE = '42501';
  END IF;
  SELECT raw INTO old_raw FROM %(audit)s WHERE doc ->> 'id' = entry_id FOR UPDATE;
  IF NOT FOUND THEN RETURN false; END IF;
  o := %(old_entry)s;
  nd := %(new_entry)s;
  IF o ->> 'event' = 'audit.maintenance' THEN
    RAISE EXCEPTION 'the record of audit maintenance is never rewritten' USING ERRCODE = '42501';
  END IF;
  IF (o - allowed) IS DISTINCT FROM (nd - allowed) THEN
    RAISE EXCEPTION 'redaction may change only %(redactable_text)s: what happened, who, when and to what stay as they are'
      USING ERRCODE = '42501';
  END IF;
  IF nd -> 'sec03_scrubbed' IS DISTINCT FROM o -> 'sec03_scrubbed' AND nd -> 'sec03_scrubbed' IS DISTINCT FROM 'true'::jsonb THEN
    RAISE EXCEPTION 'redaction may only mark an entry scrubbed (true)' USING ERRCODE = '42501';
  END IF;
  -- Every value, at any depth, is kept, removed (null, or its key left out) or replaced by a marker ("[REDACTED]");
  -- nothing is added and no text is written in (#373 review).
  IF EXISTS (
    WITH RECURSIVE w(ov, nv) AS (
      SELECT o -> f, nd -> f FROM unnest(allowed) f WHERE f <> 'sec03_scrubbed' AND nd ? f
      UNION ALL
      SELECT c.ov, c.nv FROM w CROSS JOIN LATERAL (
        SELECT w.ov -> k AS ov, w.nv -> k AS nv
          FROM jsonb_object_keys(CASE WHEN jsonb_typeof(w.nv) = 'object' AND jsonb_typeof(w.ov) = 'object'
                                       AND w.ov IS DISTINCT FROM w.nv THEN w.nv ELSE '{}'::jsonb END) k
        UNION ALL
        SELECT w.ov -> i, w.nv -> i
          FROM generate_series(0, CASE WHEN jsonb_typeof(w.nv) = 'array' AND jsonb_typeof(w.ov) = 'array'
                                        AND w.ov IS DISTINCT FROM w.nv THEN jsonb_array_length(w.nv) - 1 ELSE -1 END) i
      ) c
    )
    -- Fails closed: a value with no old value at its place (a key added, an array grown, a field the entry never had,
    -- even as null or the marker) is refused, and anything the test can't answer (NULL) counts as refused.
    SELECT 1 FROM w WHERE (
      w.ov IS NOT NULL AND (
        w.nv = w.ov
        OR jsonb_typeof(w.nv) = 'null'
        OR (jsonb_typeof(w.nv) = 'string' AND (w.nv #>> '{}') = %(marker)s)
        OR (jsonb_typeof(w.nv) = 'object' AND jsonb_typeof(w.ov) = 'object')
        OR (jsonb_typeof(w.nv) = 'array' AND jsonb_typeof(w.ov) = 'array' AND jsonb_array_length(w.nv) <= jsonb_array_length(w.ov))
      )
    ) IS NOT TRUE
  ) THEN
    RAISE EXCEPTION 'redaction may only remove values or replace them with a marker such as [REDACTED], never write new ones'
      USING ERRCODE = '42501';
  END IF;
  UPDATE %(audit)s SET raw = new_raw, doc = %(entry_doc)s WHERE doc ->> 'id' = entry_id;
  SELECT raw INTO old_seal_raw FROM %(seals)s WHERE doc ->> 'id' = entry_id FOR UPDATE;
  IF FOUND THEN
    IF seal_raw IS NULL THEN
      RAISE EXCEPTION 'entry %% is sealed: its seal must be brought up to date', entry_id USING ERRCODE = '22023';
    END IF;
    old_seal := %(old_seal)s;
    new_seal := %(new_seal_rd)s;
    IF (old_seal - ARRAY['digest', 'rewritten', 'mac']) IS DISTINCT FROM (new_seal - ARRAY['digest', 'rewritten', 'mac'])
       OR NOT %(rewritten_ok)s OR NOT coalesce(new_seal ->> 'digest' ~ %(hex64)s, false)
       OR NOT coalesce(new_seal ->> 'mac' ~ %(hex64)s, false) THEN
      RAISE EXCEPTION 'a rewritten entry''s seal may only take its new digest, be marked rewritten (at, and this maintenance''s reason) and be signed again'
        USING ERRCODE = '42501';
    END IF;
    UPDATE %(seals)s SET raw = seal_raw, doc = %(seal_doc_rd)s WHERE doc ->> 'id' = entry_id;
  END IF;
  RETURN true;
END """
_ROW, _TRUNCATE = 27, 34  # pg_trigger.tgtype: BEFORE ROW UPDATE OR DELETE, and BEFORE STATEMENT TRUNCATE


def _guard_plan(db) -> dict:
    """What must exist: {table name: (qualified table, function name, function body)}."""
    schema = docstore._ident(db._schema)
    bypass = f"{schema}.{BYPASS}"
    body = _GUARD_BODY % {"bypass": bypass}
    plan = {docstore._table_name(name): (db[name]._tbl, "tradeapp_audit_guard", body) for name in GUARDED}
    plan[BYPASS] = (bypass, "tradeapp_audit_bypass_guard", _BYPASS_GUARD_BODY)
    return plan


def _function_plan(db) -> dict:
    """The maintenance and checkpoint functions: {name: (signature, returns, body)}."""
    schema = docstore._ident(db._schema)
    fill = {"setting": _SETTING, "batch": _FN_BATCH, "audit": db[docstore.AUDIT_COLLECTION]._tbl, "seals": db[SEALS]._tbl,
            "checkpoint": db[CHECKPOINT]._tbl, "checkpoint_doc": _stored_doc("checkpoint_raw"), "head": _KEY_PREFIX + "head",
            "redactable": ", ".join(f"'{f}'" for f in REDACTABLE), "redactable_text": ", ".join(REDACTABLE),
            "marker": f"'{MARKER}'", "hex64": _HEX64,
            "old_entry": _parsed("old_raw"), "new_entry": _parsed("new_raw"), "entry_doc": _stored_doc("new_raw"),
            "old_seal": _parsed("old_seal_raw"), "new_seal_rm": _parsed("seal_raws[i]"), "seal_doc_rm": _stored_doc("seal_raws[i]"),
            "new_seal_rd": _parsed("seal_raw"), "seal_doc_rd": _stored_doc("seal_raw"),
            "removed_ok": _mark_ok("(new_seal -> 'removed')"), "rewritten_ok": _mark_ok("(new_seal -> 'rewritten')")}
    return {name: (f"{schema}.{name}({_FN_ARGS[name][0]})", _FN_ARGS[name][1], body % fill)
            for name, body in ((_REMOVE_FN, _REMOVE_BODY), (_REDACT_FN, _REDACT_BODY), (_ADVANCE_FN, _ADVANCE_BODY))}


# Everything about the functions that decides what they do and who may run them (#373 review): one function per
# name (an overload could stand in), its exact arguments and result, SECURITY DEFINER, the fixed search_path, the
# body, an owner that is the audit table's owner (the role trusted with the trail), and who may execute it.
_FUNCTIONS_SQL = (
    "SELECT p.proname, p.prosrc, p.prosecdef, p.proconfig, pg_get_function_identity_arguments(p.oid) AS args, "
    "p.prolang = (SELECT oid FROM pg_language WHERE lanname = 'plpgsql') AND p.pronargdefaults = 0 "
    "AND NOT p.proisstrict AND p.provolatile = 'v' AND NOT p.proretset AND p.prokind = 'f' AS expected_shape, "
    "pg_get_function_result(p.oid) AS returns, pg_get_userbyid(p.proowner) AS owner, "
    "p.proowner = (SELECT c.relowner FROM pg_class c WHERE c.oid = to_regclass($3::text)) AS trusted_owner, "
    "pg_has_role(current_user, p.proowner, 'MEMBER') AS replaceable, "
    "has_function_privilege(current_user, p.oid, 'EXECUTE') AS callable, current_user::text AS me, "
    "EXISTS (SELECT FROM aclexplode(p.proacl) a WHERE a.grantee <> p.proowner AND a.is_grantable) AS can_regrant, "
    "ARRAY(SELECT CASE WHEN a.grantee = 0 THEN 'PUBLIC' ELSE pg_get_userbyid(a.grantee) END "
    "      FROM aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a WHERE a.privilege_type = 'EXECUTE') AS executors "
    "FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace WHERE n.nspname = $1 AND p.proname = ANY($2::text[])")


def _function_problems(plan: dict, functions: list) -> list[str]:
    """What is wrong with the retention and redaction functions as found (rows of _FUNCTIONS_SQL)."""
    app_role = os.environ.get("AUDIT_APP_ROLE", "").strip()
    problems = []
    for name, (_sig, returns, body) in plan.items():
        found = [f for f in functions if f["proname"] == name]
        if not found:
            problems.append(f"no {name} function")
            continue
        if len(found) > 1:
            problems.append(f"{len(found)} functions are named {name}: only the expected one may exist")
        f = next((f for f in found if f["args"] == _FN_ARGS[name][0]), found[0])
        if f["args"] != _FN_ARGS[name][0] or f["returns"] != returns:
            problems.append(f"the {name} function takes or returns something other than expected")
        if not f["expected_shape"] or not f["prosecdef"] or (f["prosrc"] or "").strip() != body.strip():
            problems.append(f"the {name} function is not the expected one")
        if list(f["proconfig"] or []) != _FN_CONFIG:
            problems.append(f"the {name} function does not run with search_path pg_catalog, pg_temp")
        if not f["trusted_owner"]:
            problems.append(f"the {name} function is owned by {f['owner']}, not by the audit table's owner")
        if f["can_regrant"]:
            problems.append(f"a caller can grant other roles access to {name}")
        extra = sorted(set(f["executors"] or []) - {f["owner"], f["me"], *([app_role] if app_role else [])})
        if "PUBLIC" in extra:
            problems.append(f"anyone (PUBLIC) may call {name}")
        if [r for r in extra if r != "PUBLIC"]:
            problems.append(f"roles other than the owner and AUDIT_APP_ROLE may call {name}: "
                            f"{', '.join(r for r in extra if r != 'PUBLIC')}")
        if not f["callable"] or (app_role and app_role not in f["executors"]):
            problems.append(f"this role may not call {name} (grant EXECUTE to the app's role)")
    return problems


async def _permissions(db, conn):
    """Inspect every audit table, including column grants, ownership via SET ROLE and schema powers."""
    tables = [*GUARDED, CHECKPOINT, BYPASS]
    rows = await conn.fetch(
        "SELECT c.relname, c.relowner, pg_has_role(current_user, c.relowner, 'MEMBER') AS owns, "
        "has_table_privilege(c.oid, 'UPDATE,DELETE,TRUNCATE') OR has_any_column_privilege(c.oid, 'UPDATE') AS changes, "
        "has_table_privilege(c.oid, 'TRIGGER,REFERENCES,SELECT WITH GRANT OPTION,INSERT WITH GRANT OPTION') "
        "OR has_any_column_privilege(c.oid, 'REFERENCES,SELECT WITH GRANT OPTION,INSERT WITH GRANT OPTION') AS controls, "
        "has_table_privilege(c.oid, 'SELECT') AND has_table_privilege(c.oid, 'INSERT') AS usable, "
        "has_schema_privilege(n.oid, 'CREATE') OR has_database_privilege(current_database(), 'CREATE') "
        "OR pg_has_role(current_user, n.nspowner, 'MEMBER') AS ddl, "
        "EXISTS (SELECT 1 FROM aclexplode(c.relacl) a WHERE a.privilege_type = 'MAINTAIN' AND "
        "CASE WHEN a.grantee = 0 THEN true ELSE pg_has_role(current_user, a.grantee, 'MEMBER') END) AS maintains "
        "FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace "
        "WHERE n.nspname = $1 AND c.relname = ANY($2::text[]) AND c.relkind = 'r'", db._schema, tables)
    owned = any(r["owns"] for r in rows)
    problems = []
    if len(rows) != len(tables) or len({r["relowner"] for r in rows}) != 1:
        problems.append("the four audit tables need the same owner")
    if any(not r["usable"] for r in rows):
        problems.append("missing SELECT or INSERT")
    if any(r["controls"] or r["maintains"] for r in rows):
        problems.append("excess table or column grants")
    if any(r["ddl"] for r in rows):
        problems.append("schema creation or ownership rights")
    if db._runtime_only:
        from docstore import runtime
        try:
            await runtime.check_role(conn)
        except RuntimeError:
            problems.append("the restricted login or its role memberships changed")
    return owned, any(r["changes"] for r in rows), problems


async def check_guard(db, conn=None) -> list[str]:
    """Read the triggers that are actually there. Returns what is wrong, [] when every guarded table has both
    triggers, enabled, on the right events, running the expected function body. Updates STATE."""
    plan = _guard_plan(db)

    async def read(c):
        rows = await c.fetch(
            "SELECT c.relname, t.tgname, t.tgenabled::text AS enabled, t.tgtype::int AS kind, p.proname, p.prosrc, "
            "t.tgqual IS NULL AND t.tgnargs = 0 AND cardinality(t.tgattr::int2[]) = 0 AND p.pronamespace = n.oid "
            "AND p.proowner = c.relowner AND NOT p.prosecdef AND p.proconfig IS NULL "
            "AND p.prolang = (SELECT oid FROM pg_language WHERE lanname = 'plpgsql') AS trusted "
            "FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid JOIN pg_namespace n ON n.oid = c.relnamespace "
            "JOIN pg_proc p ON p.oid = t.tgfoid WHERE n.nspname = $1 AND NOT t.tgisinternal AND c.relname = ANY($2::text[])",
            db._schema, list(plan))
        permissions = await _permissions(db, c)
        functions = await c.fetch(_FUNCTIONS_SQL, db._schema, list(_FN_ARGS), db[docstore.AUDIT_COLLECTION]._tbl)
        return rows, permissions, functions

    if conn is not None:
        rows, (owned, privileged, grants), functions = await read(conn)
    else:
        pool = await db.client._pool.get()
        async with docstore._pooled(pool) as c:
            rows, (owned, privileged, grants), functions = await read(c)
    problems = []
    for table, (_tbl, fn, body) in plan.items():
        for name, kind, what in ((fn, _ROW, "UPDATE and DELETE"), (fn + "_truncate", _TRUNCATE, "TRUNCATE")):
            found = [r for r in rows if r["relname"] == table and r["tgname"] == name]
            if not found:
                problems.append(f"{table}: no trigger refusing {what}")
            elif found[0]["enabled"] not in ("O", "A"):
                problems.append(f"{table}: the trigger refusing {what} is disabled")
            elif (not found[0]["trusted"] or found[0]["kind"] != kind or found[0]["proname"] != fn
                  or found[0]["prosrc"].strip() != body.strip()):
                problems.append(f"{table}: the trigger refusing {what} is not the expected one")
    problems += _function_problems(_function_plan(db), functions)
    STATE["guard_problems"] = problems
    STATE["app_role_can_remove_guard"] = bool(owned)
    STATE["app_role_can_replace_functions"] = any(f["replaceable"] for f in functions)
    if STATE["app_role_can_replace_functions"]:
        grants.append("the application can replace the maintenance functions")
    STATE["privilege_problems"] = grants
    STATE["app_role_can_change_rows"] = bool(owned or privileged)
    STATE["guard"] = "installed" if not problems else "incomplete: " + "; ".join(problems[:3])
    return problems


async def install_guard(db) -> bool:
    """Create the append-only triggers on the audit table, the seals and the bypass record, wherever the ones in
    place are not exactly the expected ones. One server at a time (a database lock), so two starting together don't
    trip over each other. A failure is logged as an ERROR and shown by health (STATE["guard"]). The server still
    starts, because refusing to serve would turn a permissions problem into an outage, unless
    AUDIT_GUARD_REQUIRED=true: then start-up fails instead of running with the trail unguarded."""
    try:
        for name in (*GUARDED, CHECKPOINT):
            await db[name]._conn_pool()  # the table exists
        if db._runtime_only:
            if (await check_guard(db) or STATE["app_role_can_change_rows"] or STATE["privilege_problems"]):
                raise RuntimeError("Runtime audit guards or grants failed verification. Run the owner migration.")
            return True
        plan = _guard_plan(db)
        schema = docstore._ident(db._schema)
        pool = await db.client._pool.get()
        async with docstore._pooled(pool) as conn:
            async with conn.transaction():
                await conn.execute("SELECT pg_advisory_xact_lock(hashtext($1))", f"tradeapp-audit-guard:{db._schema}")
                await conn.execute(
                    f"CREATE TABLE IF NOT EXISTS {schema}.{BYPASS} (txid bigint NOT NULL, tbl text NOT NULL, op text NOT NULL, "
                    f"at timestamptz NOT NULL, usr text NOT NULL, reason text NOT NULL, PRIMARY KEY (txid, tbl, op))")
                if await check_guard(db, conn):
                    for tbl, fn, body in {v[1]: v for v in plan.values()}.values():
                        await conn.execute(f"CREATE OR REPLACE FUNCTION {schema}.{fn}() RETURNS trigger LANGUAGE plpgsql AS $guard${body}$guard$")
                    for tbl, fn, _body in plan.values():
                        await conn.execute(f"DROP TRIGGER IF EXISTS {fn} ON {tbl}")
                        await conn.execute(f"CREATE TRIGGER {fn} BEFORE UPDATE OR DELETE ON {tbl} FOR EACH ROW EXECUTE FUNCTION {schema}.{fn}()")
                        await conn.execute(f"DROP TRIGGER IF EXISTS {fn}_truncate ON {tbl}")
                        await conn.execute(f"CREATE TRIGGER {fn}_truncate BEFORE TRUNCATE ON {tbl} FOR EACH STATEMENT EXECUTE FUNCTION {schema}.{fn}()")
                    app_role = os.environ.get("AUDIT_APP_ROLE", "").strip()
                    found = await conn.fetch(_FUNCTIONS_SQL, db._schema, list(_FN_ARGS),
                                             db[docstore.AUDIT_COLLECTION]._tbl)
                    for f in found:  # an overload could stand in for the expected function: none may exist
                        if f["args"] != _FN_ARGS[f["proname"]][0]:
                            await conn.execute(f"DROP FUNCTION {schema}.{f['proname']}({f['args']})")
                    for name, (sig, returns, body) in _function_plan(db).items():
                        await conn.execute(f"CREATE OR REPLACE FUNCTION {sig} RETURNS {returns} LANGUAGE plpgsql SECURITY DEFINER "
                                           f"SET search_path = pg_catalog, pg_temp AS $fn${body}$fn$")
                        await conn.execute(f"REVOKE ALL ON FUNCTION {sig} FROM PUBLIC")
                        for f in found:  # owned by the audit table's owner; only the owner and the app's role may call it
                            if f["proname"] == name and f["args"] == _FN_ARGS[name][0]:
                                if not f["trusted_owner"]:
                                    owner = await conn.fetchval("SELECT pg_get_userbyid(relowner) FROM pg_class WHERE oid = to_regclass($1)",
                                                                db[docstore.AUDIT_COLLECTION]._tbl)
                                    await conn.execute(f"ALTER FUNCTION {sig} OWNER TO {docstore._ident(owner)}")
                                for role in set(f["executors"] or []) - {"PUBLIC", f["owner"], f["me"], app_role}:
                                    await conn.execute(f"REVOKE ALL ON FUNCTION {sig} FROM {docstore._ident(role)}")
                        if app_role:  # under #325 this runs as the owner role; the app's role may only call them
                            if any(f["proname"] == name and f["can_regrant"] for f in found):
                                await conn.execute(f"REVOKE GRANT OPTION FOR EXECUTE ON FUNCTION {sig} FROM {docstore._ident(app_role)}")
                            await conn.execute(f"GRANT EXECUTE ON FUNCTION {sig} TO {docstore._ident(app_role)}")
                    problems = await check_guard(db, conn)
                    if problems:
                        raise RuntimeError("the triggers were created but do not check out: " + "; ".join(problems))
    except Exception as e:
        STATE["guard"] = f"failed: {type(e).__name__}"
        if db._runtime_only:
            raise RuntimeError("The restricted runtime requires verified audit guards and grants") from e
        logger.exception("The audit trail's append-only trigger could not be installed: entries can be changed or deleted")
        if os.environ.get("AUDIT_GUARD_REQUIRED", "").strip().lower() in ("1", "true", "yes"):
            raise RuntimeError("AUDIT_GUARD_REQUIRED is set and the audit trail's append-only trigger could not be installed") from e
        return False
    if STATE["app_role_can_remove_guard"]:
        logger.info("Audit trail: the application's database role owns the audit tables, so it could remove their "
                    "append-only trigger. A separate owner role closes that (docs/architecture/audit-and-logging.md).")
    try:
        if not current_kid():
            logger.warning("Audit trail: AUDIT_SEAL_KEY is not set, so seals are plain digests: they find an accident, "
                           "but someone who can write to the database could recompute them")
    except RuntimeError as e:
        logger.error("Audit trail: %s; seals can't be signed until it is fixed", e)
    return True


@contextlib.asynccontextmanager
async def maintenance(db, reason: str):
    """The one door for changing the trail: a transaction in which the trigger lets changes through, and an
    `audit.maintenance` event saying who and why, signed with its transaction id, committed with the change or not
    at all. The trigger records each change it lets through; verification matches those records to these events."""
    import governance
    reason = (reason or "").strip()
    if len(reason) < 5:
        raise ValueError("audit maintenance needs a reason")
    reason = reason[:200]
    kid = current_kid()
    await docstore.prepare(db, list(GUARDED))
    await _functions_in_place(db)
    async with docstore.transaction(db):
        conn = docstore._TX_CONN.get()
        txid = str(await conn.fetchval("SELECT txid_current()"))
        await conn.execute("SELECT set_config($1, $2, true)", _SETTING, reason)
        await governance.record("audit.maintenance", f"Audit trail maintenance: {reason}", entity_type="audit_events", db=db,
                                details={"txid": txid, "reason": reason, "kid": kid, "mac": _maintenance_mac(kid, txid, reason)})
        yield


async def _functions_in_place(db) -> None:
    """Maintenance changes the trail only through the two functions. Where they are missing (a process that never
    ran install_guard: a script, a test harness) install the guard first; where that can't be done (this role may
    not create them, #325) it is logged by install_guard and the change fails here, said, instead of going round them."""
    pool = await db.client._pool.get()
    async with docstore._pooled(pool) as c:
        have = await c.fetchval(
            "SELECT count(*) FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace WHERE n.nspname = $1 AND p.proname = ANY($2::text[])",
            db._schema, [_REMOVE_FN, _REDACT_FN])
    if have < 2:
        await install_guard(db)


def _resigned(seal: dict, changes: dict) -> str:
    """A seal with `changes`, signed again with the key it was sealed with, as the stored text (with its key)."""
    updated = {**seal, **changes}
    mac = _seal_mac(updated)
    if mac is None:
        raise RuntimeError(f"seal {seal['id']} was signed with a key this server doesn't have (kid {seal.get('kid')}); "
                           "add that key to AUDIT_SEAL_KEY_PREVIOUS to change it")
    return docstore.values._dump({**updated, "mac": mac})


async def _door_reason(conn) -> str:
    """The reason this maintenance was opened with: a removed or rewritten mark must carry it (the database checks)."""
    return await conn.fetchval("SELECT current_setting($1, true)", _SETTING) or ""


def _masked(old, new):
    """`new` (a redacted value) as the trail accepts it: at every depth each value kept as it was, removed (None, or
    its key left out) or replaced by MARKER ("[REDACTED]"). Where `new` does anything else (an e-mail address partly
    masked, a JSON text written again, a value cut short with a note, another marker), that whole value becomes
    MARKER: more is hidden, never less, and nothing new is written in. Keys `old` doesn't have are left out."""
    if new is None or new == MARKER or (type(new) is type(old) and new == old):
        return new
    if isinstance(new, dict) and isinstance(old, dict):
        return {k: _masked(old[k], v) for k, v in new.items() if k in old}
    if isinstance(new, list) and isinstance(old, list) and len(new) <= len(old):
        return [_masked(o, n) for o, n in zip(old, new)]
    return MARKER


def _maintenance_conn():
    conn = docstore._TX_CONN.get()
    if conn is None:
        raise RuntimeError("the trail is changed only inside audit_integrity.maintenance()")
    return conn


async def remove_entries(db, flt: dict, reason: str) -> int:
    """Delete the audit entries matching `flt` (retention), leaving their seals marked as removed with the reason,
    so verify can tell a deliberate deletion from a missing entry. Through tradeapp_audit_remove, in maintenance.
    With nothing to delete, maintenance is never opened: the trail records a change only when there is one (#934)."""
    audit = db[docstore.AUDIT_COLLECTION]
    if not await audit.find_one(flt, {"_id": 0, "id": 1}):
        return 0
    async with maintenance(db, reason):
        conn = _maintenance_conn()
        ids = [e["id"] for e in await audit.find(flt, {"_id": 0, "id": 1}).to_list(None) if e.get("id")]
        if not ids:
            return 0
        now = datetime.now(timezone.utc).isoformat()
        door = await _door_reason(conn)
        fn = f"{docstore._ident(db._schema)}.{_REMOVE_FN}"
        done = 0
        for i in range(0, len(ids), _FN_BATCH):
            part = ids[i:i + _FN_BATCH]
            seals = {x["id"]: x for x in await db[SEALS].find({"id": {"$in": part}}).to_list(None)}
            raws = [_resigned(seals[e], {"removed": {"at": now, "reason": door}}) if e in seals else None for e in part]
            done += await conn.fetchval(f"SELECT {fn}($1::text[], $2::text[])", part, raws)
        return done


async def rewrite_entry(db, entry_id: str, fields: dict, reason: str) -> None:
    """Change fields of one entry (redaction) inside an open maintenance() block, and bring its seal up to date.
    Only the fields in REDACTABLE may change (tradeapp_audit_redact refuses anything else), and only by removing
    values or replacing them with a marker (_masked). The seal keeps the original digest for the chain and records
    that the entry was rewritten, with this maintenance's reason. `reason` is kept for callers; the mark carries the
    reason the maintenance was opened with, which the database checks."""
    conn = _maintenance_conn()
    entry = await db[docstore.AUDIT_COLLECTION].find_one({"id": entry_id})
    if entry is None:
        return
    new = {**entry, **{k: (_masked(entry[k], v) if k in REDACTABLE and k != "sec03_scrubbed" else v)
                       for k, v in fields.items() if k in entry or k not in REDACTABLE or k == "sec03_scrubbed"}}
    seal = await db[SEALS].find_one({"id": entry_id})
    seal_raw = None if seal is None else _resigned(seal, {
        "digest": digest(new), "rewritten": {"at": datetime.now(timezone.utc).isoformat(), "reason": await _door_reason(conn)}})
    await conn.fetchval(f"SELECT {docstore._ident(db._schema)}.{_REDACT_FN}($1, $2, $3)", entry_id,
                        docstore.values._dump(new), seal_raw)


# ----------------------------------------------------------------------------- seals

async def _head(conn, seals_tbl: str) -> Optional[dict]:
    raw = await conn.fetchval(f"SELECT raw FROM {seals_tbl} ORDER BY seq DESC LIMIT 1")
    return None if raw is None else docstore._load(raw)


def _checkpoint_problem(head: Optional[dict], cp: Optional[dict]) -> Optional[str]:
    """Why the newest seal and the checkpoint don't agree, or None when they do. Shared by the sealer (which won't
    build on a chain that doesn't check out) and by verification."""
    if head is None and cp is None:
        return None
    if cp is None:
        return "there are seals but the checkpoint is missing"
    mac = _checkpoint_mac(cp)
    if mac is None:
        return "the checkpoint was signed with a key this server doesn't have"
    if not _same(mac, cp.get("mac")):
        return "the checkpoint's signature does not match its contents"
    if head is None:
        return f"the checkpoint records {cp.get('n')} seals but none are left"
    if (head.get("n") or 0) < (cp.get("n") or 0):
        return f"{cp['n'] - (head.get('n') or 0)} seal(s) were removed from the end of the chain"
    if head.get("n") != cp.get("n") or head.get("chain") != cp.get("chain"):
        return "the newest seal is not the one the checkpoint records"
    return None


def _say_once(key: str, message: str, *args) -> None:
    if key not in _SAID:
        _SAID.add(key)
        logger.error(message, *args)


def _seal_scan(audit, seals):
    """The same statement for normal passes, reconciliation and the disposable plan test."""
    return (f"SELECT a.seq, a.raw FROM {audit._tbl} a WHERE a.seq > $1 AND a.doc->>'at' < $2 "
            f"AND NOT EXISTS (SELECT 1 FROM {seals._tbl} s WHERE s._id = $4 || (a.doc->>'id')) ORDER BY a.seq LIMIT $3")


async def seal(db, now: Optional[datetime] = None, batch: int = BATCH, *, reconcile: bool = False) -> int:
    """Seal entries older than SEAL_AFTER_S that have no seal yet. One sealer at a time (a database lock), so two
    servers can't fork the chain. `reconcile` looks at the whole table instead of only just below the newest sealed
    entry. Returns how many were sealed; call again while it returns `batch`.

    It refuses to add to a chain whose newest seal and checkpoint don't agree: sealing over that would bury it. That
    is logged as an ERROR (once), shown in STATE["sealing"], and the entries left unsealed show up as overdue."""
    now = now or datetime.now(timezone.utc)
    horizon = (now - timedelta(seconds=SEAL_AFTER_S)).isoformat()
    overdue_before = (now - timedelta(seconds=OVERDUE_S)).isoformat()
    audit, seals = db[docstore.AUDIT_COLLECTION], db[SEALS]
    kid = current_kid()
    await docstore.prepare(db, list(GUARDED) + [CHECKPOINT])
    sealed = 0
    async with docstore.transaction(db):
        await docstore.lock("audit-seal")
        conn = docstore._TX_CONN.get()
        head = await _head(conn, seals._tbl)
        cp = await db[CHECKPOINT].find_one({"_id": "head"})
        problem = _checkpoint_problem(head, cp)
        if problem is None and cp is not None and (cp.get("kid") or "") and not kid:
            problem = "the chain is signed with a key but AUDIT_SEAL_KEY is not set"
        if problem is None:  # never build on a chain that has lost what this server already saw
            problem = await _contradicts_known(db, conn, head)
        if problem:
            STATE["sealing"] = f"stopped: {problem}"
            _say_once(f"{db._schema}:{problem}", "AUDIT TRAIL: sealing has stopped because %s", problem)
            return 0
        head_seq, head_n, chain = (int(head.get("entry_seq") or 0), int(head["n"]), head["chain"]) if head else (0, 0, GENESIS)
        floor = 0 if reconcile else max(0, head_seq - LOOKBACK)
        rows = await ops_telemetry.database.wait("reconcile" if reconcile else "lookback", conn.fetch(
            _seal_scan(audit, seals), floor, horizon, batch, _KEY_PREFIX))
        docs = []
        for r in rows:
            entry = docstore._load(r["raw"])
            if not entry.get("id"):
                continue
            d = digest(entry)
            chain = _chain(kid, chain, entry["id"], d)
            head_n += 1
            doc = {"_id": entry["id"], "id": entry["id"], "entry_seq": r["seq"], "n": head_n, "digest0": d, "digest": d,
                   "chain": chain, "sealed_at": now.isoformat(), "kid": kid,
                   **({"late": True} if r["seq"] < head_seq else {}),
                   **({"overdue": True} if str(entry.get("at") or "") < overdue_before else {})}
            doc["mac"] = _seal_mac(doc)
            docs.append(doc)
        if docs:
            if head is None and any(d.get("overdue") for d in docs):
                # Right on the day sealing is first switched on over an existing trail. On any other day it means
                # every seal and the checkpoint were removed.
                logger.warning("Audit trail: a new seal chain was started over %d existing entr%s. Expected once, when "
                               "sealing is first deployed; at any other time the earlier seals have been removed.",
                               sum(1 for d in docs if d.get("overdue")), "y" if len(docs) == 1 else "ies")
            unkeyed_through = (cp or {}).get("unkeyed_through")
            if kid and cp is not None and not (cp.get("kid") or ""):
                unkeyed_through = cp.get("n")
                logger.warning("Audit trail: seal key adopted. The first %s seal(s) were made without a key and stay "
                               "plain digests. Expected once, when AUDIT_SEAL_KEY is first set.", unkeyed_through)
            elif kid and cp is not None and cp.get("kid") != kid:
                logger.warning("Audit trail: seals are now signed with a new key (rotation)")
            await seals.insert_many(docs)
            new_cp = {"n": head_n, "entry_seq": docs[-1]["entry_seq"], "chain": chain, "at": now.isoformat(), "kid": kid,
                      "unkeyed_through": unkeyed_through}
            new_cp["mac"] = _checkpoint_mac(new_cp)
            if db._runtime_only:
                await conn.execute(f"SELECT {docstore._ident(db._schema)}.{_ADVANCE_FN}($1::text)",
                                   docstore.values._dump({"_id": "head", **new_cp}))
            else:
                await db[CHECKPOINT].update_one({"_id": "head"}, {"$set": new_cp}, upsert=True)
            # only once this transaction has committed: a rolled-back pass must leave no memory of seals that never were
            docstore.after_commit(lambda n=head_n, c=chain: _remember(db, n, c))
            sealed = len(docs)
        # entries too new to seal yet: the job must come back for them even if nothing else is written (economy mode).
        # Counted only above the same floor as the scan (#926): the quick pass can't seal anything below it, so a count
        # there would only read the whole table each minute. The hourly reconciliation (floor 0) still covers it all.
        STATE["waiting_to_age"] = await conn.fetchval(
            f"SELECT count(*) FROM {audit._tbl} a WHERE a.seq > $3 AND a.doc->>'at' >= $1 AND NOT EXISTS "
            f"(SELECT 1 FROM {seals._tbl} s WHERE s._id = $2 || (a.doc->>'id'))", horizon, _KEY_PREFIX, floor)
    STATE.update(last_seal_at=now.isoformat(), sealed_last_pass=sealed, sealing="running")
    if reconcile:
        STATE["last_reconcile_at"] = now.isoformat()
    return sealed


def _remember(db, n: int, chain: str) -> None:
    """Keep the newest seal this process knows, as evidence held outside the database. It only moves forward. A seal
    with a number already known and a different chain value is a contradiction: the earlier one is kept, because it
    is the evidence, and verification and the sealer both report it."""
    seen = _SEEN.get(db._schema)
    if seen is None or n > seen[0]:
        _SEEN[db._schema] = (n, chain)
    elif n == seen[0] and chain != seen[1]:
        _say_once(f"{db._schema}:contradiction:{n}", "AUDIT TRAIL: seal %s now has a different chain value from the one this "
                  "server saw earlier; the earlier value is kept as evidence", n)


async def _contradicts_known(db, conn, head: Optional[dict]) -> Optional[str]:
    """Does the chain in the database still contain the newest seal this process has seen? None when it does (or
    nothing is known yet)."""
    seen = _SEEN.get(db._schema)
    if seen is None or seen[0] <= 0:
        return None
    n, chain = seen
    if head is None or int(head.get("n") or 0) < n:
        return f"this server has seen seal {n}, and the chain now ends at {int((head or {}).get('n') or 0)}"
    there = head.get("chain") if int(head.get("n") or 0) == n else await conn.fetchval(
        f"SELECT doc->>'chain' FROM {db[SEALS]._tbl} WHERE (doc->>'n')::bigint = $1 LIMIT 1", n)
    return None if there == chain else f"seal {n} no longer has the chain value this server saw"


async def verify(db, limit: Optional[int] = None, *, anchor: Optional[str] = None,
                 stored_anchors: Optional[dict[int, str]] = None, _scheduled=False) -> dict:
    """Check the trail against its seals. Reads only.

    Every seal (or the newest `limit`, which makes the result "incomplete"): its entry still matches its digest, its
    chain value and number follow from the seal before, its signature matches its contents, and its entry is not
    missing unless maintenance removed it. Then: the checkpoint agrees with the newest seal; this process has not
    seen a newer seal than is there now; `anchor`, if given, is still in the chain; every change the trigger let
    through has a signed maintenance event; the triggers are in place; and no entry is overdue for a seal.

    `status` is "failed" (something does not check out), "incomplete" (nothing wrong was found but not everything
    could be checked) or "ok". `ok` is true only for "ok"."""
    audit, seals = db[docstore.AUDIT_COLLECTION], db[SEALS]
    await docstore.prepare(db, list(GUARDED) + [CHECKPOINT])
    pool = await db.client._pool.get()
    kid_now = current_kid()
    known = set(_keys()) | {""}
    altered, missing, forged, breaks, checked, other_key, downgraded = [], [], [], 0, 0, 0, 0
    plain_ok: dict = {}  # entry id -> seal number, for unsigned (pre-key) seals whose link, signature and entry all check out
    failed, incomplete = [], []
    unmatched = dict(stored_anchors or {})
    # Everything is read on one connection inside one REPEATABLE READ transaction: one snapshot of the checkpoint,
    # the seals, the entries, the trigger's record and the maintenance events. The sealer and maintenance can commit
    # while this runs without it ever seeing half of what they did (a seal without its checkpoint, an entry removed
    # but its seal not yet marked), which would read as tampering that never happened.
    async with docstore._pooled(pool) as conn, conn.transaction(isolation="repeatable_read", readonly=True):
        # Capture the immutable observation before the first query fixes the PostgreSQL snapshot.
        # A concurrent seal can commit while this query awaits its result. Keep that newer
        # evidence for the next check, since this snapshot may legitimately predate it.
        seen = _SEEN.get(db._schema)
        raw_cp = await conn.fetchval(f"SELECT raw FROM {db[CHECKPOINT]._tbl} WHERE _id = $1", _KEY_PREFIX + "head")
        cp = docstore._load(raw_cp) if raw_cp is not None else None
        unkeyed_through = int((cp or {}).get("unkeyed_through") or 0) if (cp or {}).get("kid") else None
        total = await conn.fetchval(f"SELECT count(*) FROM {seals._tbl}")
        previous, expected_n, after_seq = GENESIS, 1, 0
        if limit is not None and total > limit:  # the seal just before the window anchors its first link
            edge = await conn.fetchrow(f"SELECT seq, raw FROM {seals._tbl} ORDER BY seq DESC OFFSET $1 LIMIT 1", limit)
            before = docstore._load(edge["raw"])
            previous, expected_n, after_seq = before["chain"], int(before.get("n") or 0) + 1, edge["seq"]
            incomplete.append(f"only the newest {limit} of {total} seals were checked")
        head = by_anchor = at_seen = None
        want_n = int(anchor.split(":", 1)[0]) if anchor and anchor.split(":", 1)[0].isdigit() else None
        while True:
            rows = await conn.fetch(f"SELECT seq, raw FROM {seals._tbl} WHERE seq > $1 ORDER BY seq LIMIT 1000", after_seq)
            if not rows:
                break
            after_seq = rows[-1]["seq"]
            part = [docstore._load(r["raw"]) for r in rows]
            found = {}
            for r in await conn.fetch(f"SELECT raw FROM {audit._tbl} WHERE doc->>'id' = ANY($1::text[])", [s["id"] for s in part]):
                entry = docstore._load(r["raw"])
                found[entry["id"]] = entry
            for s in part:
                checked += 1
                head = s
                kid = s.get("kid") or ""
                if s.get("n") == want_n:
                    by_anchor = s
                if unmatched and s.get("n") in unmatched and unmatched[s["n"]] == s["chain"]:
                    del unmatched[s["n"]]
                if seen is not None and s.get("n") == seen[0]:
                    at_seen = s
                if kid not in known:  # sealed with a key this server doesn't have: its links can't be checked here
                    other_key += 1
                elif s.get("n") != expected_n or not _same(_chain(kid, previous, s["id"], s.get("digest0")), s.get("chain")):
                    breaks += 1
                elif not _same(_seal_mac(s), s.get("mac")):
                    forged.append(s["id"])
                if not kid and unkeyed_through is not None and int(s.get("n") or 0) > unkeyed_through:
                    downgraded += 1  # a plain seal after the key was adopted
                link_ok = kid in known and s.get("n") == expected_n \
                    and _same(_chain(kid, previous, s["id"], s.get("digest0")), s.get("chain")) and _same(_seal_mac(s), s.get("mac"))
                previous, expected_n = s.get("chain"), int(s.get("n") or 0) + 1
                entry = found.get(s["id"])
                if entry is None:
                    if not s.get("removed"):
                        missing.append(s["id"])
                elif digest(entry) != s.get("digest"):
                    altered.append(s["id"])
                elif not kid and link_ok:
                    plain_ok[s["id"]] = int(s.get("n") or 0)
        unsealed = await conn.fetchval(
            f"SELECT count(*) FROM {audit._tbl} a WHERE a.doc->>'at' < $1 AND NOT EXISTS "
            f"(SELECT 1 FROM {seals._tbl} s WHERE s._id = $2 || (a.doc->>'id'))",
            (datetime.now(timezone.utc) - timedelta(seconds=OVERDUE_S)).isoformat(), _KEY_PREFIX)
        guard_problems = await check_guard(db, conn)
        let_through = []
        if await conn.fetchval("SELECT to_regclass($1)", f"{docstore._ident(db._schema)}.{BYPASS}") is not None:
            let_through = await conn.fetch(
                f"SELECT txid::text AS txid, tbl, op, at, usr, reason FROM {docstore._ident(db._schema)}.{BYPASS} ORDER BY at")
        maintenance_events = [docstore._load(r["raw"]) for r in await conn.fetch(
            f"SELECT raw FROM {audit._tbl} WHERE doc->>'event' = 'audit.maintenance'")]
    # Every change the trigger let through must belong to a maintenance event that is signed, for the same
    # transaction, with the same reason the trigger recorded.
    #
    # A signature without the key is a plain digest anyone can compute. So once a key is in use anywhere (set on
    # this server, or recorded on the checkpoint), a plain-signed event is accepted only if it is part of the
    # authenticated history from before the key: its own audit entry sealed by an unsigned seal, numbered no later
    # than the last unsigned seal, whose link, signature and entry all check out above. A plain event written after
    # that (or not yet sealed) is not accepted. With no key in use at all, plain events are all there is; the
    # production gaps say what that is worth.
    key_in_use = bool(kid_now) or bool((cp or {}).get("kid"))
    plain_limit = unkeyed_through if unkeyed_through is not None else (int((head or {}).get("n") or 0) if not (cp or {}).get("kid") else 0)
    signed: dict = {}
    unverifiable_maintenance = 0
    for e in maintenance_events:
        d = e.get("details") or {}
        kid, txid, reason = d.get("kid") or "", str(d.get("txid") or ""), d.get("reason") or ""
        if not txid:
            continue
        if kid and kid not in known:
            unverifiable_maintenance += 1  # signed with a key this server doesn't have: can't be checked here
            continue
        if not kid and key_in_use and not (e.get("id") in plain_ok and plain_ok[e["id"]] <= plain_limit):
            continue
        if _same(_maintenance_mac(kid, txid, reason), d.get("mac")):
            signed.setdefault(txid, set()).add(reason[:200])
    unrecorded = [{"txid": r["txid"], "table": r["tbl"], "op": r["op"], "at": r["at"].isoformat(), "role": r["usr"],
                   "reason": r["reason"]} for r in let_through if r["reason"] not in signed.get(r["txid"], ())]

    if altered:
        failed.append(f"{len(altered)} entr{'y was' if len(altered) == 1 else 'ies were'} changed after sealing")
    if missing:
        failed.append(f"{len(missing)} sealed entr{'y is' if len(missing) == 1 else 'ies are'} missing with no maintenance record")
    if breaks:
        failed.append(f"the chain of seals is broken in {breaks} place(s): a seal was removed, added or reordered")
    if forged:
        failed.append(f"{len(forged)} seal(s) do not match their signature: a digest or a removed/rewritten mark was edited")
    if downgraded:
        failed.append(f"{downgraded} seal(s) are unsigned although a key was already in use")
    checkpoint = _checkpoint_problem(head, cp)
    if checkpoint:
        failed.append(checkpoint)
    rolled_back = bool(unmatched)
    if unmatched:
        failed.append("the chain is missing or contradicts an independently retained audit anchor")
    if seen is not None and seen[0] > 0 and (limit is None or at_seen is not None):
        if at_seen is None or at_seen.get("chain") != seen[1]:
            rolled_back = True
            failed.append(f"this server has seen seal {seen[0]}, and the chain now ends at {(head or {}).get('n') or 0} "
                          "without it: the trail was rolled back or rewritten")
    anchor_result = None
    if anchor:
        if by_anchor is None:
            anchor_result = "not found"
            failed.append("the anchor's seal is not in the chain")
        elif anchor_of(by_anchor["n"], by_anchor["chain"]) != anchor.strip():
            anchor_result = "does not match"
            failed.append("the chain no longer contains the anchored seal: it was rewritten after the anchor was taken")
        else:
            anchor_result = "matches"
    if unrecorded:
        failed.append(f"{len(unrecorded)} change(s) to the trail were let through with no signed maintenance event")
    if guard_problems:
        failed.append("the append-only trigger is not fully in place: " + "; ".join(guard_problems[:3]))
    if unsealed:
        incomplete.append(f"{unsealed} entr{'y is' if unsealed == 1 else 'ies are'} overdue for a seal")
    if other_key:
        incomplete.append(f"{other_key} seal(s) were made with a key this server doesn't have")
    if unverifiable_maintenance:
        incomplete.append(f"{unverifiable_maintenance} maintenance event(s) were signed with a key this server doesn't have")
    gaps = production_gaps()
    if in_production() and not kid_now:
        # in production an unsigned chain proves nothing against someone with database access: never "verified"
        incomplete.append(UNSIGNED)
    elif in_production() and head and not (cp or {}).get("kid"):
        incomplete.append("the first signed checkpoint is still pending")
    if STATE["sealing"].startswith("stopped"):
        incomplete.append("sealing has " + STATE["sealing"])
    status = "failed" if failed else "incomplete" if incomplete else "ok"
    if status == "ok" and head is not None and limit is None:
        _remember(db, int(head["n"]), head["chain"])
    result = {"at": datetime.now(timezone.utc).isoformat(), "status": status, "ok": status == "ok",
              "problems": failed + incomplete, "checked": checked, "seals": total,
              "altered": altered[:200], "altered_count": len(altered), "missing": missing[:200], "missing_count": len(missing),
              "chain_breaks": breaks, "forged": forged[:200], "forged_count": len(forged), "downgraded": downgraded,
              "other_key": other_key, "unsealed_overdue": unsealed, "checkpoint": checkpoint or "matches",
              "rolled_back": rolled_back, "anchor": anchor_result,
              "stored_anchor_mismatches": len(unmatched), "signed_head": bool((cp or {}).get("kid") and (head or {}).get("kid")),
              "unrecorded_maintenance": unrecorded[:200], "unrecorded_maintenance_count": len(unrecorded),
              "guard": STATE["guard"], "keyed": bool(kid_now), "production_gaps": gaps, "production_ready": not gaps,
              "head": {"n": head.get("n"), "chain": head["chain"], "entry_seq": head["entry_seq"], "sealed_at": head["sealed_at"],
                       "anchor": anchor_of(head.get("n"), head["chain"])} if head else None}
    # Only a completed comparison may report success to the wall when R2
    # is configured. A manual local check still returns its own result.
    if not _scheduled and (not audit_r2.configured() or status == "failed"):
        STATE["last_verify"] = result
    return result


async def overdue(db, now: Optional[datetime] = None, days: int = 7) -> int:
    """How many entries from the last `days` are overdue for a seal: the cheap check the log scans run between
    verifications (verification itself counts over the whole trail)."""
    now = now or datetime.now(timezone.utc)
    await docstore.prepare(db, list(GUARDED))
    pool = await db.client._pool.get()
    async with docstore._acquire(pool) as conn:
        return await conn.fetchval(
            f"SELECT count(*) FROM {db[docstore.AUDIT_COLLECTION]._tbl} a WHERE a.doc->>'at' >= $1 AND a.doc->>'at' < $2 AND NOT EXISTS "
            f"(SELECT 1 FROM {db[SEALS]._tbl} s WHERE s._id = $3 || (a.doc->>'id'))",
            (now - timedelta(days=days)).isoformat(), (now - timedelta(seconds=OVERDUE_S)).isoformat(), _KEY_PREFIX)


def wall_evidence() -> dict:
    """Small admin wall projection. Never return raw verification, storage or job records."""
    from core import ops_jobs
    job = ops_jobs.reading("audit_verify")
    active = audit_r2.configured()
    verified = STATE.get("last_verify") or {}
    return {
        "configured": active,
        "running": bool(job.get("in_progress")),
        "job_failed": bool(job.get("last_error")),
        "next_at": job.get("next_run"),
        "checked": verified.get("checked"),
        "signed": verified.get("signed_head"),
        "guarded": STATE.get("guard") == "installed",
        "confirmed_at": STATE.get("external_anchor_at") if active else None,
        "uploads": STATE.get("confirmed_uploads", []) if active else [],
        "comparisons": STATE.get("comparisons", []) if active else [],
    }


async def _scheduled_verify(db, store=None) -> dict:
    """Use a fresh adapter for each pass. A partial configuration must never silently fall back."""
    if store is None and audit_r2.configured():
        store = audit_r2.R2History()
    if store is None:
        return await verify(db)

    from core import audit_anchor
    status = "store unavailable or retention unconfirmed"
    try:
        anchors = await asyncio.to_thread(audit_anchor.snapshot, store)
    except Exception as exc:
        logger.warning("Independent audit anchor read failed (%s)", type(exc).__name__)
        anchors = None
    result = await verify(db, stored_anchors=anchors, _scheduled=True)
    outcome = "read_failed" if not anchors else "incomplete"
    if result["stored_anchor_mismatches"]:
        status = "independent comparison failed"
        outcome = "mismatch"
    elif anchors and result["ok"] and result["signed_head"] and result["keyed"]:
        try:
            await asyncio.to_thread(audit_anchor.publish, store, anchors, result["head"])
        except Exception as exc:
            logger.warning("Independent audit anchor publication failed (%s)", type(exc).__name__)
            outcome = "write_uncertain"
        else:
            status = "confirmed"
            outcome = "published" if result["head"]["n"] > max(anchors) else "matched"
            STATE["external_anchor_at"] = result["at"]
            # Only expose object metadata after the entire chain and read-back agree.
            if isinstance(store, audit_r2.R2History):
                STATE["confirmed_uploads"] = store.uploads
    elif anchors:
        status = "waiting for a fully verified signed head"
        if result["status"] == "failed":
            outcome = "failed"
    comparison = {"at": result["at"], "outcome": outcome, "seal": (result.get("head") or {}).get("n"),
                  "count": len(anchors) if anchors else None}
    STATE["comparisons"] = [comparison, *STATE.get("comparisons", [])[:5]]
    STATE["external_anchor"] = status
    if status != "confirmed" and result["status"] != "failed":
        result.update(status="incomplete", ok=False)
        result["problems"].append("independent audit anchor: " + status)
    gaps = production_gaps()
    result.update(production_gaps=gaps, production_ready=not gaps)
    STATE["last_verify"] = result
    return result


async def verify_and_say(db, *, store=None) -> dict:
    """The scheduled check. A failure is an ERROR and an incomplete check a WARNING (system log, and from there the
    log scans). The newest seal is logged as an anchor, so a copy of it exists outside the database."""
    result = await _scheduled_verify(db, store)
    if result["status"] == "failed":
        logger.error("AUDIT TRAIL INTEGRITY: %s (%d seals checked)", "; ".join(result["problems"]), result["checked"])
    elif result["status"] == "incomplete":
        logger.warning("Audit trail could not be fully verified: %s (%d seals checked)", "; ".join(result["problems"]), result["checked"])
    if result["head"] and result["status"] != "failed":
        # The anchor goes out as its own field: the console masking treats a 64-character digest in a message as a
        # token, and lets through only a value that is exactly an anchor (governance.ConsoleRedaction).
        import governance
        logger.info("Audit trail %s: %d seals checked, %s, sealed up to %s.", "verified" if result["ok"] else "incomplete",
                    result["checked"], "signed with the seal key" if result["signed_head"] else "unsigned checkpoint",
                    result["head"]["sealed_at"], extra={governance.ANCHOR_FIELD: result["head"]["anchor"]})
    if in_production() and result["production_gaps"]:
        logger.warning("Audit trail: not ready for production: %s", "; ".join(result["production_gaps"]))
    return result


def start(db, background: set) -> None:
    """The sealing, reconciling and verifying jobs, tracked like every other (core/job_loop.py)."""
    from core import job_loop

    async def seal_all():
        while await seal(db) >= BATCH:
            pass
        if STATE.get("waiting_to_age"):
            job_loop.note_activity()  # entries written too recently to seal: come back for them in one interval

    async def reconcile_all():
        while await seal(db, reconcile=True) >= BATCH:
            pass

    # Sealing follows writes: in economy mode it sleeps while nothing is written, and runs a minute after something
    # is. The hourly pass and the daily verification are routine: in economy mode they share the wake-up.
    job_loop.start("audit_seal", SEAL_EVERY_S, seal_all, background, logger, schedule="activity")
    job_loop.start("audit_seal_reconcile", RECONCILE_EVERY_S, reconcile_all, background, logger)
    job_loop.start("audit_verify", VERIFY_EVERY_S, lambda: verify_and_say(db), background, logger)
