"""#556: the car lists read only the fields their screens show, never photos, stored reports or supplier payloads; My
submissions doesn't read archived cars (and lists exactly the cars it listed before); History reads from `since` on."""
from datetime import datetime, timedelta, timezone

import pytest

from test_api_core import auth, pytestmark, run  # noqa: F401  (pytestmark: skip without a database)

HEAVY = {"photos", "license_disk_photo", "reports", "outvin_spec", "market_values", "market_analysis",
         "vehicle_insights", "tyre_estimate", "tu_values_raw", "price_history", "license_disk_data", "thumbnail"}
# What the list screens read of a row (Submissions, Home, Get cover, History, the admin cockpit and history).
SHOWN = {"id", "reference", "year", "make_name", "model_name", "derivative_name", "mileage", "vin", "colour", "status",
         "deal", "created_at", "price", "priced_at", "tu_values_trade", "mm_code", "front_photo", "bucket",
         "cover_count", "highest_cover_zar", "top_cover_zar", "open_cover_count", "feed_until", "submitted_by_name",
         "company_name", "unseen", "dealer_offer_zar", "license_number"}


def _ago(days: float) -> str:
    return (datetime.now(timezone.utc) - timedelta(days=days)).isoformat()


def test_list_rows_carry_what_the_screens_show_and_nothing_heavy(monkeypatch):
    async def scenario(api, tokens, db):
        await db.submissions.update_one({"id": "sub-b"}, {"$set": {
            "photos": {"front": "data:image/jpeg;base64," + "A" * 5000}, "license_disk_photo": "x",
            "reports": {"kredo_cartrust": {"status": "completed", "pdf_b64": "C" * 99}}, "outvin_spec": {"a": 1},
            "market_values": {"status": "ok"}, "market_analysis": {"a": 1}, "vehicle_insights": {"a": 1},
            "tyre_estimate": {"a": 1}, "tu_values_raw": {"a": 1}, "price_history": [{"a": 1}], "license_disk_data": "%x%",
            "thumbnail": "data:image/jpeg;base64,QQ==", "mileage": 61000, "colour": "White", "price": 150000,
            "status": "priced", "created_at": _ago(1), "priced_at": _ago(1), "tu_values_trade": 150000, "mm_code": "04012345",
            "derivative_name": "1.0 TSI", "submitted_by_name": "Ann", "company_name": "B Motors", "unseen": False,
            "dealer_offer_zar": 140000, "mechanical_condition": 8, "license_number": "CA123456", "deal": {"done": None},
            "reconditioning_items": [{"amount_zar": 4000}]}})
        b, admin = auth(tokens["b"]), auth(tokens["admin"])
        return {
            "my": (await api.get("/api/submissions/my", headers=b)).json()["submissions"],
            "detail": (await api.get("/api/submissions/sub-b?light=1", headers=b)).json()["submission"],
            "history": (await api.get("/api/history", headers=b)).json()["submissions"],
            "admin history": (await api.get("/api/history", headers=admin)).json()["submissions"],
            "admin": (await api.get("/api/admin/submissions?limit=40", headers=admin)).json()["submissions"],
        }

    out = run(monkeypatch, scenario)
    detail = out.pop("detail")
    for name, rows in out.items():
        row = next(r for r in rows if r["id"] == "sub-b")
        assert SHOWN <= set(row), (name, SHOWN - set(row))
        assert not HEAVY & set(row), (name, HEAVY & set(row))
        assert row["front_photo"] == "data:image/jpeg;base64,QQ==" and row["bucket"] == "priced"
    assert out["my"][0]["recon_total_zar"] == 4000  # worked out from the items when no total is stored
    assert out["my"][0]["condition_mechanical"] == 8
    assert out["my"][0]["can_place_cover"] is detail["can_place_cover"] is True
    assert {"dealer_email", "dealer_name"} <= set(out["admin history"][0])



def _spy_list_reads(monkeypatch, dated: list | None = None) -> list:
    """The filters of the full (list-field) reads of submissions (those carrying `thumbnail`); with `dated`, the ids of
    the cars whose dates My submissions read (its _BUCKET_FIELDS read)."""
    import docstore
    from routes.submissions import _BUCKET_FIELDS
    seen, orig, together = [], docstore.Collection.find, docstore.read_together

    async def both(db, reads, *, projections=None, **k):  # a page read with its covers in one statement (#1444)
        seen.extend(flt for (name, flt), fields in zip(reads, projections or [])
                    if name == "submissions" and (fields or {}).get("thumbnail"))
        return await together(db, reads, projections=projections, **k)
    monkeypatch.setattr(docstore, "read_together", both)

    def spy(self, filter=None, projection=None, *a, **k):
        cursor = orig(self, filter, projection, *a, **k)
        if self.name == "submissions" and isinstance(projection, dict) and projection.get("thumbnail"):
            seen.append(filter)
        if self.name == "submissions" and dated is not None and projection == _BUCKET_FIELDS:
            to_list = cursor.to_list

            async def recorded(length=None):
                rows = await to_list(length)
                dated.extend(r.get("id") for r in rows)
                return rows
            cursor.to_list = recorded
        return cursor

    monkeypatch.setattr(docstore.Collection, "find", spy)
    return seen


THIS_YEAR = datetime.now(timezone.utc).year
ARCHIVED = {"old priced", "old declined", "priced 30.5 days", "priced, submitted long ago", "empty date, old submitted",
            "old Z", "old date only"}


@pytest.mark.parametrize("flagged", [True, False])
def test_my_submissions_reads_in_full_only_the_cars_it_shows(monkeypatch, flagged):
    """Exactly the cars compute_bucket shows, whatever form a date is in, and only those are read in full (#556, review
    of #574). With list_until stored (every write sets it), archived and retracted cars aren't read at all, not even
    their dates; a car without one yet (written before #556) is judged by its dates, so nothing is hidden or shown
    wrongly mid-backfill."""
    import docstore
    dated: list = []
    full = _spy_list_reads(monkeypatch, dated)

    async def scenario(api, tokens, db):
        if not flagged:  # written before #556: no list_until
            spec = docstore.DERIVED["submissions"]
            monkeypatch.delitem(docstore.DERIVED, "submissions")
        car = {"dealership_id": "DA", "dealer_id": "ua", "make_name": "VW", "model_name": "Polo"}
        rows = [
            ("recent priced", {"status": "priced", "created_at": _ago(2)}),
            ("old pending", {"status": "pending", "created_at": _ago(90)}),  # incoming never archives
            ("old no status", {"created_at": _ago(90)}),
            ("old empty status", {"status": "", "created_at": _ago(90)}),
            ("old odd status", {"status": "on hold", "created_at": _ago(90)}),
            ("old priced", {"status": "priced", "created_at": _ago(90)}),
            ("old declined", {"status": "declined", "created_at": _ago(90)}),
            ("priced 30.5 days", {"status": "priced", "created_at": _ago(30.5)}),
            ("priced 29 days", {"status": "priced", "created_at": _ago(29)}),
            ("priced, no dates", {"status": "priced"}),
            ("priced, submitted long ago", {"status": "priced", "submitted_at": _ago(90)}),
            ("priced, recent submitted only", {"status": "priced", "submitted_at": _ago(2)}),
            ("retracted", {"status": "priced", "created_at": _ago(2), "retracted": True}),
            # Legacy dates: empty falls back to submitted_at; a number, a date in another form or an ISO-looking string
            # that isn't a date can't be read, so compute_bucket never archives it; Z or no time archives as usual.
            ("empty date, old submitted", {"status": "priced", "created_at": "", "submitted_at": _ago(90)}),
            ("empty date, recent submitted", {"status": "declined", "created_at": "", "submitted_at": _ago(2)}),
            ("number date", {"status": "priced", "created_at": 1733650000}),
            ("day first", {"status": "priced", "created_at": "20/08/2025"}),
            ("slashes", {"status": "declined", "created_at": "2025/08/20"}),
            ("words", {"status": "priced", "created_at": "Aug 2025"}),
            ("ISO-looking, bad", {"status": "priced", "created_at": "2025-01-bad"}),
            ("this year, bad month", {"status": "declined", "created_at": f"{THIS_YEAR}-13-45T00:00:00+00:00"}),
            ("old Z", {"status": "priced", "created_at": _ago(90).replace("+00:00", "Z")}),
            ("old date only", {"status": "declined", "created_at": _ago(90)[:10]}),
        ]
        await db.submissions.insert_many([{**car, "id": name, **extra} for name, extra in rows])
        stored = {s["id"]: s.get("list_until") for s in await db.submissions.find(
            {"dealership_id": "DA"}, {"_id": 0, "id": 1, "list_until": 1}).to_list(None)}
        if not flagged:
            monkeypatch.setitem(docstore.DERIVED, "submissions", spec)
        got = (await api.get("/api/submissions/my", headers=auth(tokens["a"]))).json()["submissions"]
        return {s["id"] for s in got}, stored

    from core import deals
    shown = {"recent priced", "old pending", "old no status", "old empty status", "old odd status", "priced 29 days",
             "priced, no dates", "priced, recent submitted only", "empty date, recent submitted", "number date",
             "day first", "slashes", "words", "ISO-looking, bad", "this year, bad month"}
    got, stored = run(monkeypatch, scenario)
    assert got == shown
    scope, ids = full[0]["$and"]  # the full read keeps the scope, and asks only for the cars shown
    assert len(full) == 1 and "$or" in scope and set(ids["id"]["$in"]) == shown  # archived, retracted: never in full
    if flagged:
        assert all(isinstance(v, str) for v in stored.values()) and _at(stored["retracted"]) == deals.LIST_GONE
        assert _at(stored["old pending"]) == _at(stored["words"]) == deals.LIST_NEVER
        assert set(dated) == shown  # archived and retracted: not even their dates are read
    else:
        assert set(stored.values()) == {None} and set(dated) == shown | ARCHIVED | {"retracted"}  # judged by dates




def _at(value: str) -> str:
    """The time in a stored list_until ("<rule>|<time>#<digest>")."""
    from core import deals
    assert value.startswith(deals.LIST_RULE), value
    return value[len(deals.LIST_RULE):].split("#")[0]


def _old_writer(monkeypatch):
    """Writes as a release from before #556 does (or a rollback): through docstore without working list_until out, so a
    car's stored value is carried over as it was. Returns the call that puts the app back."""
    import docstore
    spec = docstore.DERIVED["submissions"]
    monkeypatch.delitem(docstore.DERIVED, "submissions")
    return lambda: monkeypatch.setitem(docstore.DERIVED, "submissions", spec)


def test_list_until_follows_every_write_and_the_clock(monkeypatch):
    """A car crossing the archive line leaves the list as the clock passes its list_until (no write needed), and a
    write that changes its status or dates moves list_until with it: priced, re-dated, retracted, un-retracted."""
    import asyncio

    async def scenario(api, tokens, db):
        a = auth(tokens["a"])
        ids = lambda: api.get("/api/submissions/my", headers=a)  # noqa: E731
        base = {"dealership_id": "DA", "dealer_id": "ua", "make_name": "VW", "model_name": "Polo"}
        edge = (datetime.now(timezone.utc) - timedelta(days=30) + timedelta(seconds=3)).isoformat()
        await db.submissions.insert_many([{**base, "id": "edge", "status": "priced", "created_at": edge},
                                          {**base, "id": "w", "status": "pending", "created_at": _ago(90)}])
        until = lambda sid: db.submissions.find_one({"id": sid}, {"_id": 0, "list_until": 1})  # noqa: E731
        r = {"before": {s["id"] for s in (await ids()).json()["submissions"]},
             "edge until": (await until("edge"))["list_until"], "w pending": (await until("w"))["list_until"]}
        await asyncio.sleep(4)  # the edge car crosses the archive line: nothing is written
        r["after"] = {s["id"] for s in (await ids()).json()["submissions"]}
        await db.submissions.update_one({"id": "w"}, {"$set": {"status": "priced"}})  # priced 90 days after loading
        r["w priced"] = (await until("w"))["list_until"]
        await db.submissions.update_one({"id": "w"}, {"$set": {"created_at": _ago(1)}})  # re-dated
        r["w recent"] = {s["id"] for s in (await ids()).json()["submissions"]}
        await db.submissions.update_one({"id": "w"}, {"$set": {"retracted": True}})
        r["w retracted"] = ((await until("w"))["list_until"], {s["id"] for s in (await ids()).json()["submissions"]})
        await db.submissions.update_one({"id": "w"}, {"$set": {"retracted": False}})  # a re-submit rolled back
        r["w back"] = {s["id"] for s in (await ids()).json()["submissions"]}
        return r

    from core import deals
    r = run(monkeypatch, scenario)
    assert r["before"] == {"edge", "w"} and _at(r["w pending"]) == deals.LIST_NEVER and _at(r["edge until"]) > _ago(0.01)
    assert r["after"] == {"w"}
    assert _at(r["w priced"]) < _ago(59)  # 30 days after loading: long past
    assert r["w recent"] == {"w"}
    assert _at(r["w retracted"][0]) == deals.LIST_GONE and r["w retracted"][1] == set()
    assert r["w back"] == {"w"}


def test_other_writers_reopening_a_car_never_hide_it(monkeypatch):
    """Review of #574 (P1): writers that don't work list_until out re-open retracted and archived cars and leave the
    stored value as it was: an older release (through docstore, without the hook), plain SQL that writes `raw` in
    another format, a replica session (session_replication_role = replica), and plain SQL with the table's triggers
    disabled. Each stored value now ends in a digest of fields that changed, so the read finds it stale, judges the car
    by its dates and lists it. Nothing is rewritten by the database (`raw` stays as written), and a write that
    changes nothing list_until depends on leaves the value in use."""
    import json

    async def scenario(api, tokens, db):
        a = auth(tokens["a"])
        ids = lambda: api.get("/api/submissions/my", headers=a)  # noqa: E731
        base = {"dealership_id": "DA", "dealer_id": "ua", "make_name": "VW", "model_name": "Polo"}
        await db.submissions.insert_many([
            {**base, "id": "gone", "status": "priced", "created_at": _ago(2), "retracted": True},
            {**base, "id": "old", "status": "priced", "created_at": _ago(90)},
            {**base, "id": "kept", "status": "priced", "created_at": _ago(90)},
            {**base, "id": "sql", "status": "declined", "created_at": _ago(90)},
            {**base, "id": "replica", "status": "priced", "created_at": _ago(2), "retracted": True},
            {**base, "id": "untriggered", "status": "priced", "created_at": _ago(90)}])
        stored = {s["id"]: s["list_until"] for s in await db.submissions.find({"dealership_id": "DA"}, {"_id": 0}).to_list(None)}
        r = {"before": {s["id"] for s in (await ids()).json()["submissions"]}}

        restore = _old_writer(monkeypatch)  # an older release
        await db.submissions.update_one({"id": "gone"}, {"$set": {"retracted": False}})  # a rolled-back re-submit
        await db.submissions.update_one({"id": "old"}, {"$set": {"status": "pending"}})  # re-opened for valuation
        await db.submissions.update_one({"id": "kept"}, {"$set": {"colour": "Red"}})  # nothing it depends on
        restore()

        tbl, pool = db.submissions._tbl, await db.client._pool.get()

        async def sql_update(c, sub_id, changes):  # `raw` rewritten as Postgres prints jsonb, not as json_util would
            doc = json.loads(await c.fetchval(f"SELECT doc::text FROM {tbl} WHERE doc->>'id' = $1", sub_id))
            doc.update(changes)
            text = json.dumps(doc, separators=(",", ":"))
            await c.execute(f"UPDATE {tbl} SET raw = $2::text, doc = $2::text::jsonb WHERE doc->>'id' = $1::text", sub_id, text)

        async with pool.acquire() as c:
            await sql_update(c, "sql", {"status": "pending"})
            async with c.transaction():
                await c.execute("SET LOCAL session_replication_role = replica")
                await sql_update(c, "replica", {"retracted": False})
            async with c.transaction():
                await c.execute(f"ALTER TABLE {tbl} DISABLE TRIGGER USER")
                await sql_update(c, "untriggered", {"created_at": _ago(1)})
                await c.execute(f"ALTER TABLE {tbl} ENABLE TRIGGER USER")
        after = {s["id"]: s.get("list_until") for s in await db.submissions.find({"dealership_id": "DA"}, {"_id": 0}).to_list(None)}
        r.update(stored=stored, after=after, listed={s["id"] for s in (await ids()).json()["submissions"]})
        return r

    r = run(monkeypatch, scenario)
    assert r["before"] == set()  # retracted or archived: none listed
    assert r["after"] == r["stored"]  # every value left exactly as it was: nothing rewritten
    assert r["listed"] == {"gone", "old", "sql", "replica", "untriggered"}  # "kept" is still archived, and still known


def test_an_old_writer_putting_a_nul_into_a_field_never_hides_the_car(monkeypatch):
    """Review of #574: jsonb drops a NUL, so `doc` (what SQL digests) still looks like the archived car the value was
    worked out for, while `raw` (what Python reads) has a status or date compute_bucket can't read: such a car is
    never archived. The row is read whole (raw_only), so SQL keeps it as a candidate and Python lists it."""
    async def scenario(api, tokens, db):
        base = {"dealership_id": "DA", "dealer_id": "ua", "make_name": "VW", "model_name": "Polo", "status": "priced"}
        old = _ago(90)
        await db.submissions.insert_many([{**base, "id": "nul-status", "created_at": old},
                                          {**base, "id": "nul-date", "created_at": old},
                                          {**base, "id": "archived", "created_at": old}])
        a = auth(tokens["a"])
        before = {s["id"] for s in (await api.get("/api/submissions/my", headers=a)).json()["submissions"]}
        restore = _old_writer(monkeypatch)
        await db.submissions.update_one({"id": "nul-status"}, {"$set": {"status": "pri\x00ced"}})
        await db.submissions.update_one({"id": "nul-date"}, {"$set": {"created_at": old + "\x00"}})
        restore()
        after = {s["id"] for s in (await api.get("/api/submissions/my", headers=a)).json()["submissions"]}
        return before, after

    before, after = run(monkeypatch, scenario)
    assert before == set()
    assert after == {"nul-status", "nul-date"}  # the plain archived car stays out, read by its stored value


def test_sql_candidates_are_a_superset_of_what_compute_bucket_lists(monkeypatch):
    """A property check over rows written by plain SQL in every awkward form: NULs, numbers in exponent form, objects,
    booleans, numbers and strings in the fields list_until depends on, and values worked out from the row as it is or
    from another version of it. Every car compute_bucket lists is found, and fresh archived cars with plain fields are
    still left out (the filter still does its job)."""
    import json
    import random

    import docstore
    from docstore.values import _jsonb_text, _load

    rng = random.Random(556)
    statuses = ['"priced"', '"declined"', '"pending"', '"pri\\u0000ced"', '1e0', '{"a": 1}', 'null', 'true', '7']
    old_nul = f'"{_ago(90)}\\u0000"'
    created = [f'"{_ago(90)}"', f'"{_ago(2)}"', old_nul, '"2025-01-bad"', '1.7e9', '1700000000',
               '{"$date": "2024-01-01T00:00:00Z"}', '""', None]
    retracted = [None, "true", "false", "1", '"true"', "1e0"]
    LOSSY = {'"pri\\u0000ced"', '1e0', '{"a": 1}', old_nul, '1.7e9', '{"$date": "2024-01-01T00:00:00Z"}',
             '"mileage": 1e5'}

    def raw(i, s, c, r, until=None, extra=""):
        parts = [f'"_id": "p{i}"', f'"id": "p{i}"', '"dealership_id": "DA"', '"dealer_id": "ua"', f'"status": {s}']
        parts += [f'"created_at": {c}'] if c is not None else []
        parts += [f'"retracted": {r}'] if r is not None else []
        parts += [extra] if extra else []
        parts += [f'"list_until": {until}'] if until is not None else []
        return "{" + ", ".join(parts) + "}"

    async def scenario(api, tokens, db):
        from core import deals
        from core.deals import compute_bucket
        await db.submissions.count_documents({})  # the table, with its raw_only trigger
        rows, plain_fresh_archived = [], set()
        for i in range(300):
            s, c, r = rng.choice(statuses), rng.choice(created), rng.choice(retracted)
            same = rng.random() < 0.5
            bs, bc, br = (s, c, r) if same else (rng.choice(statuses), rng.choice(created), rng.choice(retracted))
            until = json.dumps(deals.list_until(_load(raw(i, bs, bc, br))))
            extra = '"mileage": 1e5' if rng.random() < 0.2 else ""
            text = raw(i, s, c, r, until, extra)
            doc = _load(text)
            rows.append((i, text, compute_bucket(doc) not in ("archived", "retracted")))
            plain = not ({s, c, r, extra or None} & LOSSY)  # no NUL, exponent or object anywhere in the row
            if same and plain and compute_bucket(doc) == "archived":
                plain_fresh_archived.add(f"p{i}")
        pool = await db.client._pool.get()
        async with pool.acquire() as conn:
            for i, text, _ in rows:
                await conn.execute(f"INSERT INTO {db.submissions._tbl} (_id, raw, doc) VALUES ($1, $2, $3::jsonb)",
                                   docstore.values._key(f"p{i}"), text, _jsonb_text(text))
        found = {d["id"] for d in await db.submissions.find(
            {"$and": [{"dealership_id": "DA"}, deals.listed_now()]}, {"_id": 0, "id": 1}).to_list(None)}
        return rows, found, plain_fresh_archived

    rows, found, plain_fresh_archived = run(monkeypatch, scenario)
    listed = {f"p{i}" for i, _, visible in rows if visible}
    assert listed and listed <= found, sorted(listed - found)
    assert plain_fresh_archived and not plain_fresh_archived & found  # these are still left out by SQL


def test_relisting_updates_the_list_deadline_without_bypassing_retraction(monkeypatch):
    from core import deals
    from docstore.query import derived_fresh

    async def scenario(api, tokens, db):
        old = {"id": "relisted", "status": "priced", "created_at": _ago(40)}
        await db.submissions.insert_one(old)
        query = {"$and": [{"id": old["id"]}, deals.listed_now()]}
        assert await db.submissions.count_documents(query) == 0
        update = {"cover_relisted_at": _ago(1)}
        assert not derived_fresh({**old, **update, "list_until": deals.list_until(old)}, "list_until", deals.LIST_DEPENDS)
        await db.submissions.update_one({"id": old["id"]}, {"$set": update})
        assert await db.submissions.count_documents(query) == 1
        await db.submissions.update_one({"id": old["id"]}, {"$set": {"retracted": True}})
        assert await db.submissions.count_documents(query) == 0

    run(monkeypatch, scenario)


def test_a_rule_or_setting_change_makes_stored_values_unknown(monkeypatch):
    """Values are stamped with the rule and ARCHIVE_AFTER_DAYS. After a change (30 to 45 days here), a car loaded 40
    days ago, stored as archived under 30 days, is judged by its dates and shows; the backfill works every value out
    again under the new setting."""
    async def scenario(api, tokens, db):
        from core import deals
        a = auth(tokens["a"])
        ids = lambda: api.get("/api/submissions/my", headers=a)  # noqa: E731
        await db.submissions.insert_one({"id": "c40", "dealership_id": "DA", "dealer_id": "ua", "status": "priced",
                                         "created_at": _ago(40)})
        before = {s["id"] for s in (await ids()).json()["submissions"]}
        old = (await db.submissions.find_one({"id": "c40"}, {"_id": 0, "list_until": 1}))["list_until"]
        monkeypatch.setattr(deals, "ARCHIVE_AFTER_DAYS", 45)
        monkeypatch.setattr(deals, "LIST_RULE", "r3.45.14|")
        monkeypatch.setattr(deals, "_RULE_END", "r3.45.14}")
        shown = {s["id"] for s in (await ids()).json()["submissions"]}
        done = await deals.backfill_list_until()
        new = (await db.submissions.find_one({"id": "c40"}, {"_id": 0, "list_until": 1}))["list_until"]
        return before, old, shown, done, new, {s["id"] for s in (await ids()).json()["submissions"]}

    before, old, shown, done, new, after = run(monkeypatch, scenario)
    assert before == set() and old.startswith("r3.30.14|")
    assert shown == {"c40"}  # another setting's value: unknown, judged by its dates under 45 days
    assert done >= 2 and new.startswith("r3.45.14|") and new.split("|", 1)[1] > _ago(0)  # every car, the fixture's too
    assert after == {"c40"}


def test_backfill_beside_writes_leaves_no_stale_value(monkeypatch):
    """The backfill runs beside the app's own writes and an old writer's: every car ends with either an unknown value
    or exactly the value its stored fields give, and the list shows exactly the cars compute_bucket shows."""
    import asyncio

    async def scenario(api, tokens, db):
        from core import deals
        restore = _old_writer(monkeypatch)
        cars = [{"id": f"c{i}", "dealership_id": "DA", "dealer_id": "ua", "status": "priced" if i % 3 else "pending",
                 "created_at": _ago(90 if i % 2 else 2)} for i in range(24)]
        await db.submissions.insert_many(cars)  # written before #556: no list_until
        restore()

        async def app_writes():
            for i in range(0, 24, 2):
                await db.submissions.update_one({"id": f"c{i}"}, {"$set": {"status": "declined", "created_at": _ago(1)}})
                await asyncio.sleep(0)

        async def retract():
            for i in range(1, 24, 4):
                await db.submissions.update_one({"id": f"c{i}"}, {"$set": {"retracted": True}})
                await asyncio.sleep(0)

        await asyncio.gather(deals.backfill_list_until(batch=3), app_writes(), retract(), deals.backfill_list_until(batch=5))
        docs = await db.submissions.find({"dealership_id": "DA"}, {"_id": 0}).to_list(None)
        listed = {s["id"] for s in (await api.get("/api/submissions/my", headers=auth(tokens["a"]))).json()["submissions"]}
        return docs, listed

    from core.deals import compute_bucket, list_until
    docs, listed = run(monkeypatch, scenario)
    for d in docs:
        assert d.get("list_until") in (None, list_until(d)), d
    assert listed == {d["id"] for d in docs if compute_bucket(d) not in ("archived", "retracted")}


def test_backfill_sets_list_until_in_batches_and_is_safe_to_rerun(monkeypatch):
    async def scenario(api, tokens, db):
        from core import deals
        restore = _old_writer(monkeypatch)
        await db.submissions.insert_many([{"id": f"b{i}", "dealership_id": "DA", "dealer_id": "ua", "status": "priced",
                                           "created_at": _ago(90 if i % 2 else 2)} for i in range(5)])
        refused = None
        try:
            await deals.backfill_list_until()
        except RuntimeError:
            refused = True  # never runs where writes don't work it out
        restore()
        first = await deals.backfill_list_until(batch=2)
        again = await deals.backfill_list_until(batch=2)
        stored = {s["id"]: s.get("list_until") for s in await db.submissions.find(
            {}, {"_id": 0, "id": 1, "list_until": 1}).to_list(None)}
        expected = {s["id"]: deals.list_until(s) for s in await db.submissions.find({}, {"_id": 0}).to_list(None)}
        return refused, first, again, stored, expected

    refused, first, again, stored, expected = run(monkeypatch, scenario)
    assert refused and first == 5 and again == 0  # the five cars (the fixture's own car has one); none left the second time
    assert stored == expected

def test_history_since_reads_from_then_on_keeps_unreadable_dates_and_says_when_the_first_car_was(monkeypatch):
    """A car is read in full when its date is from `since` (a day early) on, or when its date is missing or can't be
    read, so the app decides on it as before; `oldest` is the earliest readable date, as a valid date."""
    full = _spy_list_reads(monkeypatch)

    async def scenario(api, tokens, db):
        car = {"dealership_id": "DA", "dealer_id": "ua", "status": "priced", "make_name": "VW", "model_name": "Polo"}
        await db.submissions.insert_many([{**car, "id": "h-2y", "created_at": "2024-12-08T10:00:00+00:00"},
                                          {**car, "id": "h-60", "created_at": _ago(60)},
                                          {**car, "id": "h-5", "created_at": _ago(5)},
                                          {**car, "id": "h-none"},
                                          {**car, "id": "h-bad", "created_at": "2023-01-bad"},
                                          {**car, "id": "h-slashes", "created_at": "2023/01/05"}])
        a = auth(tokens["a"])
        since = (datetime.now(timezone.utc) - timedelta(days=10)).isoformat()
        some = (await api.get("/api/history", headers=a, params={"since": since})).json()
        edge = (await api.get("/api/history", headers=a, params={"since": _ago(60.5)})).json()  # a day early
        future = (await api.get("/api/history", headers=a, params={"since": "2099-01-01T00:00:00Z"})).json()
        n = len(full)
        every = (await api.get("/api/history", headers=a)).json()
        bad = (await api.get("/api/history", headers=a, params={"since": "last tuesday"})).status_code
        return some, edge, future, every, bad, full[n:]

    some, edge, future, every, bad, every_reads = run(monkeypatch, scenario)
    unreadable = {"h-none", "h-bad", "h-slashes"}
    assert {s["id"] for s in some["submissions"]} == {"h-5"} | unreadable
    assert some["oldest"] == "2024-12-08T10:00:00+00:00"
    assert {s["id"] for s in edge["submissions"]} == {"h-5", "h-60"} | unreadable
    assert {s["id"] for s in future["submissions"]} == unreadable
    assert {s["id"] for s in every["submissions"]} == {"h-2y", "h-60", "h-5"} | unreadable and "oldest" not in every
    assert "id" not in every_reads[0]  # without `since`, one read as before
    assert bad == 422
