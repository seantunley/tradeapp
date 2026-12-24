"""#1054: a regional manager looks at the cars of a dealership in their scope, and changes nothing. Cars outside the
scope answer as if they don't exist, a car goes through the allowlist, and only its main photos open."""
import json
from datetime import datetime, timedelta, timezone

from test_api_core import auth, pytestmark, run  # noqa: F401
from test_open_car_fast import DISC, FRONT

CARS, CAR = "/api/admin/dealer-directory/cars", "/api/admin/dealer-directory/car"
PRIVATE = ["8001015009087", "0821234567", "seller@example.com", "Agent Smith", "SECRET-NOTE", "outvin", "kredo", "supplier-link",
           "399000", "CA 123"]  # ID number, phone, email, the covering agent, notes, suppliers, My Offer, the plate


def _days_ago(n):
    return (datetime.now(timezone.utc) - timedelta(days=n)).isoformat()


async def _regional(db):
    import server
    await db.dealer_groups.insert_one({"id": "G", "name": "North", "dealership_ids": ["DB"]})
    await db.users.update_one({"id": "ua"}, {"$set": {"role": "regional_manager", "reporting_group_id": "G", "reporting_mode": "group",
                                                       "is_cover_agent": True, "is_manager": True}})
    return auth(server.sign_token("ua", "a@example.com", "regional_manager", amr=("pwd", "otp")))


async def _cars(db):
    await db.submissions.update_one({"id": "sub-b"}, {"$set": {
        "status": "priced", "price": 250000, "tu_values_trade": 250000, "tu_values_retail": 290000, "tu_values_fetched_at": _days_ago(1),
        "photos": {"front": FRONT}, "license_disk_photo": DISC, "license_number": "CA 123", "cosmetic_condition": 8,
        "dealer_phone": "0821234567", "dealer_email": "seller@example.com", "id_number": "8001015009087", "price_notes": "SECRET-NOTE",
        "reconditioning_items": [{"category": "Tyres", "area": "call 0821234567", "amount_zar": 4000, "supplier_id": "supplier-link"}],
        "outvin_spec": {"status": "ok"}, "reports": {"kredo_cartrust": {"status": "ok", "report_url": "supplier-link"}},
        "deal": {"done": True, "sold": True, "sale_price_zar": 260000, "dealer_offer_zar": 399000, "notes": "SECRET-NOTE",
                 "buyer": {"kind": "cover", "cover_id": "c1"}}}})
    base = {"dealership_id": "DB", "dealer_id": "ub", "status": "priced", "make_name": "VW", "model_name": "Polo"}
    await db.submissions.insert_many([
        {**base, "id": "none", "created_at": _days_ago(3), "deal": {"done": False, "no_deal_reason": "Kept the car"}},
        {**base, "id": "open", "created_at": _days_ago(4)},
        {**base, "id": "closed", "created_at": _days_ago(5), "deal": {"done": False, "auto_expired": True}},
        {**base, "id": "older", "created_at": _days_ago(45)},
        {**base, "id": "draft", "created_at": _days_ago(2), "status": "draft"},
        {**base, "id": "replaced", "created_at": _days_ago(2), "retracted": True},
        {**base, "id": "elsewhere", "created_at": _days_ago(2), "dealership_id": "DA"}])
    await db.users.insert_one({"id": "uc", "email": "agent@example.com", "role": "dealer", "dealership_id": "DA",
                               "dealer_info": {"first_name": "Agent", "last_name": "Smith", "phone": "0821234567"}})
    await db.cover_offers.insert_many([
        {"id": "c1", "submission_id": "sub-b", "agent_user_id": "uc", "price_zar": 260000, "status": "accepted", "created_at": _days_ago(1), "notes": "SECRET-NOTE"},
        # c1 is an older offer that records no dealership: it falls back to where the agent is now (A Motors). c2 was given
        # for B Motors (a branch the agent or a group manager acted for) and the agent has since moved: it stays B Motors.
        {"id": "c2", "submission_id": "sub-b", "agent_user_id": "uc", "agent_dealership_id": "DB", "price_zar": 270000,
         "status": "declined", "created_at": _days_ago(1)}])


def test_cars_in_scope_match_the_report_and_a_car_keeps_private_things_private(monkeypatch, sent):
    async def scenario(api, tokens, db):
        from core import photo_store
        headers = await _regional(db)
        await _cars(db)

        async def ids(**params):
            got = await api.get(CARS, headers=headers, params={"dealership_id": "DB", **params})
            assert got.status_code == 200 and "no-store" in got.headers["cache-control"], got.text
            return [c["id"] for c in got.json()["cars"]]

        assert await ids() == ["sub-b", "none", "open", "closed"]
        assert await ids(days=60) == ["sub-b", "none", "open", "closed", "older"]
        assert [await ids(outcome=o) for o in ("deal", "none", "open")] == [["sub-b"], ["none"], ["open", "closed"]]
        report = (await api.get("/api/admin/dealer-directory/analytics", headers=headers)).json()["current"]
        assert (report["submissions"], report["deals_done"], report["no_deal"], report["unanswered"]) == (4, 1, 1, 2)

        listed = await api.get(CARS, headers=headers, params={"dealership_id": "DB"})
        first = listed.json()["cars"][0]
        assert first["covers"] == 1 and first["highest_cover_zar"] == 260000 and first["tu_values_trade"] == 250000
        assert first["outcome"] == {"kind": "deal", "buyer": "cover", "sale_price_zar": 260000}

        for moved in (False, True):  # the photos on the record, then in the photo store as links
            if moved:
                await photo_store.move_existing()
            opened = await api.get(CAR, headers=headers, params={"id": "sub-b"})
            assert opened.status_code == 200, opened.text
            car, covers = opened.json()["car"], opened.json()["covers"]
            assert set(car["photos"]) == {"front"} and car["cosmetic_condition"] == 8 and car["outcome"]["kind"] == "deal"
            assert [(c["dealership"], c["price_zar"], c["status"], c.get("bought")) for c in covers] == [
                ("B Motors", 270000, "declined", None), ("A Motors", 260000, "accepted", True)]
            assert car["reconditioning_items"] == [{"category": "Tyres", "area": "call [hidden]", "amount_zar": 4000}]
            text = (listed.text + json.dumps({**car, "photos": None}) + json.dumps(covers)).lower()
            assert not [p for p in PRIVATE if p.lower() in text]
            assert DISC not in opened.text
        seen = [e async for e in db.audit_events.find({"event": "regional_manager.car_viewed"})]
        assert len(seen) == 2 and {(e["entity_id"], e["dealership_id"]) for e in seen} == {("sub-b", "DB")}

        link = car["photos"]["front"]
        assert (await api.get(link)).headers["content-type"] == "image/webp"
        trips = {}
        for path, params in ((CARS, {"dealership_id": "DB"}), (CAR, {"id": "sub-b"})):
            sent.clear()
            await api.get(path, headers=headers, params=params)
            trips[path] = len(sent)
        # Sign-in, the scope, which cars, those cars and their covers; and a car, its photos and covers, the audit entry (#1444).
        assert trips[CARS] <= 4 and trips[CAR] <= 5, trips
        # A link already handed out stops working when the car is replaced, deleted or goes back to a draft.
        for field, value, restore in (("retracted", True, {"$unset": {"retracted": ""}}),
                                      ("deleted_at", "2026-12-01T00:00:00+00:00", {"$unset": {"deleted_at": ""}}),
                                      ("status", "draft", {"$set": {"status": "priced"}})):
            await db.submissions.update_one({"id": "sub-b"}, {"$set": {field: value}})
            assert (await api.get(link)).status_code == 404, field
            assert (await api.get(CAR, headers=headers, params={"id": "sub-b"})).status_code == 404, field
            await db.submissions.update_one({"id": "sub-b"}, restore)
        assert (await api.get(link)).status_code == 200
        disc =(await api.get("/api/submissions/sub-b/media", headers=auth(tokens["b"]))).json()["media"]["license_disk_photo"]
        disc_hash = disc.split("?")[0].rsplit("/", 1)[1]
        from core import jwt_keys
        from core.auth import sign_photo_grant
        session = jwt_keys.decode(headers["Authorization"].split()[1])

        def signed(path):
            return f"{path}?access_token={sign_photo_grant(path, session, {'id': 'ua'})}"
        assert (await api.get(signed(f"/api/submissions/sub-b/photos/{disc_hash}"))).status_code == 404  # never the disc
        assert (await api.get(signed("/api/submissions/sub-b/people/uc/photos/" + "0" * 40))).status_code == 403  # no other document
        # Out of scope from now on: the list, the car and the link already handed out.
        await db.dealer_groups.update_one({"id": "G"}, {"$set": {"dealership_ids": []}})
        assert (await api.get(CARS, headers=headers, params={"dealership_id": "DB"})).status_code == 404
        assert (await api.get(CAR, headers=headers, params={"id": "sub-b"})).status_code == 404
        assert (await api.get(link)).status_code == 403
    run(monkeypatch, scenario)


def test_the_list_is_the_reports_cohort_whatever_form_a_date_is_in(monkeypatch):
    """The list and the performance report count the same cars, also for legacy and odd stamps (#1054 review): a car with
    no created_at, a stamp with an offset, one just inside or outside the period, one in the future, an unreadable one."""
    async def scenario(api, tokens, db):
        headers = await _regional(db)
        now = datetime.now(timezone.utc)

        def at(delta, offset_hours=0):  # the instant now + delta, written with a UTC offset
            zone = timezone(timedelta(hours=offset_hours))
            return (now + delta).astimezone(zone).isoformat()

        base = {"dealership_id": "DB", "dealer_id": "ub", "status": "priced", "make_name": "VW", "model_name": "Polo"}
        cars = {  # id: (what is stored, in the 30 days?)
            "legacy": ({"submitted_at": at(-timedelta(days=2))}, True),                         # no created_at at all
            "empty": ({"created_at": "", "submitted_at": at(-timedelta(days=2))}, True),
            "plain": ({"created_at": at(-timedelta(days=2))}, True),
            "east in": ({"created_at": at(-timedelta(days=29, hours=23), +2)}, True),
            "west in": ({"created_at": at(-timedelta(days=29, hours=23), -5)}, True),          # its clock reads before the cut-off
            "east out": ({"created_at": at(-timedelta(days=30, hours=1), +2)}, False),         # its clock reads after it
            "west out": ({"created_at": at(-timedelta(days=30, hours=1), -5)}, False),
            "future": ({"created_at": at(timedelta(days=2))}, False),
            "unreadable": ({"created_at": "garbage"}, False),
            "no date": ({}, False),
            "deleted": ({"created_at": at(-timedelta(days=2)), "deleted_at": "2026-12-01T00:00:00+00:00"}, False),
            "not deleted": ({"created_at": at(-timedelta(days=2)), "deleted_at": ""}, True),   # an empty marker is not a deletion
            "draft": ({"created_at": at(-timedelta(days=2)), "status": "draft"}, False),
            "replaced": ({"created_at": at(-timedelta(days=2)), "retracted": True}, False),
            "deal": ({"created_at": at(-timedelta(days=3)), "deal": {"done": True}}, True),
            "none": ({"created_at": at(-timedelta(days=3)), "deal": {"done": False}}, True),
            "expired": ({"created_at": at(-timedelta(days=3)), "deal": {"done": False, "auto_expired": True}}, True),
        }
        await db.submissions.insert_many([{**base, "id": k, **v} for k, (v, _) in cars.items()])

        async def ids(**params):
            seen, offset = [], 0
            while offset is not None:  # every page
                got = await api.get(CARS, headers=headers, params={"dealership_id": "DB", "offset": offset, **params})
                assert got.status_code == 200, got.text
                seen += [c["id"] for c in got.json()["cars"]]
                offset = got.json()["next_offset"]
            return seen

        listed = await ids()
        assert sorted(listed) == sorted([k for k, (_, inside) in cars.items() if inside] + ["sub-b"])
        report = (await api.get("/api/admin/dealer-directory/analytics", headers=headers)).json()["current"]
        assert report["submissions"] == len(listed)
        deals, none, open_ = await ids(outcome="deal"), await ids(outcome="none"), await ids(outcome="open")
        assert (report["deals_done"], report["no_deal"], report["unanswered"]) == (len(deals), len(none), len(open_))
        assert (deals, none) == (["deal"], ["none"]) and "expired" in open_
    run(monkeypatch, scenario)


def test_nothing_outside_the_scope_and_nothing_can_be_changed(monkeypatch):
    async def scenario(api, tokens, db):
        import re

        import server
        headers = await _regional(db)
        await _cars(db)
        answers = [await api.get(CAR, headers=headers, params={"id": i}) for i in ("elsewhere", "draft", "replaced", "no-such-car")]
        assert {(r.status_code, r.text) for r in answers} == {(404, answers[0].text)}
        assert (await api.get(CARS, headers=headers, params={"dealership_id": "DA"})).status_code == 404
        # The cars are for regional managers: an administrator has their own screens, and a dealer with reporting sees totals.
        await db.users.update_one({"id": "ub"}, {"$set": {"reporting_group_id": "G", "reporting_mode": "group"}})
        for who in ("admin", "b"):
            for path, params in ((CARS, {"dealership_id": "DB"}), (CAR, {"id": "sub-b"})):
                assert (await api.get(path, headers=auth(tokens[who]), params=params)).status_code == 403
        # Every other route about a car refuses a regional manager before it looks at the request: reads and writes.
        before = await db.submissions.find_one({"id": "sub-b"})
        walked = 0
        for path, methods in server.app.openapi()["paths"].items():
            if not re.search(r"submission|cover|vehicle|report|stock|deal", path) or path.startswith("/api/admin/dealer-directory"):
                continue
            url = re.sub(r"\{sub_id\}|\{id\}", "sub-b", path)
            url = re.sub(r"\{[^}]+\}", "c1", url)
            for method in map(str.upper, methods):
                body = {} if method != "GET" else None
                r = await api.request(method, url, headers=headers, json=body)
                if r.status_code == 200:  # a public route (the make catalogue): the same without signing in
                    r = await api.request(method, url, json=body)
                    assert r.status_code == 200, (method, path)
                    continue
                assert r.status_code in (401, 403, 404, 422) and "TA-9" not in r.text, (method, path, r.status_code)
                walked += r.status_code == 403
        assert walked > 60
        assert await db.submissions.find_one({"id": "sub-b"}) == before
    run(monkeypatch, scenario)
