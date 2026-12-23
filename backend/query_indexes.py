"""Query indexes: what keeps lists and reports fast as the tables grow.

The GIN index every table has already answers equality look-ups (by id, dealership, status, ...). Sorting by a
date or name, filtering on a date range, and looking up a long list of ids (#933) need a B-tree on that field;
QUERY_INDEXES lists those fields (taken from the app's actual sorts, ranges and long lists). Each listed field gets:
  - a B-tree on the field's string value, exactly docstore's sort, range and list expression (docstore.query.string_key),
  - a small partial index on the rows where the field is not a string, so docstore's check "is every candidate a
    string here?" (which decides whether the index order is Mongo's order) reads an index, not the table.
Each listed table also gets a partial index on NUL-bearing rows, for the same check.

Built with CREATE INDEX CONCURRENTLY (writes continue), in the background after start-up, by one instance at a
time (advisory lock), and only the ones missing: once built, start-up costs a single catalogue query. An index
left invalid by an interrupted build is dropped and rebuilt. They only add speed: a failure is logged and every
query still returns the same results, just slower.
"""
import logging

from docstore import LIGHT, _ident, _table_name
from docstore.query import NUL_ROWS, not_string, string_key

logger = logging.getLogger(__name__)

# The page and its legacy check share these exact expressions with the indexes (#856).
HISTORY_AGENT = string_key("agent_user_id")
HISTORY_ORDER = f"{string_key('created_at')} DESC NULLS LAST, {string_key('id')} DESC NULLS LAST, seq ASC"
HISTORY_LEGACY = f"({not_string('created_at')} OR {not_string('id')} OR {NUL_ROWS})"

# The cars that can still be sold. Give cover reads these, never every car ever loaded (#1444, core/cover_browse.py).
OPEN_CARS = "doc->>'status' IN ('pending','priced') AND doc #>> '{deal,done}' IS NULL"

# A BSON date held as Extended JSON, to the whole second. The Security NOC reads its 15 minutes by this (#1465).
DATE_SECOND = """(left(doc->'at'->>'$date', 19) COLLATE "C")"""

QUERY_INDEXES = {
    "helpdesk_tickets": ["created_at", "updated_at", "visible_at", "due_at"],
    "recon_costs": ["as_of"],
    "recon_research": ["submitted_at"],
    "submissions": ["created_at", "priced_at", "dealer_id", "dealership_id"],
    "users": ["created_at", "id", "dealership_id"],
    "dealerships": ["name", "created_at", "id", "province"],
    "dealer_groups": ["id"],
    "access_requests": ["id"],
    "cover_offers": ["created_at", "submission_id"],  # submission_id: every car list reads its cars' covers (#933)
    "cover_declines": ["declined_at"],
    "saved_cars": ["user_id"],  # one agent's saved cars (#687)
    "session_families": ["user_id"],  # one person's sign-ins: old ones are pruned at the next (#714)
    "billing_charges": ["at"],  # the sync loop reads the oldest pending charges first (billing PR 1)
    "report_orders": ["ordered_at", "delivered_at"],
    "vin_report_orders": ["ordered_at", "completed_at"],
    "public_submissions": ["created_at", "deleted_at"],
    "reward_redemptions": ["requested_at"],
    "reward_ledger": ["at", "user_id"],
    "submission_drafts": ["updated_at"],
    "partner_api_clients": ["created_at"],
    "partner_api_calls": ["started_at"],
    "password_resets": ["created_at"],
    "push_tokens": ["updated_at"],
    "audit_events": ["at"],  # the log scans and the audit screen read date windows (#293)
    "system_logs": ["at"],
    "scan_events": ["at"],
    "market_listings": ["first_seen_at", "last_seen_at"],  # trends over time; retention (#345)
    "market_searches": ["checked_at"],  # the re-check's least-recently-checked page (#345)
    "market_snapshots": ["observed_at"],  # point reads use _id, retention uses this timestamp
    "notification_deliveries": ["created_at", "purge_at"],  # #866: the delivery log's keyset page and its daily purge
    "notify_outbox": ["next_at"],  # the due-work read sorts by next_at (#866)
    "security_events": [],  # only the Security NOC's window, below
}

# Read from the light copy only (docstore.LIGHT, #1459). Opening a car by its id was a pass over every car.
LIGHT_INDEXES = {"submissions": ["id"]}


def _light_specs(coll: str, base: str, specs: list[tuple[str, str]]) -> list[tuple[str, str]]:
    """The same indexes on the light copy, which is what list reads now search and sort by, plus its own GIN index and
    LIGHT_INDEXES. Those on `doc` stay for a build from before the copy; a later PR removes them (#1103)."""
    twins = [(name.replace("__", "__l_", 1), sql.replace("doc", "light"))
             for name, sql in specs if not name.endswith(("__nul", "__st_nul"))]  # those two read `raw`
    return [*twins,
            (f"{base}__light", "CREATE INDEX CONCURRENTLY IF NOT EXISTS {name} ON {tbl} USING gin (light jsonb_path_ops)"),
            # The expression handwritten queries look a car's id up by, as submissions.uniq_id has it on `doc`.
            (f"{base}__l_id_text", "CREATE INDEX CONCURRENTLY IF NOT EXISTS {name} ON {tbl} "
                                   "((light #>> '{{id}}')) WHERE jsonb_typeof(light #> '{{id}}') = 'string'"),
            (f"{base}__l_open", "CREATE INDEX CONCURRENTLY IF NOT EXISTS {name} ON {tbl} (seq) WHERE "
                                + OPEN_CARS.replace("doc", "light").replace("{", "{{").replace("}", "}}"))]


def _field_specs(base: str, f: str) -> list[tuple[str, str]]:
    short = f[:30]
    return [
        (f"{base}__s_{short}", f"CREATE INDEX CONCURRENTLY IF NOT EXISTS {{name}} ON {{tbl}} ({string_key(f)} ASC NULLS FIRST)"),
        (f"{base}__o_{short}", f"CREATE INDEX CONCURRENTLY IF NOT EXISTS {{name}} ON {{tbl}} (seq) WHERE {not_string(f)}"),
        (f"{base}__st_{short}", f"CREATE STATISTICS IF NOT EXISTS {{qname}} ON (jsonb_typeof(doc -> '{f}')) FROM {{tbl}}"),
    ]


def index_specs(coll: str, fields: list[str]) -> list[tuple[str, str]]:
    """(name, CREATE statement with {tbl} for the table) for one collection: indexes, plus expression statistics
    that tell the planner how rare non-string and NUL rows are (without them it guesses "many" and reads the
    whole table instead of the small partial index)."""
    base = _table_name(coll)[:24]
    if coll == "security_events":  # read by its own SQL, so docstore's helper indexes would only slow the writes
        return [(f"{base}__at_second", f"CREATE INDEX CONCURRENTLY IF NOT EXISTS {{name}} ON {{tbl}} ({DATE_SECOND} ASC NULLS FIRST)")]
    nul_expr = NUL_ROWS.rsplit(" > ", 1)[0]
    specs = [(f"{base}__nul", f"CREATE INDEX CONCURRENTLY IF NOT EXISTS {{name}} ON {{tbl}} (seq) WHERE {NUL_ROWS}"),
             (f"{base}__st_nul", f"CREATE STATISTICS IF NOT EXISTS {{qname}} ON ({nul_expr}) FROM {{tbl}}")]
    for f in fields:
        specs += _field_specs(base, f)
    if coll == "recon_costs":
        by_dealer = f"{string_key('dealership_id')}, {string_key('kind')}"
        recent = f"{string_key('as_of')} DESC NULLS LAST"
        specs += [
            (f"{base}__pricing", f"CREATE INDEX CONCURRENTLY IF NOT EXISTS {{name}} ON {{tbl}} "
                                  f"({by_dealer}, {string_key('operation')}, {recent})"),
            (f"{base}__results", f"CREATE INDEX CONCURRENTLY IF NOT EXISTS {{name}} ON {{tbl}} ({by_dealer}, {recent})"),
            (f"{base}__province_body", f"CREATE INDEX CONCURRENTLY IF NOT EXISTS {{name}} ON {{tbl}} "
                                       f"({string_key('kind')}, {string_key('province')}, {string_key('body_key')}, {recent})"),
        ]
    if coll == "recon_research":
        specs.append((f"{base}__queue", f"CREATE INDEX CONCURRENTLY IF NOT EXISTS {{name}} ON {{tbl}} "
                                        f"({string_key('status')}, {string_key('submitted_at')} ASC NULLS FIRST)"))
    if coll == "submissions":
        date_key = """(coalesce(nullif(doc->>'created_at',''), doc->>'submitted_at') COLLATE "C")"""
        specs += [
            (f"{base}__regional_period", f"CREATE INDEX CONCURRENTLY IF NOT EXISTS {{name}} ON {{tbl}} ({date_key})"),
            (f"{base}__regional_dealer_period", f"CREATE INDEX CONCURRENTLY IF NOT EXISTS {{name}} ON {{tbl}} ({string_key('dealership_id')}, {date_key})"),
        ]
    if coll == "dealerships":
        specs.append((f"{base}__directory", f"""CREATE INDEX CONCURRENTLY IF NOT EXISTS {{name}} ON {{tbl}}
                      (lower(coalesce(doc->>'name','')), {string_key('id')})"""))
    if coll == "users":
        specs.append((f"{base}__account_email", """CREATE INDEX CONCURRENTLY IF NOT EXISTS {name} ON {tbl}
                      (lower(doc->>'email'))"""))
    if coll == "access_requests":
        specs.append((f"{base}__pending", f"""CREATE INDEX CONCURRENTLY IF NOT EXISTS {{name}} ON {{tbl}}
                      ((coalesce(doc->>'created_at','') COLLATE "C") DESC, {string_key('id')} DESC)"""))
    if coll == "cover_offers":
        # The usual page reads in index order. The small partial index answers "can this agent use that order?"
        specs += [
            ("cover_offers__agent_history", f"CREATE INDEX CONCURRENTLY IF NOT EXISTS {{name}} ON {{tbl}} "
                                            f"({HISTORY_AGENT}, {HISTORY_ORDER})"),
            ("cover_offers__agent_legacy", f"CREATE INDEX CONCURRENTLY IF NOT EXISTS {{name}} ON {{tbl}} "
                                           f"({HISTORY_AGENT}) WHERE {HISTORY_LEGACY}"),
        ]
    if coll in LIGHT:
        only_light = [spec for f in LIGHT_INDEXES.get(coll, ()) for spec in _field_specs(base, f)]
        specs += _light_specs(coll, base, specs + only_light)
    return specs


async def missing_query_indexes(db) -> list[str]:
    """Read-only cutover diagnostic. Check validity and owning table, without rebuilding anything."""
    expected = {(_table_name(coll), name, sql.startswith("CREATE STATISTICS"))
                for coll, fields in QUERY_INDEXES.items() for name, sql in index_specs(coll, fields)}
    pool = await db.client._pool.get()
    async with pool.acquire() as conn:
        rows = await conn.fetch(
            "SELECT t.relname AS tbl, c.relname AS obj, false AS stats FROM pg_index i "
            "JOIN pg_class c ON c.oid = i.indexrelid JOIN pg_class t ON t.oid = i.indrelid "
            "JOIN pg_namespace n ON n.oid = t.relnamespace WHERE n.nspname = $1 AND i.indisvalid AND i.indisready "
            "UNION ALL SELECT t.relname, s.stxname, true FROM pg_statistic_ext s "
            "JOIN pg_class t ON t.oid = s.stxrelid JOIN pg_namespace n ON n.oid = t.relnamespace "
            "WHERE n.nspname = $1 AND s.stxnamespace = n.oid", db._schema)
    present = {(row["tbl"], row["obj"], row["stats"]) for row in rows}
    return sorted(name for _, name, _ in expected - present)


async def _definitions(conn, schema: str, names: list[str]) -> dict[str, str]:
    """What each named index or statistics object is built on, without its name or table, as Postgres writes it."""
    rows = await conn.fetch(
        "SELECT c.relname AS name, pg_get_indexdef(c.oid) AS def, false AS stats FROM pg_class c "
        "JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = $1 AND c.relkind = 'i' AND c.relname = ANY($2) "
        "UNION ALL SELECT s.stxname, pg_get_statisticsobjdef(s.oid), true FROM pg_statistic_ext s "
        "JOIN pg_namespace n ON n.oid = s.stxnamespace WHERE n.nspname = $1 AND s.stxname = ANY($2)", schema, names)
    return {r["name"]: (r["def"].split(" ON ", 1)[1].rsplit(" FROM ", 1)[0] if r["stats"]
                        else r["def"].split(" USING ", 1)[1]) for r in rows}


async def changed_query_indexes(db) -> list[str]:
    """Owner job only: required objects present under their name but built differently from the code (#1103), so an
    old definition is never recorded as prepared. Postgres writes both sides: the expected ones are built on empty
    copies of their tables in one transaction that is rolled back, so its rewriting (keywords, casts, NOT IN) can't
    differ. One statement per table and one read per side: the job may run far from the database."""
    schema = _ident(db._schema)
    specs = [(coll, name, sql) for coll, fields in QUERY_INDEXES.items() for name, sql in index_specs(coll, fields)]
    pool = await db.client._pool.get()
    async with pool.acquire() as conn:
        found = await _definitions(conn, db._schema, [name for _, name, _ in specs])  # missing ones: not compared
        tx = conn.transaction()
        await tx.start()
        try:
            for i, coll in enumerate(dict.fromkeys(c for c, _, _ in specs)):
                twin = f"{schema}._expected_{i}"
                await conn.execute(";\n".join([f"CREATE TABLE {twin} (LIKE {db[coll]._tbl})"] + [
                    sql.replace(" CONCURRENTLY", "").format(name=_ident("_e_" + name), qname=f"{schema}.{_ident('_e_' + name)}",
                                                            tbl=twin)
                    for c, name, sql in specs if c == coll and name in found]))
            expected = await _definitions(conn, db._schema, ["_e_" + name for name in found])
        finally:
            await tx.rollback()
    return [name for name in found if found[name] != expected.get("_e_" + name)]


async def ensure_query_indexes(db, only: set[str] | None = None) -> list[str]:
    """Build the missing query indexes; returns the names built."""
    if db._runtime_only:
        return []  # the migration job owns all DDL
    wanted = [(coll, name, sql) for coll, fields in QUERY_INDEXES.items() if only is None or coll in only
              for name, sql in index_specs(coll, fields)]
    pool = None
    for coll in dict.fromkeys(c for c, _, _ in wanted):
        pool = await db[coll]._conn_pool()  # creates the table if this database has never used it
    if pool is None:
        return []
    built: list[str] = []
    lock = f"query_indexes:{db._schema}"
    async with pool.acquire() as conn:
        # Concurrent builds on large tables outlast a request's limits (#105); reset when the connection is released.
        await conn.execute("SET statement_timeout = 0; SET lock_timeout = 0")
        if not await conn.fetchval("SELECT pg_try_advisory_lock(hashtext($1))", lock):
            logger.info("Query indexes: another instance is building them")
            return built
        try:
            state = {r["relname"]: r["indisvalid"] for r in await conn.fetch(
                "SELECT c.relname, i.indisvalid FROM pg_index i JOIN pg_class c ON c.oid = i.indexrelid "
                "JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = $1", db._schema)}
            state.update({r["stxname"]: True for r in await conn.fetch(
                "SELECT s.stxname FROM pg_statistic_ext s JOIN pg_namespace n ON n.oid = s.stxnamespace "
                "WHERE n.nspname = $1", db._schema)})
            # Keep literal substring search available on installations without pg_trgm.
            if await conn.fetchval("SELECT EXISTS (SELECT 1 FROM pg_extension WHERE extname='pg_trgm')"):
                for coll in ("dealerships", "dealer_groups"):
                    if only is None or coll in only:
                        wanted.append((coll, _table_name(coll)[:24] + "__name_trgm",
                                       "CREATE INDEX CONCURRENTLY IF NOT EXISTS {name} ON {tbl} "
                                       "USING gin (lower(doc->>'name') gin_trgm_ops)"))
            changed = set()
            for coll, name, sql in wanted:
                if state.get(name):
                    continue
                try:
                    if name in state:  # invalid: an earlier concurrent build was interrupted
                        await conn.execute(f"DROP INDEX CONCURRENTLY IF EXISTS {_ident(db._schema)}.{_ident(name)}")
                    await conn.execute(sql.format(name=_ident(name), qname=f"{_ident(db._schema)}.{_ident(name)}", tbl=db[coll]._tbl))
                    built.append(name)
                    changed.add(coll)
                except Exception as e:
                    logger.error("Query index %s on %s not built (results unchanged, only slower): %s", name, coll, e)
            for coll in changed:  # fill the new statistics now rather than at the next autovacuum
                await conn.execute(f"ANALYZE {db[coll]._tbl}")
        finally:
            await conn.execute("SELECT pg_advisory_unlock(hashtext($1))", lock)
    if built:
        logger.info("Query indexes built: %s", ", ".join(built))
    return built
