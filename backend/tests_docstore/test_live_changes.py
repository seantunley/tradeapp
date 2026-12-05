"""#332: the lists' "anything new?" check. A committed write to a car or a cover moves the version, a rolled-back one
never does; GET /api/changes needs a session token and answers without touching the database, so polling it leaves
Neon asleep in economy mode."""
import contextlib

import docstore
import governance
from core import live_changes
from test_api_core import URL, auth, run  # noqa: F401 - the in-process app harness
from test_api_core import pytestmark  # noqa: F401


def test_writes_to_cars_and_covers_move_the_version_once_committed(monkeypatch):
    async def scenario(api, tokens, db):
        monkeypatch.setattr(docstore, "AUDIT_HOOK", governance.change_entries)  # as at server start
        seen = [live_changes.version()]
        await db.submissions.insert_one({"id": "s1", "dealership_id": "DA"})
        seen.append(live_changes.version())
        await db.cover_offers.update_one({"id": "c1"}, {"$set": {"price_zar": 100000}}, upsert=True)
        seen.append(live_changes.version())
        await db.dealerships.update_one({"id": "DA"}, {"$set": {"name": "A Motors 2"}})  # not on a list
        seen.append(live_changes.version())
        try:
            async with docstore.transaction(db):
                await db.submissions.insert_one({"id": "s2", "dealership_id": "DA"})
                raise RuntimeError("roll back")
        except RuntimeError:
            pass
        seen.append(live_changes.version())
        async with docstore.transaction(db):
            await db.cover_declines.insert_one({"id": "d1"})
            inside = live_changes.version()
        seen.append(live_changes.version())
        return seen, inside

    (start, car, cover, other, rolled_back, declined), inside = run(monkeypatch, scenario)
    assert len({start, car, cover}) == 3  # each write to a list's collection moves it
    assert other == cover and rolled_back == cover  # another collection, or a rollback: no change
    assert inside == cover and declined != cover  # only once the transaction committed


def test_the_check_needs_a_session_and_never_touches_the_database(monkeypatch):
    async def scenario(api, tokens, db):
        url = "/api/changes"
        await api.get("/api/auth/me", headers=auth(tokens["a"]))  # the app warmed up
        opened = []
        real = docstore._pooled

        @contextlib.asynccontextmanager
        async def counting(pool):
            opened.append(1)
            async with real(pool) as c:
                yield c
        monkeypatch.setattr(docstore, "_pooled", counting)
        ok = [await api.get(url, headers=auth(tokens[k])) for k in ("a", "b", "admin")]
        used = len(opened)
        refused = [(await api.get(url, headers=h)).status_code
                   for h in ({}, auth("not-a-token"), auth(tokens["a"][:-4] + "abcd"))]
        return ok, used, refused

    ok, used, refused = run(monkeypatch, scenario)
    assert [r.status_code for r in ok] == [200, 200, 200]
    assert ok[0].json() == {"version": live_changes.version()} and ok[0].headers["cache-control"].startswith("private, no-store")
    assert used == 0  # no database connection for the check
    assert refused == [401, 401, 401]
