"""A cache may refuse a replay, never grant a sign-in. Exercise the real database and verifier."""
import asyncio
import os
import uuid
from unittest.mock import AsyncMock

import pytest
from fastapi import HTTPException

from test_api_core import URL, auth, run
from test_passkeys_mfa import Authenticator, _setup

pytestmark = pytest.mark.skipif(not URL, reason="Requires disposable PostgreSQL")


async def _enrol(api, tokens):
    device = Authenticator()
    h = auth(tokens["a"])
    opts = (await api.post("/api/auth/passkeys/register/options", headers=h)).json()
    response = await api.post("/api/auth/passkeys/register/verify", headers=h, json={
        "challenge_id": opts["challenge_id"], "credential": device.register(opts["options"])})
    assert response.status_code == 200
    return device


def test_consumption_checks_kind_deadline_and_rollback(monkeypatch):
    async def scenario(api, tokens, db):
        from core import mfa, passkeys

        enrol = await mfa.new_challenge("passkey_register", 180, owner="another-session")
        old = await mfa.new_challenge("passkey_signin", -1)
        for token in (enrol, old):
            assert await passkeys._take_signin(token, False) is None
        assert await mfa.take_challenge(enrol, "passkey_register")
        token = await mfa.new_challenge("passkey_signin", 180)
        with monkeypatch.context() as patch:
            patch.setattr(db.auth_challenges, "_record", AsyncMock(side_effect=RuntimeError("audit unavailable")))
            with pytest.raises(RuntimeError, match="audit unavailable"):
                await passkeys._take_signin(token, False)
        assert await passkeys._take_signin(token, False)
        assert await passkeys._take_signin(token, False) is None

    run(monkeypatch, scenario)


def test_parallel_assertions_and_unavailable_cache(monkeypatch):
    async def scenario(api, tokens, db):
        from core import mfa, passkeys, scale_store

        _setup(monkeypatch, db)
        device = await _enrol(api, tokens)
        await db.users.update_one({"id": "ua"}, {"$set": {"profile_pic": "private", "cover_photo": "private"}})
        client = AsyncMock()
        monkeypatch.setenv("TRADEAPP_SCALE_NAMESPACE", "test-passkey")
        monkeypatch.setattr(scale_store, "enabled", lambda: True)
        monkeypatch.setattr(scale_store, "redis_client", lambda: client)
        client.exists.return_value = 0
        opts = await passkeys.authentication_options()
        cid = opts["challenge_id"]
        assertion = device.sign_in(opts["options"], "ua")
        results = await asyncio.gather(*(passkeys.authenticate(cid, assertion) for _ in range(2)),
                                       return_exceptions=True)
        assert [r.status_code for r in results if isinstance(r, HTTPException)] == [400]
        (user, _), = [r for r in results if isinstance(r, tuple)]
        assert user["id"] == "ua" and "profile_pic" not in user and "cover_photo" not in user
        key = scale_store.key("passkey:spent:" + mfa._hash(cid))
        client.set.assert_awaited_once_with(key, "1", ex=180)
        client.exists.return_value = 1
        with monkeypatch.context() as patch:
            patch.setattr(passkeys, "_credential_owner", AsyncMock(side_effect=AssertionError))
            with pytest.raises(HTTPException) as replay:
                await passkeys.authenticate(cid, assertion)
            assert replay.value.status_code == 400
        client.exists.side_effect = client.set.side_effect = ConnectionError()
        with pytest.raises(HTTPException) as replay:
            await passkeys.authenticate(cid, assertion)
        assert replay.value.status_code == 400
        fresh = await passkeys.authentication_options()
        user, _ = await passkeys.authenticate(fresh["challenge_id"], device.sign_in(fresh["options"], "ua"))
        assert user["id"] == "ua"

    run(monkeypatch, scenario)


@pytest.mark.skipif(not os.getenv("TEST_SCALE_REDIS_URL"), reason="Requires disposable Redis")
def test_shared_denial_marker_never_authorises(monkeypatch):
    async def scenario(api, tokens, db):
        from core import mfa, passkeys, scale_store

        _setup(monkeypatch, db)
        device = await _enrol(api, tokens)
        monkeypatch.setenv("TRADEAPP_SCALE_REDIS_URL", os.environ["TEST_SCALE_REDIS_URL"])
        monkeypatch.setenv("TRADEAPP_SCALE_NAMESPACE", "test-" + uuid.uuid4().hex)
        client = scale_store.redis_client()
        try:
            opts = await passkeys.authentication_options()
            cid = opts["challenge_id"]
            key = scale_store.key("passkey:spent:" + mfa._hash(cid))
            await client.ping()
            await passkeys.authenticate(cid, device.sign_in(opts["options"], "ua"))
            assert await client.get(key) == "1" and 0 < await client.ttl(key) <= 180
            await client.delete(key)
            with pytest.raises(HTTPException) as replay:
                await passkeys.authenticate(cid, device.sign_in(opts["options"], "ua"))
            assert replay.value.status_code == 400
        finally:
            await scale_store.close()

    run(monkeypatch, scenario)
