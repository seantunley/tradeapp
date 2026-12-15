"""A consistent application snapshot and a disposable, local-only restore target."""
import contextlib
import hashlib
import json
import os
import re
import secrets
import socket
import subprocess
from pathlib import Path
from urllib.parse import unquote, urlsplit

import psycopg
from psycopg import sql

from core import recovery_check

# PostgreSQL sequences are outside MVCC. Require identical readings around pg_dump.
CATALOG = """
SELECT n.nspname, c.relname, c.relkind::text
FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid=c.relnamespace
WHERE n.nspname IN ('tradeapp','docstore_internal') AND c.relkind IN ('r','S','m','f','p')
ORDER BY 1,2
"""
COLUMNS = """
SELECT n.nspname,c.relname,a.attnum,a.attname,pg_catalog.format_type(a.atttypid,a.atttypmod),
    a.attnotnull,a.attidentity::text,a.attgenerated::text,pg_get_expr(ad.adbin,ad.adrelid)
FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
JOIN pg_attribute a ON a.attrelid=c.oid
LEFT JOIN pg_attrdef ad ON ad.adrelid=c.oid AND ad.adnum=a.attnum
WHERE n.nspname IN ('tradeapp','docstore_internal') AND c.relkind='r' AND a.attnum>0 AND NOT a.attisdropped
ORDER BY 1,2,3
"""
DEFINITIONS = """
SELECT schemaname,tablename,indexname,indexdef FROM pg_indexes WHERE schemaname IN ('tradeapp','docstore_internal')
UNION ALL SELECT n.nspname,c.relname,co.conname,pg_get_constraintdef(co.oid)
FROM pg_constraint co JOIN pg_class c ON co.conrelid=c.oid JOIN pg_namespace n ON c.relnamespace=n.oid
WHERE n.nspname IN ('tradeapp','docstore_internal')
UNION ALL SELECT n.nspname,c.relname,t.tgname,pg_get_triggerdef(t.oid)
FROM pg_trigger t JOIN pg_class c ON t.tgrelid=c.oid JOIN pg_namespace n ON c.relnamespace=n.oid
WHERE n.nspname IN ('tradeapp','docstore_internal') AND NOT t.tgisinternal
"""


def require(condition, reason):
    if not condition:
        raise ValueError(reason)


def execute(args, pg=None):
    # Neither AWS credentials nor media keys are inherited by PostgreSQL.
    env = {"PATH": os.environ["PATH"], "LANG": "C.UTF-8", "PGTZ": "UTC", **(pg or {})}
    subprocess.run(args, stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.PIPE,
                   env=env, check=True, timeout=600)


def source(url):
    parsed = urlsplit(url)
    require(parsed.scheme in {"postgres", "postgresql"} and parsed.username == "tradeapp_backup"
            and parsed.password and parsed.hostname and re.fullmatch(r"ep-[a-z0-9-]+\.[a-z0-9.-]+\.neon\.tech", parsed.hostname)
            and "-pooler." not in parsed.hostname and re.fullmatch(r"/[A-Za-z0-9_]+", parsed.path)
            and parsed.port in (None, 5432), "Expected direct Neon backup login")
    # Ignore URL options entirely, including SSL overrides and libpq service/file parameters.
    return dict(host=parsed.hostname, dbname=parsed.path[1:], user=parsed.username, password=unquote(parsed.password),
                port="5432", sslmode="verify-full", sslrootcert="/etc/ssl/certs/ca-certificates.crt",
                connect_timeout="10", options="-c default_transaction_read_only=on -c timezone=UTC")


def sequences(conn, relations):
    columns = [sql.SQL("SELECT {} AS name,last_value,is_called FROM {}").format(
        sql.Literal(schema + "." + name), sql.Identifier(schema, name)) for schema, name, kind in relations if kind == "S"]
    require(columns, "No counters")
    return {name: [n, used] for name, n, used in conn.execute(sql.SQL(" UNION ALL ").join(columns))}


def fingerprint(conn):
    conn.execute("SET LOCAL search_path TO pg_catalog")
    conn.execute("SET LOCAL TIME ZONE 'UTC'")
    conn.execute("SET LOCAL statement_timeout = '120s'")
    relations = conn.execute(CATALOG).fetchall()
    require(all(kind in ("S", "r") for _, _, kind in relations), "Unsupported relation type")
    tables = {}
    # Send counts and digests over the wire, never the table bodies a second time.
    parts = [sql.SQL("""
        SELECT {},count(*),encode(sha256(convert_to(coalesce(string_agg(h,'' ORDER BY h COLLATE "C"),''),'UTF8')),'hex')
        FROM (SELECT encode(sha256(convert_to(to_jsonb(t)::text,'UTF8')),'hex') AS h FROM {} t) x
        """).format(sql.Literal(schema + "." + name), sql.Identifier(schema, name))
        for schema, name, kind in relations if kind == "r"]
    require(parts, "No tables")
    for table, count, digest in conn.execute(sql.SQL(" UNION ALL ").join(parts)):
        tables[table] = [count, digest]
    require(all("tradeapp." + c in tables for c in recovery_check.COLLECTIONS), "Incomplete application schema")
    defs = sorted(conn.execute(COLUMNS).fetchall()) + sorted(conn.execute(DEFINITIONS).fetchall())
    return {"tables": tables, "sequences": sequences(conn, relations),
            "schema": hashlib.sha256(json.dumps(defs).encode()).hexdigest()}


def dump(params, folder):
    with psycopg.connect(**params, autocommit=True) as conn:
        conn.execute("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY")
        conn.execute("SET LOCAL row_security = off")
        if params["user"] == "tradeapp_backup":
            unsafe = conn.execute("""
                SELECT EXISTS (SELECT FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
                    WHERE n.nspname IN ('tradeapp','docstore_internal') AND
                        ((c.relkind='r' AND has_table_privilege(c.oid,'INSERT,UPDATE,DELETE,TRUNCATE'))
                        OR (c.relkind='S' AND has_sequence_privilege(c.oid,'USAGE,UPDATE'))))
            """).fetchone()[0]
            require(not unsafe, "Writer login refused")
        snapshot = conn.execute("SELECT pg_export_snapshot()").fetchone()[0]
        before = fingerprint(conn)
        env = {"PG" + ("DATABASE" if k == "dbname" else k.upper()): v for k, v in params.items()}
        # Separate table streams let unchanged tables retain block boundaries.
        # Compress individual new blocks only after hashing the canonical dump bytes.
        execute(["pg_dump", "--no-password", "--format=directory", "--compress=0", "--no-owner", "--no-privileges",
                 "--no-publications", "--no-subscriptions", "--no-comments", "--no-security-labels",
                 "--schema=tradeapp", "--schema=docstore_internal", "--snapshot=" + snapshot,
                 "--file=" + str(folder / "database.dump")], env)
        require(before["sequences"] == sequences(conn, conn.execute(CATALOG).fetchall()), "Counters changed, retry")
        conn.rollback()
    return before


@contextlib.contextmanager
def local_server(root: Path):
    # Loopback only, private random credentials and no externally selectable restore target.
    require(re.fullmatch(r"/[a-zA-Z0-9_/.-]+", str(root)) and root.stat().st_mode & 0o077 == 0, "Unsafe socket path")
    data = str(root / "pg")
    admin, user = secrets.token_hex(32), secrets.token_hex(32)
    password = root / "initial"
    password.write_text(admin + "\n", encoding="ascii")
    execute(["initdb", "-D", data, "-U", "postgres", "--encoding=UTF8", "--locale=C.UTF-8",
             "--auth-local=reject", "--auth-host=scram-sha-256", "--pwfile=" + str(password), "--no-sync"])
    password.unlink()
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        port = str(sock.getsockname()[1])
    opts = "-c listen_addresses=127.0.0.1 -c unix_socket_directories='' -c jit=off -p " + port
    execute(["pg_ctl", "-D", data, "-w", "-l", str(root / "pg.log"), "-o", opts, "start"])
    try:
        params = dict(host="127.0.0.1", port=port, user="postgres", password=admin, dbname="postgres", sslmode="disable")
        with psycopg.connect(**params, autocommit=True) as conn:
            conn.execute(sql.SQL("CREATE ROLE rehearsal LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE PASSWORD {}")
                         .format(sql.Literal(user)))
            conn.execute("CREATE DATABASE rehearsal OWNER rehearsal")
        yield dict(params, user="rehearsal", dbname="rehearsal", password=user)
    finally:
        execute(["pg_ctl", "-D", data, "-w", "-m", "fast", "stop"])


def verify(folder, expected, keys):
    with local_server(folder.parent) as params:
        execute(["pg_restore", "--no-password", "--exit-on-error", "--single-transaction", "--no-owner", "--no-acl",
                 "-h", params["host"], "-p", params["port"], "-U", "rehearsal", "-d", "rehearsal",
                 str(folder / "database.dump")], {"PGPASSWORD": params["password"], "PGSSLMODE": "disable"})
        with psycopg.connect(**params) as conn:
            actual = fingerprint(conn)
            require(actual == expected, "Schema, table or sequence mismatch")
            counts = {}
            for collection in recovery_check.COLLECTIONS:
                counts[collection] = actual["tables"]["tradeapp." + collection][0]
                query = sql.SQL("SELECT (CASE WHEN raw_only THEN raw::jsonb ELSE doc END)::text FROM {} ORDER BY seq")
                with (folder / (collection + ".jsonl")).open("x", encoding="utf-8") as target:
                    with conn.cursor(name="export_docs") as rows:
                        rows.execute(query.format(sql.Identifier("tradeapp", collection)))
                        for (doc,) in rows:
                            target.write(doc + "\n")
    require(keys and recovery_check.Check(folder, "objects", keys).verify(counts)["result"] == "verified",
            "Restored media or references failed verification")
