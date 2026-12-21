"""Personal device management runs against a disposable database and the real application."""
import asyncio
import time

from test_api_core import auth, pytestmark as requires_db, run
from test_session_renew import claims, renew, sign_in

PATH = "/api/auth/devices"
pytestmark = requires_db


async def issued(uid="ua", *, age=0, methods=("pwd",)):
    from core import mfa
    token, _ = await mfa.issue_token(uid, epoch_was=0, pwv=None, amr=methods, auth_time=time.time() - age)
    return token


async def sessions(api, token):
    r = await api.get(PATH, headers=auth(token))
    assert r.status_code == 200 and "no-store" in r.headers["cache-control"]
    return r.json()["devices"]


def test_limited_labels_owner_only_single_family_revoke_and_named_audit(monkeypatch):
    async def scenario(api, tokens, db):
        import docstore
        import governance
        monkeypatch.setattr(governance, "_db", db)
        monkeypatch.setattr(docstore, "AUDIT_HOOK", governance.change_entries)
        mine = await issued()
        api.headers["User-Agent"] = "Example Android Device 34 PrivateIdentifier"
        other = await sign_in(api, db)
        stranger = await issued("ub")
        devices = await sessions(api, mine)
        assert len(devices) == 2
        assert "PrivateIdentifier" not in str(devices)
        assert set(devices[0]) == {"id", "label", "started_at", "renewed_at", "current"}
        for key in ("sid", "fid"):
            assert claims(other)[key] not in str(devices)
        here, away = sorted(devices, key=lambda d: not d["current"])
        assert here["current"] and not away["current"] and away["label"] == "Android"
        path = PATH + "/" + away["id"]
        assert (await api.delete(PATH + "/" + here["id"], headers=auth(mine))).status_code == 409
        assert (await api.delete(path, headers=auth(stranger))).status_code == 404
        assert (await api.delete(path, headers={**auth(mine), "X-Session-Family": "changed"})).status_code == 409
        other_new = (await renew(api, other)).json()["token"]
        assert (await sessions(api, other_new))[0]["id"] == away["id"]
        assert (await api.delete(path, headers=auth(mine))).status_code == 200
        for old in [other, other_new]:
            assert (await api.get("/api/auth/me", headers=auth(old))).status_code == 401
            assert (await renew(api, old)).status_code == 401
        assert await sessions(api, mine) == [here]
        assert (await api.delete(path, headers=auth(mine))).status_code == 404
        assert len(await sessions(api, stranger)) == 1
        events = await db.audit_events.find({"event": "auth.device_signed_out"}).to_list(None)
        assert len(events) == 1 and events[0]["actor_id"] == "ua"
        assert events[0]["entity_id"] == "ua"
        assert events[0]["details"]["device_id"] == away["id"]
    run(monkeypatch, scenario)


def test_revocation_requires_recent_confirmation_and_rolls_back_on_audit_failure(monkeypatch):
    async def scenario(api, tokens, db):
        import governance
        stale, mine = await issued(age=900), await issued()
        target = next(d for d in await sessions(api, mine) if not d["current"])
        path = PATH + "/" + target["id"]
        here = next(d for d in await sessions(api, mine) if d["current"])
        assert (await api.delete(PATH + "/" + here["id"], headers=auth(stale))).status_code == 428
        assert (await api.post("/api/register-push", headers=auth(stale),
                               json={"platform": "android", "device_token": "keep-me"})).status_code == 201

        record = governance.record

        async def fail(event, *args, **kwargs):
            if event == "auth.device_signed_out":
                assert kwargs["must_commit_with_change"]
                raise RuntimeError("test audit failure")
            return await record(event, *args, **kwargs)

        monkeypatch.setattr(governance, "record", fail)
        try:
            assert (await api.delete(path, headers=auth(mine))).status_code == 500
        except RuntimeError as exc:
            assert "test audit failure" in str(exc)
        assert len(await sessions(api, stale)) == 2
        assert await db.push_tokens.find_one({"device_token": "keep-me"})
        assert not await db.audit_events.find_one({"event": "auth.device_signed_out"})
    run(monkeypatch, scenario)


def test_privileged_role_needs_a_real_factor_even_with_test_switch(monkeypatch):
    async def scenario(api, tokens, db):
        from core import auth as identity
        monkeypatch.setattr(identity, "MFA_TEST_OFF", True)
        monkeypatch.setattr(identity, "MFA_TEST_OFF_EMAILS", set())
        monkeypatch.setattr(identity, "MFA_TEST", {"accounts": {"*": 1}})
        test = await issued("adm", methods=("pwd", "tst"))
        strong = await issued("adm", methods=("pwd", "otp"))
        devices = await sessions(api, strong)
        assert len(devices) == 2
        path = PATH + "/" + next(d["id"] for d in devices if d["current"])
        assert (await api.delete(path, headers=auth(test))).status_code == 403
        await db.passkeys.insert_one({"id": "existing", "user_id": "adm"})
        assert (await api.delete(path, headers=auth(test))).status_code == 428
        other = PATH + "/" + next(d["id"] for d in devices if not d["current"])
        assert (await api.delete(other, headers=auth(strong))).status_code == 200
    run(monkeypatch, scenario)


def test_only_active_families_and_one_successful_concurrent_revoke(monkeypatch):
    async def scenario(api, tokens, db):
        from routes import devices
        mine = await issued()
        for i in range(3):
            await issued()
        for fields in [{"generation": -1}, {"revoked_at": time.time()}, {"deadline": 1}]:
            old = await issued()
            await db.session_families.update_one({"id": claims(old)["fid"]}, {"$set": fields})
        monkeypatch.setattr(devices, "_PAGE", 2)
        page = await api.get(PATH, headers=auth(mine))
        page2 = await api.get(PATH + "?offset=2", headers=auth(mine))
        assert page.json()["more"] and not page2.json()["more"]
        all_rows = page.json()["devices"] + page2.json()["devices"]
        assert len({d["id"] for d in all_rows}) == len(all_rows) == 4
        path = PATH + "/" + next(d["id"] for d in all_rows if not d["current"])
        responses = await asyncio.gather(*(api.delete(path, headers=auth(mine)) for _ in range(2)))
        assert sorted(r.status_code for r in responses) == [200, 404]
        assert await db.audit_events.count_documents({"event": "auth.device_signed_out"}) == 1
    run(monkeypatch, scenario)


def test_push_registration_follows_only_the_latest_owner_and_session(monkeypatch):
    async def scenario(api, tokens, db):
        mine, other, stranger = await issued(), await issued(), await issued("ub")

        async def register(token, name):
            return await api.post("/api/register-push", headers=auth(token),
                                  json={"platform": "android", "device_token": name})

        for name in ("remote", "same-owner", "new-owner"):
            assert (await register(other, name)).status_code == 201
        assert (await register(mine, "same-owner")).status_code == 201
        assert (await register(stranger, "new-owner")).status_code == 201
        path = PATH + "/" + next(d["id"] for d in await sessions(api, mine) if not d["current"])
        assert (await api.delete(path, headers=auth(mine))).status_code == 200
        assert (await register(other, "remote")).status_code == 401
        assert not await db.push_tokens.find_one({"device_token": "remote"})
        assert await db.push_tokens.count_documents({}) == 2
        assert (await api.post("/api/auth/logout", headers=auth(mine))).is_success
        assert await db.push_tokens.count_documents({}) == 1
        assert await db.push_tokens.find_one({"device_token": "new-owner", "user_id": "ub"})
    run(monkeypatch, scenario)
