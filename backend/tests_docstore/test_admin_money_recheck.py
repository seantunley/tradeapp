"""PR #89 review: an admin's dealership write (suspending a dealership) checks the admin again under lock: a
demotion, security lock or sign-out landing after the request was authorised but before it writes wins, and
nothing is written. (Payments, refunds and late reports went with billing in Dec 2026.)"""
import asyncio
import contextvars

from test_api_core import auth, pytestmark, run  # noqa: F401  (pytestmark: skip without a database)


def _race(monkeypatch, real, change):
    """`change()` commits on its own connection right after the route takes its first lock, before it re-checks."""
    import docstore
    fired = []

    async def lock(key):
        await real(key)
        if not fired:
            fired.append(1)
            await asyncio.create_task(change(), context=contextvars.Context())  # outside the route's transaction
    monkeypatch.setattr(docstore, "lock", lock)


def test_admin_writes_lose_to_a_demotion_lock_or_sign_out(monkeypatch):
    async def scenario(api, tokens, db):
        import docstore
        import server
        from core.auth import end_sessions
        real_lock, admin = docstore.lock, auth(tokens["admin"])
        changes = {
            "demoted": lambda: db.users.update_one({"id": "adm"}, {"$set": {"role": "dealer"}}),
            "locked": lambda: db.users.update_one({"id": "adm"}, {"$set": {"security_locked_at": "2026-12-01T00:00:00+00:00"}}),
            "signed_out": lambda: db.users.update_one({"id": "adm"}, end_sessions()),
        }
        out = {}
        for change_name, change in changes.items():
            await db.users.update_one({"id": "adm"}, {"$set": {"role": "admin", "session_gen": 0, "sessions_valid_from": 0},
                                                   "$unset": {"security_locked_at": ""}})
            admin.update(auth(server.sign_token("adm", "admin@example.com", "admin")))  # a session valid at the start
            _race(monkeypatch, real_lock, change)
            out[change_name] = (await api.patch("/api/admin/dealerships/DA", headers=admin, json={"active": False})).status_code
        out["active"] = (await db.dealerships.find_one({"id": "DA"})).get("active", True)
        return out

    out = run(monkeypatch, scenario)
    assert out.pop("active") is True
    for change, status in out.items():
        assert status in (401, 403), (change, status)
