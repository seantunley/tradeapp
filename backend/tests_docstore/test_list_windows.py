"""#1444. Get cover's Current valuations and Deal outcomes, read a page at a time: the same cars in the same order as the
app made of the whole list, whatever is searched and however it is sorted."""
import random
import re
from datetime import datetime, timedelta, timezone

import pytest
from test_api_core import URL, auth, run

import docstore
import governance
from core.car_name import car_name

pytestmark = pytest.mark.skipif(not URL, reason="DATABASE_URL not set")
NOW = datetime.now(timezone.utc)
NAMES = [("BMW", "3 SERIES (G20)", "320i"), ("SAAB", "9-3 2003 - 2011", "9-3 2.0T"), ("PORSCHE", "911", "911 CARRERA"),
         ("TOYOTA", "HILUX 2016 ON", "HILUX 2.4 GD-6"), ("TOYOTA", "HILUX 2016 ON", "HILUX 2.8 GD-6"), (None, None, None)]


def _ago(days):
    return (NOW - timedelta(days=days)).isoformat()


def _cars(n):
    pick = random.Random(1444).choice
    cars, covers = [], []
    for i in range(n):
        make, model, derivative = pick(NAMES)
        car = {"id": f"c{i:03}", "dealership_id": "DA", "dealer_id": pick(["ua", "gone"]), "make_name": make, "model_name": model,
               "derivative_name": derivative, "year": pick([2009, 2021, "2021", None]), "reference": pick([f"TA-{i}", f"ta-{i}-v2", None]),
               "vin": f"VIN{i:03}", "license_number": pick([f"CA {i}-7", f"ca{i} gp", "", None]), "mileage": pick([None, i % 7, 90000]),
               "price": pick([None, 5, 100, 99]), "status": pick(["priced", "priced", "pending", "declined"]),
               "created_at": _ago(pick([1, 2, 5, 20])), "feed_days": pick([None, 1, 7, 21])}
        if pick([True, False]):
            car["year_registered"] = pick([2010, 2020])
        if car["status"] != "pending":
            car["priced_at"] = pick([_ago(i % 80), _ago(i % 80).replace("+00:00", "Z")])
        done = pick([None, None, True, False])
        if done is not None:
            car["deal"] = {"done": done, "auto_expired": done is False and i % 2 == 0}
        cars.append(car)
        for j in range(pick([0, 0, 1, 3])):
            status = pick(["active", None, "declined", "cancelled"])
            covers.append({"id": f"o{i}-{j}", "submission_id": car["id"], "price_zar": pick([1000, 90, 90000]), "status": status,
                           "agent_user_id": "ub", "created_at": _ago(j + 1), "updated_at": _ago((i + j) % 9 / 3),
                           **({"declined_at": _ago(0.1 * j)} if status == "declined" else {})})
    base = {**cars[0], "deal": None, "status": "priced", "priced_at": _ago(1), "created_at": _ago(1), "reference": "TA-hidden"}
    others = [{**base, "id": "theirs", "dealership_id": "DB", "dealer_id": "ub"}, {**base, "id": "retracted", "retracted": True},
              {**base, "id": "moved", "dealership_id": "DB", "dealer_id": "ua"},  # my own car, now at another dealership
              {**base, "id": "old", "created_at": _ago(200), "priced_at": _ago(120)}]
    return cars + others, covers


def _title(car):
    year = car.get("year_registered")
    return car_name(car.get("year") if year is None else year, car.get("make_name"), car.get("model_name"), car.get("derivative_name"))


def _plate(car):
    return re.sub(r"[\s-]", "", car.get("license_number") or "").upper()


def _when(value):
    return datetime.fromisoformat(value) if value else None


def _as_the_app_did(rows, value=None, direction=1):
    """sortTableRows (mobile/src/redesign/Table.tsx): numbers in a text as numbers, nothing last, ties as they came."""
    if not value:
        return rows
    def key(row):  # noqa: E306
        v = value(row)
        return re.sub(r"\d+", lambda n: n[0].zfill(12), v.lower()) if isinstance(v, str) else v
    there, missing = [r for r in rows if value(r) not in (None, "")], [r for r in rows if value(r) in (None, "")]
    return (sorted(there, key=key) if direction == 1 else _reverse(there, key)) + missing


def _reverse(rows, key):
    return [r for k in sorted({key(r) for r in rows}, reverse=True) for r in rows if key(r) == k]


CURRENT = {"feed": lambda c: _when(c["feed_until"]), "activity": lambda c: _when(c["last_cover_at"]), "car": _title,
           "covers": lambda c: c["open_cover_count"], "top": lambda c: c["top_cover_zar"], "submitted": None}
OUTCOMES = {None: None, "car": _title, "ref": lambda c: (c["reference"] or "").strip(), "plate": _plate, "km": lambda c: c["mileage"],
            "priced": lambda c: _when(c["priced_at"]), "fig": lambda c: c["price"], "out": lambda c: c["auto_expired"]}


def _whole(monkeypatch, check):
    async def scenario(api, tokens, db):
        cars, covers = _cars(150)
        await db.submissions.delete_many({})
        await db.submissions.insert_many(cars)
        await db.cover_offers.insert_many(covers)

        async def read(path, body=None, who="a"):
            r = await (api.get(path, headers=auth(tokens[who])) if body is None else api.post(path, headers=auth(tokens[who]), json=body))
            assert r.status_code == 200, r.text[:300]
            return r.json()

        async def every(path, body):
            """The list as the app reads it: a page, then the next, each as long as the first."""
            rows, at = [], 0
            while at is not None:
                page = await read(path, {**body, "offset": at, "limit": 17})
                assert page["total"] >= len(page["submissions"]) and len(page["submissions"]) <= 17
                rows += page["submissions"]
                at = page["next_offset"]
            assert len(rows) == page["total"]
            return rows
        await check(db, read, every)
    run(monkeypatch, scenario)


def test_current_valuations_page_as_the_whole_list_did(monkeypatch):
    async def check(db, read, every):
        whole = (await read("/api/submissions/my?cover_activity=1&pictures=0"))["submissions"]
        rows = [c for c in whole if (c.get("deal") or {}).get("done") is None]
        assert len(rows) > 40 and any(c["status"] == "declined" for c in rows)
        assert any(_when(c["feed_until"]) < NOW for c in rows)  # past its days, and still sorted by them
        body = {"outcome": "progress", "current": True, "pictures": False}
        for sort, value in CURRENT.items():
            for direction in (1, -1) if value else (-1,):
                got = await every("/api/vehicle-page", {**body, "sort": sort, "direction": direction})
                assert [c["id"] for c in got] == [c["id"] for c in _as_the_app_did(rows, value, direction)], (sort, direction)
        assert {c["id"]: c for c in got} == {c["id"]: c for c in rows}  # the same rows, field for field
        for q in ("hilux 2.4", "TOYOTA  hilux", "2021 toyota hilux", "2016 on", "320I TA-1", " ta-1", "vin01", "ca 1", "1-7", "%", "saab 9-3 2.0t"):
            term = q.strip().lower()
            plate = re.sub(r"[\s-]", "", term).upper()
            want = {c["id"] for c in rows if term in " ".join([_title(c), c.get("reference") or "", c["vin"]]).lower()
                    or plate and plate in _plate(c)}
            assert {c["id"] for c in await every("/api/vehicle-page", {**body, "q": q})} == want, q
        assert not await every("/api/vehicle-page", {**body, "q": "ta-hidden"})
    _whole(monkeypatch, check)


def test_deal_outcomes_page_as_the_whole_list_did(monkeypatch):
    path = "/api/stats/deal-outcomes/page"

    async def check(db, read, every):
        whole = await read("/api/stats/deal-outcomes/list?pictures=0&snapshot=1")
        assert "moved" in [c["id"] for c in whole["pending"]] and min(whole["counts"].values()) > 17
        for bucket, sorts in (("pending", OUTCOMES), ("no_deal", {k: OUTCOMES[k] for k in ("out", "fig")}), ("deal_done", {None: None})):
            for sort, value in sorts.items():
                for direction in (1, -1):
                    got = await every(path, {"bucket": bucket, "sort": sort, "direction": direction})
                    assert got == _as_the_app_did(whole[bucket], value, direction), (bucket, sort, direction)
            first = await read(path, {"bucket": bucket})
            assert first["auto_expired"] == any(c["auto_expired"] for c in whole[bucket])
            assert all(first[k] == whole[k] for k in ("counts", "percentages", "period_days", "change_version"))
        for q in ("hilux 2.4", "vin01", " ta-1", "ca 1", "2021", "ta-hidden", "-"):
            term = q.strip().lower()
            plate = re.sub(r"[\s-]", "", term).upper()
            want = [c for c in whole["pending"] if term in f"{_title(c)} {c['reference'] or ''}".lower() or plate and plate in _plate(c)]
            assert await every(path, {"bucket": "pending", "q": q}) == want, q
        assert (await read(path, {"q": "nothing"}))["counts"] == whole["counts"]
        assert {c["id"] for c in await every(path, {"bucket": "pending"})}.isdisjoint({"theirs", "retracted", "old"})
        assert [c["id"] for c in (await read(path, {}, "b"))["submissions"]] == ["theirs", "moved"]
    _whole(monkeypatch, check)


def test_a_change_between_two_pages_shows(monkeypatch):
    """The app compares the versions, and reads its rows again when they differ (mobile useListWindow)."""
    monkeypatch.setattr(docstore, "AUDIT_HOOK", governance.change_entries)  # as at server start

    async def check(db, read, every):
        for path, body in (("/api/vehicle-page", {"outcome": "progress", "current": True, "sort": "top"}), ("/api/stats/deal-outcomes/page", {})):
            seen = await read(path, body)
            assert seen["change_version"] == (await read(path, {**body, "offset": 40}))["change_version"]
            for write in (lambda: db.submissions.insert_one({"id": path, "dealership_id": "DA", "status": "priced", "priced_at": _ago(0),
                                                             "created_at": _ago(0)}),
                          lambda: db.submissions.update_one({"id": path}, {"$set": {"deal.done": False}}),
                          lambda: db.submissions.delete_one({"id": path})):
                await write()
                now = await read(path, {**body, "offset": 40})
                assert now["change_version"] != seen["change_version"]
                seen = now
    _whole(monkeypatch, check)


def test_deal_outcomes_closes_expired_cars_first_and_is_for_dealers(monkeypatch):
    path = "/api/stats/deal-outcomes/page"

    async def scenario(api, tokens, db):
        await db.submissions.insert_one({"id": "late", "dealership_id": "DA", "dealer_id": "ua", "status": "priced",
                                         "priced_at": _ago(60), "created_at": _ago(60)})
        mine = auth(tokens["a"])
        kept = (await api.post(path, headers=mine, json={"snapshot": True})).json()
        assert "late" in [c["id"] for c in kept["submissions"]]
        swept = (await api.post(path, headers=mine, json={"bucket": "no_deal"})).json()
        assert swept["counts"] == {**kept["counts"], "pending": kept["counts"]["pending"] - 1, "no_deal": kept["counts"]["no_deal"] + 1}
        assert [(c["id"], c["auto_expired"]) for c in swept["submissions"]] == [("late", True)] and swept["auto_expired"]
        refused = [(await api.post(path, headers=h, json=b)).status_code for h, b in (
            (None, {}), (auth(tokens["admin"]), {}), (mine, {"limit": 201}), (mine, {"sort": "submitted"}), (mine, {"q": "x" * 161}))]
        assert refused == [401, 403, 422, 422, 422]
    run(monkeypatch, scenario)
