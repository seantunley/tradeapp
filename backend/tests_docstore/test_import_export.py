"""The Mongo-export importer never damages live data: preflight, staging, verification, atomic cut-over with a
backup, and refusal of non-local targets without confirmation (PR #3 review, R3-3)."""
import asyncio
import json
import os
import subprocess
import sys
import uuid
from pathlib import Path

import pytest

URL = os.environ.get("DATABASE_URL")
pytestmark = pytest.mark.skipif(not URL, reason="DATABASE_URL not set (run via `npm run test:backend`)")
BACKEND = Path(__file__).resolve().parents[1]


def importer(tmp, name, *args, url=None):
    env = {**os.environ, "DATABASE_URL": url or URL, "DB_NAME": name}
    return subprocess.run([sys.executable, str(BACKEND / "scripts" / "import_mongo_export.py"), "--dir", str(tmp), *args],
                          env=env, capture_output=True, text=True, cwd=str(BACKEND))


def write(tmp, coll, docs):
    (tmp / f"{coll}.json").write_text(json.dumps(docs), encoding="utf-8")


def schemas(prefix):
    from docstore import AsyncIOMotorClient

    async def go():
        client = AsyncIOMotorClient(URL)
        pool = await client._pool.get()
        async with pool.acquire() as c:
            rows = await c.fetch("SELECT schema_name FROM information_schema.schemata WHERE schema_name LIKE $1", prefix + "%")
        await client._pool.close()
        return sorted(r["schema_name"] for r in rows)
    return asyncio.run(go())


def users(name):
    from docstore import AsyncIOMotorClient

    async def go():
        client = AsyncIOMotorClient(URL)
        out = sorted(u["email"] for u in await client[name].users.find({}).to_list(None))
        await client._pool.close()
        return out
    return asyncio.run(go())


def drop(prefix):
    from docstore import AsyncIOMotorClient

    async def go():
        client = AsyncIOMotorClient(URL)
        pool = await client._pool.get()
        async with pool.acquire() as c:
            for s in await c.fetch("SELECT schema_name FROM information_schema.schemata WHERE schema_name LIKE $1", prefix + "%"):
                await c.execute(f'DROP SCHEMA "{s["schema_name"]}" CASCADE')
        await client._pool.close()
    asyncio.run(go())


def test_import_is_staged_verified_and_atomic(tmp_path):
    name = f"imp_{uuid.uuid4().hex[:8]}"
    try:
        write(tmp_path, "users", [{"_id": "u1", "id": "u1", "email": "a@x.co"}])
        first = importer(tmp_path, name)
        assert first.returncode == 0, first.stdout + first.stderr
        assert users(name) == ["a@x.co"]

        write(tmp_path, "users", [{"_id": "u1", "id": "u1", "email": "a@x.co"}, {"_id": "u2", "id": "u2", "email": "b@x.co"}])
        again = importer(tmp_path, name)                      # live has data: needs --replace
        assert again.returncode == 2 and users(name) == ["a@x.co"]

        (tmp_path / "broken.json").write_text("{not json", encoding="utf-8")
        bad = importer(tmp_path, name, "--replace")           # preflight stops it before anything happens
        assert bad.returncode == 5 and users(name) == ["a@x.co"]
        (tmp_path / "broken.json").unlink()

        write(tmp_path, "users", [{"_id": "u1", "id": "u1", "email": "dup@x.co"}, {"_id": "u2", "id": "u2", "email": "dup@x.co"}])
        dup = importer(tmp_path, name, "--replace")           # fails verification in staging: live untouched
        assert dup.returncode == 3 and users(name) == ["a@x.co"]
        assert not [s for s in schemas(name) if "_staging_" in s]   # the failed staging schema was removed

        write(tmp_path, "users", [{"_id": "u1", "id": "u1", "email": "a@x.co"}, {"_id": "u2", "id": "u2", "email": "b@x.co"}])
        ok = importer(tmp_path, name, "--replace")
        assert ok.returncode == 0 and users(name) == ["a@x.co", "b@x.co"]
        assert [s for s in schemas(name) if "_backup_" in s]        # the old data is kept for rollback

        remote = importer(tmp_path, name, "--replace", url=URL.replace("127.0.0.1", "db.example.com"))
        assert remote.returncode == 4 and "Refusing" in remote.stdout
    finally:
        drop(name)