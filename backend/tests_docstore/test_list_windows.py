"""#1444. Get cover's Current valuations, Deal outcomes and Cover deadlines, read a page at a time: the same cars in the same
order as the app made of the whole list, whatever is searched and however it is sorted."""
import random
import re
from datetime import datetime, timedelta, timezone
from urllib.parse import urlencode

import pytest
from test_api_core import URL, auth, run
from test_cover_history_cost import BASE, ambiguous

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
        offer = random.Random(f"offer{i}").choice  # My offer (#1609): the deal's, else an older car's own field
        car["dealer_offer_zar"] = offer([None, None, 7, 100, 98000])
        if offer([True, False]):
            car["deal"] = {**(car.get("deal") or {}), "dealer_offer_zar": offer([None, 90, 100, 100.5])}
        cars.append(car)
        for j in range(pick([0, 0, 1, 3])):
            status = pick(["active", None, "declined", "cancelled"])
            covers.append({"id": f"o{i}-{j}", "submission_id": car["id"], "price_zar": pick([1000, 90, 90000]), "status": status,
                           "agent_user_id": "ub", "created_at": _ago(j + 1), "updated_at": _ago((i + j) % 9 / 3),
                           **({"declined_at": _ago(0.1 * j)} if status == "declined" else {})})
    base = {**cars[0], "deal": None, "status": "priced", "priced_at": _ago(1), "created_at": _ago(1), "reference": "TA-hidden"}
    others = [{**base, "id": "theirs", "dealership_id": "DB", "dealer_id": "ub"}, {**base, "id": "retracted", "retracted": True},
              {**base, "id": "moved", "dealership_id": "DB", "dealer_id": "ua"},  # my own car, loaded at another dealership: it stays there (#1612)
              {**base, "id": "old", "created_at": _ago(200), "priced_at": _ago(120)}]
    return cars + others, covers


def _offer(car):
    offer = (car.get("deal") or {}).get("dealer_offer_zar")
    return car.get("dealer_offer_zar") if offer is None else offer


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
           "covers": lambda c: c["open_cover_count"], "top": lambda c: c["top_cover_zar"], "submitted": None, "val": lambda c: _offer(c)}
OUTCOMES = {None: None, "car": _title, "ref": lambda c: (c["reference"] or "").strip(), "plate": _plate, "km": lambda c: c["mileage"],
            "priced": lambda c: _when(c["priced_at"]), "fig": lambda c: c["dealer_offer_zar"], "out": lambda c: c["auto_expired"]}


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

        async def every(path, body, who="a"):
            """The list as the app reads it: a page, then the next, each as long as the first."""
            rows, at = [], 0
            while at is not None:
                page = await read(path, {**body, "offset": at, "limit": 17}, who)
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
        assert "moved" not in [c["id"] for c in whole["pending"]] and min(whole["counts"].values()) > 17
        kept = {c["id"]: c for c in await db.submissions.find({}, {"_id": 0}).to_list(None)}
        shown = {c["id"]: c["dealer_offer_zar"] for rows in (whole["pending"], whole["deal_done"], whole["no_deal"]) for c in rows}
        assert shown == {i: _offer(kept[i]) for i in shown} and any(shown.values())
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


GROUPS = ("soon", "later", "off", "unknown", "history")


def _deadline_rows(history, standing, now):
    """What the app made of the two whole lists (feedDeadlines.ts before #1444)."""
    held = {c["my_cover"]["id"] for c in standing}
    ends = {c["my_cover"]["id"]: _when(c.get("open_until")) for c in history}

    def group(row):
        end = ends[row["my_cover"]["id"]]
        if row["my_cover"]["id"] not in held:
            return "history"
        return "unknown" if end is None else "off" if end <= now else "soon" if end - now <= timedelta(days=1) else "later"
    far = datetime.max.replace(tzinfo=timezone.utc)
    rows = sorted(history, key=lambda c: ends[c["my_cover"]["id"]] or far)
    return [(name, c) for name in GROUPS for c in rows if group(c) == name]


@pytest.mark.parametrize("desk", [False, True])
def test_cover_deadlines_page_as_the_whole_list_did(monkeypatch, desk):
    monkeypatch.setenv("TRADING_DESK_ENABLED", "1")
    monkeypatch.delenv("TRADING_DESK_DEALERSHIPS", raising=False)
    path, old = ("/api/trading-desk/deadlines", "/api/trading-desk/deadlines") if desk else ("/api/cover/deadlines", "/api/cover/mine")

    async def check(db, read, every):
        await db.users.update_one({"id": "ub"}, {"$set": {"is_cover_agent": True}})
        await db.dealerships.update_one({"id": "DA"}, {"$set": {"province": "Gauteng"}})
        cars = await db.submissions.find({}, {"_id": 0, "id": 1, "year": 1, "license_number": 1}).to_list(None)
        plates = {car["id"]: _plate(car) for car in cars}
        pick = random.Random(7).choice
        for n, car in enumerate(cars):
            await db.submissions.update_one({"id": car["id"]}, {"$set": {
                "year_of_production": car["year"] if isinstance(car["year"], int) else None, **(pick([
                    {}, {}, {}, {}, {}, {"cover_relisted_at": _ago(0.5)}, {"created_at": _ago(6.5), "feed_days": 7}, {"created_at": _ago(80)},
                    {"created_at": None, "status": "pending"}, {"retracted": True}, {"resubmit_in_progress": "new"}, {"dealership_id": "DB"},
                    {"derivative_name": "call 082 123 4567", "status": "pending", "deal": None, "retracted": False}]) if n < 150 else {})}})
        for offer in await db.cover_offers.find({}, {"_id": 0, "id": 1}).to_list(None):
            await db.cover_offers.update_one({"id": offer["id"]}, {"$set": pick([{}, {}, {"agent_dealership_id": "DB"}, {"agent_dealership_id": "DX"},
                                                                                {"status": "accepted"}, {"agent_user_id": "ua"}])})
        history, page = [], {"has_more": True}
        while page["has_more"]:
            page = await read(f"{old}?all=1&limit=50&pictures=0&page={len(history) // 50}", who="b")
            history += page["submissions"] + [None] * (50 - len(page["submissions"]))
        standing = (await read(f"{old}?pictures=0", who="b"))["submissions"]
        rows = _deadline_rows([c for c in history if c], standing, datetime.now(timezone.utc))
        assert {name for name, _ in rows} == set(GROUPS)

        got = await every(path, {}, "b")
        assert [(c["group"], c["my_cover"]["id"]) for c in got] == [(name, c["my_cover"]["id"]) for name, c in rows]
        for mine, (_, was) in zip(got, rows):  # the same facts in each row
            card = mine.keys() - {"my_cover", "group"}
            assert {k: mine[k] or None for k in card} == {k: was.get(k) or None for k in card}
            assert all(mine["my_cover"][k] == (was["my_cover"].get(k) or (k == "status" and "active")) for k in mine["my_cover"])

        def figure(names, status=None):
            of = [c["my_cover"]["price_zar"] for name, c in rows if name in names and status in (None, c["my_cover"].get("status"))]
            return {"count": len(of), "value": sum(of)}
        first = await read(path, {}, "b")
        assert first["figures"] == {"standing": figure(GROUPS[:4]), "soon": figure(["soon"]), "off": figure(["off"]),
                                    "accepted": figure(GROUPS, "accepted")}
        assert first["facets"] == {"all": len(rows), "standing": figure(GROUPS[:4])["count"], "history": figure(["history"])["count"]}
        left = [_when(c["open_until"]) - timedelta(days=name == "later") for name, c in rows if name in ("soon", "later")]
        assert _when(first["changes_at"]) == min(left)

        for q in ("", "hilux 2.4", "2021 toyota hilux", "TA-1", "gauteng", "ta-12 gau", "ca 1", "1-7", "%", "[hidden]", "082 123"):
            for only in ("all", "standing", "history"):
                term = q.strip().lower()
                plate = re.sub(r"[\s-]", "", term).upper()
                want = [(name, c) for name, c in rows if only == "all" or (name == "history") == (only == "history")]
                if q:
                    want = [(name, c) for name, c in want if term in " ".join([_title({**c, "year": c.get("year_of_production")}),
                            c.get("reference") or "", c.get("dealership_province") or ""]).lower()
                            or plate and plate in plates[c["id"]]]
                got = await every(path, {"q": q, "filter": only}, "b")
                assert [c["my_cover"]["id"] for c in got] == [c["my_cover"]["id"] for _, c in want], (q, only)
                page = await read(path, {"q": q, "filter": only, "limit": 1}, "b")
                assert page["groups"] == {g: sum(name == g for name, _ in want) for g in GROUPS}
                assert (page["facets"], page["figures"]) == (first["facets"], first["figures"])  # of all of them, whatever is searched
        assert any("[hidden]" in (c["derivative_name"] or "") for _, c in rows)
    _whole(monkeypatch, check)


@pytest.mark.parametrize("path", ["/api/cover/deadlines", "/api/trading-desk/deadlines"])
def test_cover_deadlines_count_no_cover_whose_car_or_agent_is_unclear(monkeypatch, path):
    """Two older cars with one ID made one cover of R12 count as two, each with either car's details (#1525 review)."""
    monkeypatch.setenv("TRADING_DESK_ENABLED", "1")
    monkeypatch.delenv("TRADING_DESK_DEALERSHIPS", raising=False)

    async def scenario(api, tokens, db):
        await ambiguous(db)
        await db.cover_offers.insert_many([
            {**BASE, "id": "zz", "agent_user_id": "u\x00a", "submission_id": "sub-b"},
            {**BASE, "id": "zy", "submission_id": "sub\x00-b"}, {**BASE, "id": "zx", "submission_id": "raw", "agent_dealership_id": "D\x00A"}])
        rows, at = [], 0
        while at is not None:
            for q in ("", "vw"):
                r = await api.post(path, headers=auth(tokens["a"]), json={"offset": at, "limit": 1, "q": q})
                assert r.status_code == 200, r.text[:300]
                page = r.json()
                assert (page["total"], sum(page["groups"].values())) == ((1, 1) if q else (2, 2))
                assert page["facets"]["all"] == 2 and page["facets"]["standing"] + page["facets"]["history"] == 2
                assert page["figures"]["standing"] == {"count": page["facets"]["standing"], "value": 12 * page["facets"]["standing"]}
                rows += [] if q else page["submissions"]
                at = at if q else page["next_offset"]
                if at is None:
                    break
        assert sorted((c["id"], c["my_cover"]["id"], c["make_name"], c["my_cover"]["price_zar"]) for c in rows) == [
            ("raw", "b", "A\x00B", 12), ("sub-b", "c", "VW", 12)]
    run(monkeypatch, scenario)


def test_receiving_pages_by_latest_activity_as_when_every_cover_was_read(monkeypatch):
    monkeypatch.setenv("TRADING_DESK_ENABLED", "1")
    monkeypatch.delenv("TRADING_DESK_DEALERSHIPS", raising=False)
    from core.deals import deal_open
    from routes.trading_desk import EARLIEST, _summarize

    async def check(db, read, every):
        pick = random.Random(3).choice
        for offer in await db.cover_offers.find({}, {"_id": 0, "id": 1}).to_list(None):
            made, changed = _ago(pick([1, 2, 3.5])), _ago(pick([0.2, 0.7, 1]))
            await db.cover_offers.update_one({"id": offer["id"]}, {"$set": {
                "created_at": pick([made, made, made, NOW.date().isoformat(), "never", None]), "updated_at": pick([changed, changed, made]),
                "history": pick([None, [], [None], [{"at": made, "price_zar": 5}], [{"at": made, "price_zar": 5}, {"at": _ago(0.9), "price_zar": 1000}]]),
                "last_price_change": pick([None, None, {"at": changed, "previous": 5, "amount": 6}, {"at": _ago(0.8), "previous": 5, "amount": 6},
                                           {"at": changed, "previous": 6, "amount": 6}, {"at": _ago(9), "previous": 5, "amount": 6}])}})
        covers, want = await db.cover_offers.find({}, {"_id": 0}).to_list(None), []
        for car in await db.submissions.find({"dealership_id": "DA"}, {"_id": 0}).to_list(None):
            if deal_open(car):
                facts = _summarize([c for c in covers if c["submission_id"] == car["id"]])
                want.append(((_when((facts["latest"] or {}).get("at")) or _when(car["created_at"]) or EARLIEST, car["id"]), facts))
        want.sort(key=lambda row: row[0], reverse=True)
        rows, after = [], ""
        while after is not None:
            page = await read(f"/api/trading-desk/receiving?limit=17&pictures=0{after}")
            rows += page["submissions"]
            after = page["next"] and "&" + urlencode(page["next"])
        assert len(rows) > 40 and [r["id"] for r in rows] == [sid for (_, sid), _ in want]
        for row, (_, facts) in zip(rows, want):
            shown = {k: row[k] and {f: v for f, v in row[k].items() if f not in ("dealer", "agent")} for k in ("top", "latest", "latest_placement", "latest_revision")}
            assert {**shown, "open_cover_count": row["open_cover_count"], "activity_complete": row["activity_complete"],
                    "open_amounts": [tuple(pair) for pair in row["open_amounts"]]} == facts
            assert not facts["latest"] or row["latest"]["dealer"] == "B Motors"
    _whole(monkeypatch, check)


def test_a_change_between_two_pages_shows(monkeypatch):
    """The app compares the versions, and reads its rows again when they differ (mobile useListWindow)."""
    monkeypatch.setattr(docstore, "AUDIT_HOOK", governance.change_entries)  # as at server start

    async def check(db, read, every):
        await db.users.update_one({"id": "ua"}, {"$set": {"is_cover_agent": True}})
        for path, body in (("/api/vehicle-page", {"outcome": "progress", "current": True, "sort": "top"}), ("/api/stats/deal-outcomes/page", {}),
                           ("/api/cover/deadlines", {})):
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
