"""#332 (review of #339): the lists' "anything new?" check, scoped and without the database.
- A committed write to a car or cover moves the version of the dealerships it concerns (and the cover queue, and
  admins), not anyone else's; a rolled-back one never does. The version is opaque.
- GET /api/changes needs a signed session token and answers from the copy the caller's last ordinary request left:
  `null` before one, and again once the account is changed (suspended, signed out everywhere). It opens no database
  connection."""
import contextlib

import docstore
import governance
from core import live_changes
from test_api_core import auth, run
from test_api_core import pytestmark  # noqa: F401


def _claims(user_id, sv=0, iat=10**12):
    return {"sub": user_id, "sv": sv, "iat": iat}


def test_writes_move_only_the_versions_they_concern(monkeypatch):
    async def scenario(api, tokens, db):
        monkeypatch.setattr(docstore, "AUDIT_HOOK", governance.change_entries)  # as at server start
        live_changes.remember({"id": "ua", "role": "dealer", "dealership_id": "DA"}, 0)
        live_changes.remember({"id": "ub", "role": "dealer", "dealership_id": "DB", "is_cover_agent": True}, 0)
        live_changes.remember({"id": "adm", "role": "admin"}, 0)
        read = lambda: {u: live_changes.version_for(_claims(u)) for u in ("ua", "ub", "adm")}  # noqa: E731
        seen = [read()]
        await db.submissions.insert_one({"id": "s1", "dealership_id": "DA"})  # DA's car, open for cover
        seen.append(read())
        await db.cover_offers.insert_one({"id": "c1", "submission_id": "s1", "agent_dealership_id": "DB"})
        seen.append(read())
        await db.dealerships.update_one({"id": "DA"}, {"$set": {"name": "A2"}})  # not on any list
        seen.append(read())
        try:
            async with docstore.transaction(db):
                await db.submissions.insert_one({"id": "s2", "dealership_id": "DA"})
                raise RuntimeError("roll back")
        except RuntimeError:
            pass
        seen.append(read())
        return seen

    start, car, cover, other, rolled_back = run(monkeypatch, scenario)
    assert car["ua"] != start["ua"] and car["ub"] != start["ub"] and car["adm"] != start["adm"]  # owner, queue, admin
    assert cover["ub"] != car["ub"] and cover["ua"] == car["ua"]  # the agent's dealership; the owner via the route
    assert other == cover and rolled_back == cover  # another collection, or a rollback: nothing moves
    assert all(v.count(".") == 1 and "=" not in v for v in start.values())  # opaque: no counts readable


def test_a_car_of_another_dealership_does_not_reach_a_plain_dealer(monkeypatch):
    async def scenario(api, tokens, db):
        monkeypatch.setattr(docstore, "AUDIT_HOOK", governance.change_entries)
        live_changes.remember({"id": "ua", "role": "dealer", "dealership_id": "DA"}, 0)
        before = live_changes.version_for(_claims("ua"))
        await db.submissions.insert_one({"id": "s9", "dealership_id": "DB"})
        return before, live_changes.version_for(_claims("ua"))

    before, after = run(monkeypatch, scenario)
    assert before == after  # DA isn't a cover agent: DB's activity is none of its business


def test_the_check_needs_a_current_session_and_never_touches_the_database(monkeypatch):
    async def scenario(api, tokens, db):
        monkeypatch.setattr(docstore, "AUDIT_HOOK", governance.change_entries)
        live_changes.forget(["ua", "ub", "adm"])
        url, a = "/api/changes", auth(tokens["a"])
        before = (await api.get(url, headers=a)).json()  # no ordinary request yet: no signal
        await api.get("/api/auth/me", headers=a)  # its first call fills in a referral code: a user write, copy dropped
        await api.get("/api/submissions/my", headers=a)  # an ordinary request leaves the session's copy
        opened = []
        real = docstore._pooled

        @contextlib.asynccontextmanager
        async def counting(pool):
            opened.append(1)
            async with real(pool) as c:
                yield c
        monkeypatch.setattr(docstore, "_pooled", counting)
        polls = [await api.get(url, headers=a) for _ in range(3)]
        used = len(opened)
        monkeypatch.setattr(docstore, "_pooled", real)
        await db.users.update_one({"id": "ua"}, {"$set": {"active": False}})  # suspended
        after = (await api.get(url, headers=a)).json()
        refused = [(await api.get(url, headers=h)).status_code
                   for h in ({}, auth("not-a-token"), auth(tokens["a"][:-4] + "abcd"))]
        return before, polls, used, after, refused

    before, polls, used, after, refused = run(monkeypatch, scenario)
    assert before == {"version": None}
    assert [p.status_code for p in polls] == [200] * 3 and polls[0].json()["version"]
    assert polls[0].headers["cache-control"].startswith("private, no-store")
    assert used == 0  # no database connection for the check
    assert after == {"version": None}  # the account changed: no more signal until an ordinary request
    assert refused == [401, 401, 401]
