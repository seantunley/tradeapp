"""#332 (reviews of #339): the lists' "anything new?" check, scoped and without the database.
- A committed write to a car or cover moves the version of the dealerships it concerns (before and after), the cover
  queue only for cars that are or were open for cover, and admins; a rolled-back one never does. Opaque.
- GET /api/changes needs a signed session token and answers from the copy the caller's last ordinary request left:
  `null` before one, after any change to a user, dealership or group (fail closed), after PROFILE_TTL_S, and when an
  older request tries to restore a dropped copy (the fence). It opens no database connection."""
import asyncio
import contextlib
import time

import docstore
import governance
from core import live_changes
from test_api_core import RECENT, auth, run
from test_api_core import pytestmark  # noqa: F401

UA = {"id": "ua", "role": "dealer", "dealership_id": "DA"}
UB = {"id": "ub", "role": "dealer", "dealership_id": "DB", "is_cover_agent": True}
ADM = {"id": "adm", "role": "admin"}


def _claims(user_id, sv=0, iat=10**12):
    return {"sub": user_id, "sv": sv, "iat": iat}


def _remember(*users):
    for u in users:
        live_changes.remember(u, 0, live_changes.fence())


def _read():
    return {u: live_changes.version_for(_claims(u)) for u in ("ua", "ub", "adm")}


def test_activity_signal_ignores_price_revisions_and_covers_retractions():
    car = {"id": "s", "created_at": RECENT}
    scopes = live_changes.scopes_of_write
    assert "activity" in scopes("submissions", car, {**car, "retracted": True})
    assert "activity" in scopes("public_submissions", None, car)
    assert "activity" in scopes("cover_offers", None, car)
    assert "activity" not in scopes("cover_offers", car, {**car, "price_zar": 75000})


def test_list_versions_match_the_watcher_and_precede_the_first_read(monkeypatch):
    async def scenario(api, tokens, db):
        from routes import submissions
        await db.users.update_one({"id": "ua"}, {"$set": {"is_cover_agent": True}})
        headers = auth(tokens["a"])

        async def get(path):
            response = await api.get("/api/" + path, headers=headers)
            assert response.status_code == 200
            return response.json()

        for path in ("history", "cover/submissions?worklist=1", "cover/declined-submissions", "cover/mine",
                     "cover/mine?all=1", "cover/mine?all=1&activity=1", "submissions/my?cover_activity=1"):
            result = await get(path)
            assert result["change_version"] and result["change_version"] == (await get("changes"))["version"]
        before = result["change_version"]
        scope = submissions.my_submissions_scope

        async def mid_read(user):
            live_changes.bump({"d:DA"})
            return await scope(user)

        monkeypatch.setattr(submissions, "my_submissions_scope", mid_read)
        assert (await get("submissions/my"))["change_version"] == before
        assert (await get("changes"))["version"] != before

    run(monkeypatch, scenario)


def test_hidden_cars_skip_card_builds_in_both_queues(monkeypatch):
    async def scenario(api, tokens, db):
        from routes import cover
        await db.users.update_one({"id": "ua"}, {"$set": {"is_cover_agent": True}})
        await db.cover_declines.insert_one({"agent_user_id": "ua", "submission_id": "sub-b", "declined_at": RECENT})
        await db.cover_offers.insert_one({"id": "c1", "submission_id": "sub-b", "agent_user_id": "ua",
                                          "created_at": RECENT, "price_zar": 42, "status": "active"})

        async def empty(cars):
            assert not cars
            return {}

        monkeypatch.setattr(cover, "_list_cards", empty)
        for path in ("declined-submissions", "submissions"):
            r = await api.get("/api/cover/" + path, headers=auth(tokens["a"]))
            r.raise_for_status()
            assert not r.json()["submissions"]

    run(monkeypatch, scenario)


def test_monthly_activity_skips_card_builds_and_preserves_agent_scope_and_paging(monkeypatch):
    async def scenario(api, tokens, db):
        from routes import cover
        await db.users.update_one({"id": "ua"}, {"$set": {"is_cover_agent": True}})
        await db.submissions.update_one({"id": "sub-b"}, {"$set": {"license_number": "CA123", "mileage": 123,
                                                                     "thumbnail": "x" * 50000}})
        for cid, sid, uid in (("c3", "sub-b", "ub"), ("c2", "gone", "ua"), ("c1", "sub-b", "ua")):
            await db.cover_offers.insert_one({"id": cid, "submission_id": sid, "agent_user_id": uid,
                                             "created_at": RECENT, "price_zar": 42, "notes": "private"})

        def unexpected(*args, **kwargs):
            raise AssertionError("Home must skip full card enrichment")

        monkeypatch.setattr(cover, "_list_cards", unexpected)
        pages = []
        for page in (0, 1):
            r = await api.get(f"/api/cover/mine?all=1&activity=1&limit=1&page={page}", headers=auth(tokens["a"]))
            r.raise_for_status()
            pages.append(r.json())
        first, last = pages
        assert first["submissions"] == [] and first["has_more"]
        assert not last["has_more"] and last["change_version"]
        car, = last["submissions"]
        assert car["reference"] == "TA-9" and car["license_number"] == "CA123" and car["mileage"] == 123
        assert "thumbnail" not in car and "dealer_id" not in car
        assert car["my_cover"] == {"id": "c1", "submission_id": "sub-b", "created_at": RECENT, "price_zar": 42}

    run(monkeypatch, scenario)


def test_writes_move_only_the_versions_they_concern(monkeypatch):
    async def scenario(api, tokens, db):
        monkeypatch.setattr(docstore, "AUDIT_HOOK", governance.change_entries)  # as at server start
        _remember(UA, UB, ADM)
        seen = [_read()]
        await db.submissions.insert_one({"id": "s1", "dealership_id": "DA", "created_at": RECENT})  # open for cover
        seen.append(_read())
        await db.cover_offers.insert_one({"id": "c1", "submission_id": "s1", "agent_dealership_id": "DB"})
        seen.append(_read())
        await db.makes.insert_one({"id": "m1"})  # not on any list
        seen.append(_read())
        try:
            async with docstore.transaction(db):
                await db.submissions.insert_one({"id": "s2", "dealership_id": "DA"})
                raise RuntimeError("roll back")
        except RuntimeError:
            pass
        seen.append(_read())
        await db.submissions.insert_one({"id": "s3", "dealership_id": "DA", "status": "declined"})  # not open
        seen.append(_read())
        return seen

    start, car, cover, other, rolled_back, closed = run(monkeypatch, scenario)
    assert car["ua"] != start["ua"] and car["ub"] != start["ub"] and car["adm"] != start["adm"]  # owner, queue, admin
    assert cover["ub"] != car["ub"] and cover["ua"] == car["ua"]  # the agent's dealership; the owner via the route
    assert other == cover and rolled_back == cover  # another collection, or a rollback: nothing moves
    assert closed["ua"] != rolled_back["ua"] and closed["ub"] == rolled_back["ub"]  # not open: not the queue
    assert all(v.count(".") == 1 and "=" not in v for v in start.values())  # opaque: no counts readable


def test_a_car_of_another_dealership_does_not_reach_a_plain_dealer(monkeypatch):
    async def scenario(api, tokens, db):
        monkeypatch.setattr(docstore, "AUDIT_HOOK", governance.change_entries)
        _remember(UA)
        before = live_changes.version_for(_claims("ua"))
        await db.submissions.insert_one({"id": "s9", "dealership_id": "DB"})
        return before, live_changes.version_for(_claims("ua"))

    before, after = run(monkeypatch, scenario)
    assert before == after  # DA isn't a cover agent: DB's activity is none of its business


def test_the_copy_fails_closed(monkeypatch):
    """A dealership or group change drops every copy (a suspension or membership change has no user write); an
    older request can't restore a dropped copy; a copy expires."""
    async def scenario(api, tokens, db):
        monkeypatch.setattr(docstore, "AUDIT_HOOK", governance.change_entries)
        _remember(UA, UB)
        r = {"start": _read()}
        await db.dealerships.update_one({"id": "DA"}, {"$set": {"active": False}}, upsert=True)  # DA suspended
        r["dealership changed"] = _read()
        _remember(UA)
        await db.dealer_groups.update_one({"id": "G1"}, {"$set": {"dealership_ids": ["DB"]}}, upsert=True)
        r["group changed"] = _read()
        old = live_changes.fence()  # a request read the user here...
        live_changes.forget(["ua"])  # ...then the account changed...
        live_changes.remember(UA, 0, old)  # ...and that request finished: its copy is refused
        r["fenced"] = live_changes.version_for(_claims("ua"))
        _remember(UA)
        monkeypatch.setattr(live_changes, "PROFILE_TTL_S", -1)
        r["expired"] = live_changes.version_for(_claims("ua"))
        return r

    r = run(monkeypatch, scenario)
    assert r["start"]["ua"] and r["start"]["ub"]
    assert r["dealership changed"] == {"ua": None, "ub": None, "adm": None}
    assert r["group changed"]["ua"] is None
    assert r["fenced"] is None and r["expired"] is None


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
    assert polls[0].json()["activity_version"]
    assert polls[0].headers["cache-control"].startswith("private, no-store")
    assert used == 0  # no database connection for the check
    assert after == {"version": None}  # the account changed: no more signal until an ordinary request
    assert refused == [401, 401, 401]


def test_other_dealers_lists_reload_only_for_what_they_can_see():
    import inspect
    import re
    from core import cover_browse
    from routes import cover
    shown = set(live_changes._shown())
    reads = {*cover._DETAIL_FIELDS, *cover._WINDOW_PREVIEW, *cover._MEMBERSHIP_FIELDS, *cover._LATER_FIELDS, *cover._CAR_CHECK}
    assert reads - shown == {"_id", "deal", "updated_at"}  # the last only names a photo (photo_later)
    source = inspect.getsource(cover_browse)  # what its search, filters and order read
    asked = set(re.findall(r"doc ?->>? ?'(\w+)'", source)) | set(re.findall(r"_(?:label|code)\(\"(\w+)\"", source))
    other_tables = {"submission_id", "agent_user_id", "user_id", "price_zar", "declined_at", "province", "audience", "kind",
                    "updated_at"}
    assert source.count("'updated_at'") == 1  # when the agent's own cover was last priced, never the car's
    assert asked - shown - other_tables == set() and "make_name" in asked
    car = {"id": "s", "dealership_id": "DB", "status": "priced", "created_at": RECENT, "mileage": 9, "deal": {"dealer_offer_zar": 1}}
    scopes = live_changes.scopes_of_write
    for private in ({"deal": {"dealer_offer_zar": 2}}, {"updated_at": RECENT}, {"tu_values_raw": {"x": 1}}):
        assert scopes("submissions", car, {**car, **private}) == {"all", "d:DB"}
    for public in ({"mileage": 10}, {"province": "Limpopo"}, {"deal": {"done": False}}, {"retracted": True}, {"thumbnail": "x"}, {"photos": {"front": "x"}}):
        assert "queue" in scopes("submissions", car, {**car, **public})
    assert "queue" in scopes("submissions", None, car) and "queue" in scopes("submissions", car, None)


def test_a_crowd_is_told_over_time_and_the_dealers_own_changes_at_once(monkeypatch):
    from routes import changes
    monkeypatch.setattr(live_changes, "_counts", {})

    async def scenario():
        async def told(scopes, crowd):
            started = time.monotonic()
            with live_changes.subscribe({"queue", "d:DA", "u:ua"}) as (dirty, hub):
                live_changes.bump({"d:other"})
                assert not dirty.is_set()
                live_changes.bump(scopes)
                await changes._changed(dirty, crowd)
            return time.monotonic() - started

        asked = []
        monkeypatch.setattr(changes.random, "uniform", lambda low, high: asked.append(high) or high)
        assert await told({"queue"}, 3) >= 0.3 and asked == [3 * changes.CROWD_WAIT_S]  # another dealer's car
        assert await told({"queue", "d:DA"}, 200) < 0.3 and len(asked) == 1  # its own
        assert await told({"u:ua"}, 200) < 0.3 and len(asked) == 1
        with live_changes.subscribe({"queue", "d:DA"}) as (dirty, hub):
            live_changes.bump({"queue"})
            waiting = asyncio.create_task(changes._changed(dirty, 9999))
            await asyncio.sleep(0.1)
            assert not waiting.done() and asked[-1] == changes.CROWD_MAX_S
            live_changes.bump({"d:DA"})  # its own change ends the wait
            await asyncio.wait_for(waiting, 1)
            dirty.clear()
            assert not dirty.is_set() and not dirty.own.is_set()

    asyncio.run(scenario())
