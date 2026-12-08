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
            "status": "priced", "priced_at": _ago(1), "tu_values_trade": 150000, "mm_code": "04012345",
            "derivative_name": "1.0 TSI", "submitted_by_name": "Ann", "company_name": "B Motors", "unseen": False,
            "dealer_offer_zar": 140000, "mechanical_condition": 8, "license_number": "CA123456", "deal": {"done": None},
            "reconditioning_items": [{"amount_zar": 4000}]}})
        b, admin = auth(tokens["b"]), auth(tokens["admin"])
        return {
            "my": (await api.get("/api/submissions/my", headers=b)).json()["submissions"],
            "history": (await api.get("/api/history", headers=b)).json()["submissions"],
            "admin history": (await api.get("/api/history", headers=admin)).json()["submissions"],
            "admin": (await api.get("/api/admin/submissions", headers=admin)).json()["submissions"],
        }

    out = run(monkeypatch, scenario)
    for name, rows in out.items():
        row = next(r for r in rows if r["id"] == "sub-b")
        assert SHOWN <= set(row), (name, SHOWN - set(row))
        assert not HEAVY & set(row), (name, HEAVY & set(row))
        assert row["front_photo"] == "data:image/jpeg;base64,QQ==" and row["bucket"] == "priced"
    assert out["my"][0]["recon_total_zar"] == 4000  # worked out from the items when no total is stored
    assert out["my"][0]["condition_mechanical"] == 8
    assert {"dealer_email", "dealer_name"} <= set(out["admin history"][0])



def _spy_list_reads(monkeypatch, dated: list | None = None) -> list:
    """The filters of the full (list-field) reads of submissions (those carrying `thumbnail`); with `dated`, the ids of
    the cars whose dates My submissions read (its _BUCKET_FIELDS read)."""
    import docstore
    from routes.submissions import _BUCKET_FIELDS
    seen, orig = [], docstore.Collection.find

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
        monkeypatch.setitem(docstore.DERIVED, "submissions", deals._derive_list_until)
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
        assert all(isinstance(v, str) for v in stored.values()) and stored["retracted"] == deals.LIST_GONE
        assert stored["old pending"] == stored["words"] == deals.LIST_NEVER
        assert set(dated) == shown  # archived and retracted: not even their dates are read
    else:
        assert set(stored.values()) == {None} and set(dated) == shown | ARCHIVED | {"retracted"}  # judged by dates


def test_list_until_follows_every_write_and_the_clock(monkeypatch):
    """A car crossing the archive line leaves the list as the clock passes its list_until (no write needed), and a
    write that changes its status or dates moves list_until with it: priced, re-dated, retracted, un-retracted."""
    import asyncio

    async def scenario(api, tokens, db):
        from core import deals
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
        return r, deals

    r, deals = run(monkeypatch, scenario)
    assert r["before"] == {"edge", "w"} and r["w pending"] == deals.LIST_NEVER and r["edge until"] > _ago(0.01)
    assert r["after"] == {"w"}
    assert r["w priced"] < _ago(59)  # 30 days after loading: long past
    assert r["w recent"] == {"w"}
    assert r["w retracted"] == (deals.LIST_GONE, set())
    assert r["w back"] == {"w"}


def test_backfill_sets_list_until_in_batches_and_is_safe_to_rerun(monkeypatch):
    import docstore

    async def scenario(api, tokens, db):
        from core import deals
        monkeypatch.delitem(docstore.DERIVED, "submissions")
        await db.submissions.insert_many([{"id": f"b{i}", "dealership_id": "DA", "dealer_id": "ua", "status": "priced",
                                           "created_at": _ago(90 if i % 2 else 2)} for i in range(5)])
        refused = None
        try:
            await deals.backfill_list_until()
        except RuntimeError:
            refused = True  # never runs where writes don't work it out
        monkeypatch.setitem(docstore.DERIVED, "submissions", deals._derive_list_until)
        first = await deals.backfill_list_until(batch=2)
        again = await deals.backfill_list_until(batch=2)
        stored = {s["id"]: s.get("list_until") for s in await db.submissions.find(
            {}, {"_id": 0, "id": 1, "list_until": 1, "status": 1, "created_at": 1}).to_list(None)}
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
