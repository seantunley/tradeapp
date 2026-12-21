"""Exercise the sign-in transaction boundaries against isolated PostgreSQL (#1255)."""
import asyncio
import os
import uuid

import pytest
from fastapi import HTTPException, Request
from pymongo.errors import DuplicateKeyError

import docstore

URL = os.environ.get("DATABASE_URL")
pytestmark = pytest.mark.skipif(not URL, reason="requires PostgreSQL")


def run(monkeypatch, scenario):
    import governance
    from core import auth, login_guard, mfa, session_family
    from routes import auth as route

    async def isolated():
        client = docstore.AsyncIOMotorClient(URL)
        db = client["t_" + uuid.uuid4().hex[:12]]
        for mod in (route, auth, login_guard, mfa, session_family):
            monkeypatch.setattr(mod, "db", db)
        monkeypatch.setattr(governance, "_db", db)
        monkeypatch.setattr(docstore, "AUDIT_HOOK", governance.change_entries)
        monkeypatch.setattr(login_guard, "_indexed_for", None)
        try:
            await docstore.prepare(db, ("users", "dealerships", "audit_events", "session_families"))
            await scenario(db)
        finally:
            pool = await client._pool.get()
            async with pool.acquire() as conn:
                await conn.execute(f'DROP SCHEMA IF EXISTS "{db._schema}" CASCADE')
            await client._pool.close()

    asyncio.run(isolated())


def test_joined_writes_require_a_transaction_and_preserve_audit_rollback(monkeypatch):
    from core import session_family

    async def scenario(db):
        families = db.session_families
        with pytest.raises(RuntimeError, match="join_transaction"):
            await families.insert_one({"id": "orphan"}, join_transaction=True)
        with pytest.raises(RuntimeError, match="join_transaction"):
            await families.delete_many({}, join_transaction=True)
        await families.insert_one({"_id": "old", "user_id": "u", "deadline": 0})
        before = await db.audit_events.count_documents({})
        with pytest.raises(RuntimeError, match="abort"):
            async with docstore.transaction(db):
                await session_family.begin("f", "u", "s", 3600, ["pwd"], 1)
                assert await families.find_one({"id": "f"})
                assert not await families.find_one({"_id": "old"})
                assert await db.audit_events.count_documents({}) == before + 2
                raise RuntimeError("abort")
        assert await families.find_one({"_id": "old"})
        assert not await families.find_one({"id": "f"})
        assert await db.audit_events.count_documents({}) == before
        # Normal writes still get savepoints, including audit inserts.
        async with docstore.transaction(db):
            await db.audit_events.insert_one({"_id": "a"})
            with pytest.raises(DuplicateKeyError):
                await db.audit_events.insert_one({"_id": "a"})
            await db.audit_events.insert_one({"_id": "b"})
        assert await db.audit_events.find_one({"_id": "b"})

    run(monkeypatch, scenario)


@pytest.mark.parametrize("race", ["none", "signout", "move", "suspend", "reset"])
def test_login_keeps_other_reservations_and_rechecks_locked_rows(monkeypatch, race):
    from core import login_guard, mfa
    from core.auth import end_sessions, hash_password
    from routes import auth

    async def scenario(db):
        email = "one@example.com"
        password = "Example-Only-123"
        await db.users.insert_one({"id": "u", "role": "dealer", "email": email, "active": True,
                                   "password_hash": hash_password(password), "dealership_id": "d",
                                   "referral_code": "CODE", "private_note": "internal"})
        await db.dealerships.insert_one({"id": "d", "active": True})
        pending = await login_guard.reserve(email, "127.0.0.1")
        failed = await login_guard.reserve(email, "127.0.0.1")
        await login_guard.failed(email, "127.0.0.1", None, failed)
        original = mfa.issue_token

        async def racing(*args, **kwargs):
            assert kwargs["password_read"]["id"] == "u"
            if race == "signout":
                await db.users.update_one({"id": "u"}, end_sessions())
            elif race == "move":
                await db.users.update_one({"id": "u"}, {"$set": {"dealership_id": "other"}})
            elif race == "suspend":
                await db.dealerships.update_one({"id": "d"}, {"$set": {"active": False}})
            elif race == "reset":
                await db.users.update_one({"id": "u"}, {"$set": {"password_hash": "changed"}})
            return await original(*args, **kwargs)

        monkeypatch.setattr(mfa, "issue_token", racing)
        req = Request({"type": "http", "headers": [], "client": ("127.0.0.1", 1)})
        call = auth.login(auth.LoginRequest(email=email, password=password), req, startup=True)
        if race == "none":
            result = await call
            assert result["token"] and result["user"]["id"] == "u"
            assert not {"password_hash", "private_note"} & result["user"].keys()
        else:
            with pytest.raises(HTTPException) as exc:
                await call
            assert exc.value.status_code == (409 if race == "move" else 401)
        remaining = {r["id"] for r in await db.login_failures.find({}).to_list(None)}
        assert remaining == ({pending} if race == "none" else {pending, failed})
        assert await db.session_families.count_documents({}) == int(race == "none")
        assert await db.audit_events.count_documents({"event": "auth.login"}) == int(race == "none")

    run(monkeypatch, scenario)


def test_mfa_releases_own_attempt_without_clearing_failures(monkeypatch):
    from core import auth as security, login_guard, mfa
    from routes import auth

    async def scenario(db):
        monkeypatch.setattr(security, "MFA_TEST_OFF", False)
        monkeypatch.setattr(mfa, "_indexed_for", None)
        email = "admin@example.com"
        password = "Example-Only-123"
        await db.users.insert_one({"id": "a", "role": "admin", "email": email,
                                   "password_hash": security.hash_password(password)})
        failed = await login_guard.reserve(email, "127.0.0.1")
        await login_guard.failed(email, "127.0.0.1", None, failed)
        req = Request({"type": "http", "headers": [], "client": ("127.0.0.1", 1)})
        result = await auth.login(auth.LoginRequest(email=email, password=password), req, startup=True)
        assert result["mfa_required"] and result["ticket"] and "token" not in result
        assert [r["id"] for r in await db.login_failures.find({}).to_list(None)] == [failed]
        assert await db.session_families.count_documents({}) == 0

    run(monkeypatch, scenario)


def test_concurrent_admissions_respect_account_limit(monkeypatch):
    from core import login_guard

    async def scenario(db):
        results = await asyncio.gather(*(login_guard.reserve("one@example.com", f"192.0.2.{i}")
                                         for i in range(8)), return_exceptions=True)
        assert sum(isinstance(r, str) for r in results) == login_guard.MAX_PER_EMAIL
        assert sum(isinstance(r, HTTPException) and r.status_code == 429 for r in results) == 8 - login_guard.MAX_PER_EMAIL
        assert await db.login_failures.count_documents({}) == login_guard.MAX_PER_EMAIL

    run(monkeypatch, scenario)


def test_account_snapshot_is_fresh_and_projected(monkeypatch):
    from core.auth import account_with_home

    async def scenario(db):
        await db.users.insert_one({"id": "u", "email": "user@example.org", "role": "dealer",
                                   "dealership_id": "D", "profile_pic": "large", "cover_photo": "large"})
        await db.dealerships.insert_one({"id": "D", "active": True, "private": "secret", "name": "Home"})
        user, status = await account_with_home({"email": "user@example.org"})
        assert user["id"] == "u" and not {"_id", "profile_pic", "cover_photo"}.intersection(user)
        assert status == {"active": True}
        await db.dealerships.update_one({"id": "D"}, {"$set": {"active": False}})
        _, profile = await account_with_home({"id": "u"}, profile=True)
        assert profile == {"id": "D", "name": "Home", "active": False}
        await db.users.update_one({"id": "u"}, {"$set": {"dealership_id": "missing"}})
        assert (await account_with_home({"id": "u"}))[1] is None
        assert await account_with_home({"id": "gone"}) == (None, None)

    run(monkeypatch, scenario)


def test_shared_family_snapshot_checks_owner_expiry_and_revocation(monkeypatch):
    from core import auth, session_family
    from types import SimpleNamespace

    async def scenario(db):
        monkeypatch.setattr(session_family, "scale_store", SimpleNamespace(enabled=lambda: True))
        monkeypatch.setattr(session_family, "_now", lambda: 10)
        await db.users.insert_one({"id": "u", "role": "dealer", "dealership_id": "D"})
        await db.dealerships.insert_one({"id": "D", "active": True})
        await db.session_families.insert_one({"id": "f", "user_id": "u", "deadline": 20})
        claims = {"sub": "u", "sv": 0, "fid": "f"}

        async def unexpected(*args, **kwargs):
            raise AssertionError("Separate family read")

        with monkeypatch.context() as joined:
            joined.setattr(db.session_families, "find_one", unexpected)
            assert (await auth._user_for_claims(claims, None, False))["id"] == "u"
            for change in ({"user_id": "other"}, {"user_id": "u", "deadline": 9},
                           {"deadline": 20, "revoked_at": 8}):
                await db.session_families.update_one({"id": "f"}, {"$set": change})
                for write in (False, True):
                    with pytest.raises(HTTPException) as err:
                        await auth._user_for_claims(claims, None, write)
                    assert err.value.status_code == 401
        with pytest.raises(HTTPException) as err:
            await auth._user_for_claims({**claims, "fid": "absent"}, None, False)
        assert err.value.status_code == 401

    run(monkeypatch, scenario)
