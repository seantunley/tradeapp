"""The warning when the car picked doesn't match its VIN (#1044): what it says, when it stays quiet, that it never blocks
a car or pays for a lookup, and that every mismatch saved is on the record and the audit trail."""
import asyncio
from datetime import datetime, timedelta, timezone

import pytest

from test_api_core import auth, pytestmark, run  # noqa: F401  (pytestmark: skip without a database)
from test_business_events import _with_trail

GOLF = "WVWZZZAUZEW000001"  # the 10th character, E: 2014
CAR = {"make": "VOLKSWAGEN", "model": "GOLF VII", "derivative": "1.4 TSI", "fuel_type": "Petrol", "transmission": "Manual",
       "year_of_production": 2014, "year_registered": 2014, "manual_entry": True, "colour": "White", "photos": {},
       "mileage": 50000, "unseen": True, "vin": GOLF}


@pytest.mark.parametrize("vin, near, year", [
    (GOLF, 2011, 2014),                 # Volkswagen: 10th
    ("AFAPXXMJ2PEK00001", 2014, 2014),  # Ford South Africa: 11th (the 10th is the month letter's place)
    ("KMHXXXXXXA0000001", 2010, 2010),
    ("KMHXXXXXXA0000001", 1985, 1980),  # the same letter, 30 years earlier
    ("WVWZZZ1KZZW000001", 2014, None),  # Z is no year
    ("WVWZZZ1KZ0W000001", 2014, None),  # nor is 0
    ("WBAXXXXXXE0000001", 2014, None),  # BMW writes something else there
    ("AHTXXXXXXE0000001", 2014, None),  # and Toyota
])
def test_the_year_a_vin_names(vin, near, year):
    from core.vin_match import vin_year
    if vin.startswith("AFA"):
        assert vin[10] == "E"
    assert vin_year(vin, near) == year


def test_the_warning_and_when_it_stays_quiet(monkeypatch):
    async def scenario(api, tokens, db):
        now = datetime.now(timezone.utc)
        await db.vehicle_specs.insert_many([
            {"id": "s1", "mm_code": "64070100", "make": "VOLKSWAGEN", "model": "GOLF VII", "derivative": "GOLF VII 1.4 TSI", "year_of_production": 2014},
            {"id": "s2", "mm_code": "64070100", "make": "VOLKSWAGEN", "model": "GOLF VII", "derivative": "GOLF VII 1.4 TSI", "year_of_production": 2015}])
        await db.tu_lookup_log.insert_many([
            {"id": "l1", "user_id": "ua", "dealership_id": "DA", "vin": GOLF, "mm_code": "064070100", "mm_used": None,  # a leading zero
             "timestamp": now - timedelta(minutes=2)}])  # asked by the VIN alone

        async def says(token="a", **over):
            body = {k: {**CAR, **over}[k] for k in ("vin", "make", "model", "year_of_production", "manual_entry")}
            r = await api.post("/api/vehicles/vin-check", headers=auth(tokens[token]), json=body)
            assert r.status_code == 200, r.text
            return [p["text"] for p in r.json()["problems"]]

        pick = {"manual_entry": False}
        return {
            "same": await says(), "spaces, lower case": await says(vin=" wvwzzz auzew 000001 "),
            "year": await says(year_of_production=2011), "one year": await says(year_of_production=2013),
            "two years": await says(year_of_production=2016),
            "model": await says(**pick, model="POLO"), "model typed": await says(model="Polo Vivo"),
            "typed another way": await says(model="Golf 7"),
            "picked": await says(**pick), "another person's lookup": await says("b", **pick, model="POLO"),
            "make": await says(make="AUDI", model="A3"), "both": await says(**pick, model="POLO", year_of_production=2011),
            "shared code": await says(vin="MA3XXXXXXXX000001", make="TOYOTA", model="STARLET"),
            "unknown maker": await says(vin="ZZZZZZAUZEW000001", year_of_production=2000),
            "no VIN": await says(vin="TBC"), "half a VIN": await says(vin="WVWZZZ"),
            "signed out": (await api.post("/api/vehicles/vin-check", json=CAR)).status_code,
            "lookups": await db.tu_lookup_log.count_documents({}),
        }

    r = run(monkeypatch, scenario)
    year, model = "The VIN says 2014. You picked 2011.", "TransUnion says this is a VOLKSWAGEN GOLF VII 1.4 TSI. You picked POLO."
    assert r["year"] == [year] and r["two years"] == ["The VIN says 2014. You picked 2016."]
    assert r["model"] == [model] and r["model typed"] == [model.replace("POLO", "Polo Vivo")]
    assert r["both"] == [year, model]
    assert r["make"] == ["The VIN says Volkswagen. You picked AUDI."]  # the model would only say it twice
    for quiet in ("same", "spaces, lower case", "one year", "typed another way", "picked", "another person's lookup",
                  "shared code", "unknown maker", "no VIN", "half a VIN"):
        assert r[quiet] == [], quiet
    assert r["signed out"] in (401, 403) and r["lookups"] == 1  # it reads lookups; it never makes one


async def _dealer(db):
    await db.users.update_one({"id": "ua"}, {"$set": {"dealer_info": {"first_name": "Ann", "last_name": "A", "phone": "0820000000"},
                                                     "company_info": {"company_name": "A Motors"}}})


def test_which_lookup_may_name_the_model(monkeypatch):
    """The model is told only by TransUnion's own answer to the VIN (#1044 review): this person's, for this
    dealership, fresh, and not one asked by a vehicle code (#1120, #1122) or of unknown origin. A newer lookup that found
    no car is the answer, not skipped. A quote the dealer accepted is the one answer."""
    async def scenario(api, tokens, db):
        now = datetime.now(timezone.utc)
        await _dealer(db)
        await db.vehicle_specs.insert_many([
            {"id": "s1", "mm_code": "64070100", "make": "VOLKSWAGEN", "model": "GOLF VII", "derivative": "1.4 TSI", "year_of_production": 2014},
            {"id": "s2", "mm_code": "70000001", "make": "VOLKSWAGEN", "model": "POLO", "derivative": "1.0 TSI", "year_of_production": 2014}])

        async def row(id, ago_min=1, **over):
            await db.tu_lookup_log.insert_one({"id": id, "user_id": "ua", "dealership_id": "DA", "vin": GOLF, "mm_code": "64070100",
                                               "mm_used": None, "timestamp": now - timedelta(minutes=ago_min), **over})

        async def says(model="POLO", token="a"):
            r = await api.post("/api/vehicles/vin-check", headers=auth(tokens[token]),
                               json={"vin": GOLF, "make": "VOLKSWAGEN", "model": model, "year_of_production": 2014, "manual_entry": False})
            assert r.status_code == 200, r.text
            return [p["field"] for p in r.json()["problems"]]

        async def fresh(*rows):
            await db.tu_lookup_log.delete_many({})
            for args, over in rows:
                await row(args, **over)

        out = {}
        await fresh(("v", {}))
        out["VIN answer"] = await says()                                   # control: the Golf says Polo is wrong
        await fresh(("v", {"ago_min": 5}), ("fb", {"mm_code": "70000001", "mm_used": "70000001"}))
        out["newer fallback ignored: Polo"] = await says()                # the fallback's own Polo is not a second opinion
        out["newer fallback ignored: Golf"] = await says("GOLF VII")
        await fresh(("v", {"ago_min": 5}), ("miss", {"mm_code": None, "result_code": "MSG039"}))
        out["newer miss"] = await says()                                   # the VIN's last answer was no car
        await fresh(("v", {"ago_min": 5}), ("old", {"ago_min": 4, "mm_code": "70000001"}))
        out["newest VIN answer wins"] = await says()                       # Polo now agrees
        await fresh(("v", {"dealership_id": "DB"}))
        out["another dealership"] = await says()                           # acting for a branch: not that branch's lookup
        await fresh(("v", {"ago_min": 25 * 60}))
        out["expired"] = await says()
        await fresh(("v", {}))
        await db.tu_lookup_log.update_one({"id": "v"}, {"$unset": {"mm_used": ""}})
        out["unknown origin"] = await says()                               # made before the way it was asked was recorded
        await fresh(("v", {"ago_min": 5}), ("legacy", {"mm_code": None}))
        await db.tu_lookup_log.update_one({"id": "legacy"}, {"$unset": {"mm_used": ""}})
        out["newer unknown origin"] = await says()                         # could be a newer miss: no verdict

        # The car saved: the quote the dealer accepted is the answer, not whatever is newest.
        await fresh(("accepted", {"ago_min": 5, "mileage": 50000, "manufacture_year": 2014, "condition": "G", "trade": 150000.0,
                                  "source": "tu-values-guide"}),
                    ("newer", {"mm_code": "70000001", "mileage": 50000, "manufacture_year": 2014, "condition": "G", "trade": 150000.0}))
        body = {**CAR, "model": "Polo", "tu_quote_id": "accepted"}
        r = await api.post("/api/submissions", headers=auth(tokens["a"]), json=body)
        assert r.status_code == 200, r.text
        out["accepted quote"] = (await db.submissions.find_one({"id": r.json()["id"]}, {"_id": 0, "vin_mismatch": 1}))["vin_mismatch"]["problems"]
        r = await api.post("/api/submissions", headers=auth(tokens["a"]), json={**CAR, "model": "Polo"})
        assert r.status_code == 200, r.text
        out["no quote: the newest"] = (await db.submissions.find_one({"id": r.json()["id"]}, {"_id": 0, "vin_mismatch": 1})).get("vin_mismatch")
        return out

    r = run(monkeypatch, scenario)
    assert r["VIN answer"] == ["model"] and r["newer fallback ignored: Polo"] == ["model"]
    for quiet in ("newer fallback ignored: Golf", "newer miss", "newest VIN answer wins", "another dealership", "expired",
                  "unknown origin", "newer unknown origin"):
        assert r[quiet] == [], quiet
    assert [p["field"] for p in r["accepted quote"]] == ["model"] and "1.4 TSI" in r["accepted quote"][0]["vin_says"]
    assert r["no quote: the newest"] is None


def test_the_check_is_for_the_branch_and_the_quote_the_dealer_chose(monkeypatch):
    """The app names the dealership the car is for and, at the last check, the quote accepted (#1044 review): a group
    manager gets the model verdict of the branch selected, not of another, and the accepted quote is not displaced by a
    newer lookup. A dealership the caller does not act for is refused."""
    async def scenario(api, tokens, db):
        now = datetime.now(timezone.utc)
        await db.users.update_one({"id": "ua"}, {"$set": {"dealer_group_id": "g1"}})
        await db.dealer_groups.insert_one({"id": "g1", "name": "AB group", "dealership_ids": ["DA", "DB"]})
        await db.vehicle_specs.insert_many([
            {"id": "s1", "mm_code": "64070100", "make": "VOLKSWAGEN", "model": "GOLF VII", "derivative": "1.4 TSI", "year_of_production": 2014},
            {"id": "s2", "mm_code": "70000001", "make": "VOLKSWAGEN", "model": "POLO", "derivative": "1.0 TSI", "year_of_production": 2014}])

        async def row(id, dealership, code, ago_min, user="ua"):
            await db.tu_lookup_log.insert_one({"id": id, "user_id": user, "dealership_id": dealership, "vin": GOLF, "mm_code": code,
                                               "mm_used": None, "timestamp": now - timedelta(minutes=ago_min)})
        await row("da", "DA", "64070100", 5)    # branch A: a Golf
        await row("db", "DB", "70000001", 5)    # branch B: a Polo
        await row("db-golf", "DB", "64070100", 9)  # branch B, older: a Golf

        async def says(branch=None, quote=None, model="POLO", token="a"):
            headers = {**auth(tokens[token]), **({"X-Dealership-Id": branch} if branch else {})}
            r = await api.post("/api/vehicles/vin-check", headers=headers, json={
                "vin": GOLF, "make": "VOLKSWAGEN", "model": model, "year_of_production": 2014, "manual_entry": False,
                **({"tu_quote_id": quote} if quote else {})})
            return r.status_code, [p["field"] for p in r.json().get("problems", [])]

        return {
            "home branch": await says(), "branch A": await says("DA"), "branch B": await says("DB"),
            "all": await says("all"), "not one of theirs": await says("DX"),
            # The quote the dealer accepted at B is the older Golf lookup; the newest at B is a Polo.
            "B newest": await says("DB"), "B accepted older": await says("DB", "db-golf"),
            "quote of another branch": await says("DA", "db-golf"), "another person's quote": await says("DB", "da", token="b"),
            "unknown quote": await says("DB", "nope"),
        }

    r = run(monkeypatch, scenario)
    assert r["home branch"] == r["branch A"] == (200, ["model"])      # A says Golf: a Polo is wrong
    assert r["branch B"] == r["B newest"] == (200, [])               # B's own newest says Polo
    assert r["all"] == (200, [])                                      # no branch named: no model verdict
    assert r["not one of theirs"][0] == 403
    assert r["B accepted older"] == (200, ["model"])                  # the accepted quote, not the newer lookup
    assert r["quote of another branch"] == (200, []) and r["another person's quote"][1] == [] and r["unknown quote"] == (200, [])


def test_a_failed_or_slow_check_never_stops_a_car(monkeypatch):
    """The warning is a diagnostic (#1044 review): a lookup log or catalogue that fails or hangs gives no model verdict, the
    make and year findings stand, and the car is saved either way."""
    async def scenario(api, tokens, db):
        from core import vin_match
        now = datetime.now(timezone.utc)
        await _dealer(db)
        await db.tu_lookup_log.insert_one({"id": "v", "user_id": "ua", "dealership_id": "DA", "vin": GOLF, "mm_code": "64070100",
                                           "mm_used": None, "timestamp": now})
        await db.vehicle_specs.insert_one({"id": "s1", "mm_code": "64070100", "make": "VOLKSWAGEN", "model": "GOLF VII",
                                           "derivative": "1.4 TSI", "year_of_production": 2014})
        wrong_year = {**CAR, "year_of_production": 2011, "model": "Polo"}

        async def attempt():
            check = await api.post("/api/vehicles/vin-check", headers=auth(tokens["a"]),
                                   json={k: wrong_year[k] for k in ("vin", "make", "model", "year_of_production", "manual_entry")})
            saved = await api.post("/api/submissions", headers=auth(tokens["a"]), json=wrong_year)
            fields = [p["field"] for p in (await db.submissions.find_one({"id": saved.json()["id"]}, {"_id": 0, "vin_mismatch": 1}))["vin_mismatch"]["problems"]] \
                if saved.status_code == 200 else None
            return check.status_code, [p["field"] for p in check.json().get("problems", [])], saved.status_code, fields

        out = {"healthy": await attempt()}

        class Broken:
            def __init__(self, real):
                self._real = real

            def __getattr__(self, name):
                if name == "vehicle_specs":
                    raise RuntimeError("catalogue down")
                return getattr(self._real, name)

        monkeypatch.setattr(vin_match, "db", Broken(vin_match.db))
        out["catalogue fails"] = await attempt()

        async def log_down(*a, **k):
            raise RuntimeError("log down")

        monkeypatch.setattr(vin_match, "_vin_answer", log_down)
        out["log fails"] = await attempt()

        async def hangs(*a, **k):
            await asyncio.sleep(30)

        monkeypatch.setattr(vin_match, "_vin_answer", hangs)
        monkeypatch.setattr(vin_match, "BOUND_S", 0.05)
        out["log hangs"] = await attempt()
        return out

    r = run(monkeypatch, scenario)
    assert r["healthy"] == (200, ["year", "model"], 200, ["year", "model"])
    for down in ("catalogue fails", "log fails", "log hangs"):
        assert r[down] == (200, ["year"], 200, ["year"]), down


def test_a_mismatch_never_blocks_a_car_and_is_always_logged(monkeypatch):
    """Skipped or never shown (an older app), the car is saved. Its record and the audit trail say which, a car that
    fits has neither, and a covering dealer never sees it."""
    async def scenario(api, tokens, db):
        a = auth(tokens["a"])
        await db.users.update_one({"id": "ub"}, {"$set": {"is_cover_agent": True}})
        await db.users.update_one({"id": "ua"}, {"$set": {"dealer_info": {"first_name": "Ann", "last_name": "A", "phone": "0820000000"},
                                                         "company_info": {"company_name": "A Motors"}}})
        ids = []
        for body in ({**CAR, "year_of_production": 2011, "vin_warning_skipped": True}, {**CAR, "year_of_production": 2011},
                     {**CAR, "vin_warning_skipped": True}):
            r = await api.post("/api/submissions", headers=a, json=body)
            assert r.status_code == 200, r.text
            ids.append(r.json()["id"])
        again = await api.post(f"/api/submissions/{ids[0]}/resubmit", headers=a,
                               json={**CAR, "year_of_production": 2010, "vin_warning_skipped": True})
        assert again.status_code == 200, again.text
        stored = [await db.submissions.find_one({"id": i}, {"_id": 0}) for i in ids]
        events = await db.audit_events.find({"op": "event", "event": "submission.vin_mismatch"}, {"_id": 0}).sort("at", 1).to_list(None)
        seen = await api.get(f"/api/submissions/{ids[1]}", headers=auth(tokens["b"]))
        return ids, stored, events, seen

    ids, stored, events, seen = run(monkeypatch, _with_trail(scenario))
    skipped, unwarned, fits = stored
    assert skipped["vin_mismatch"]["problems"] == [{"field": "year", "vin_says": "2014", "picked": "2011"}]
    assert skipped["vin_mismatch"]["warning_skipped"] is True and skipped["vin_mismatch"]["by"] == "ua"
    assert unwarned["vin_mismatch"]["warning_skipped"] is False
    assert "vin_mismatch" not in fits  # nothing differs: the app's word alone records nothing
    assert [e["entity_id"] for e in events][:2] == ids[:2] and len(events) == 3  # the third: the car submitted again
    assert events[0]["summary"] == f"The dealer skipped the VIN warning on {skipped['reference']}: year: the VIN says 2014, picked 2011"
    assert events[1]["summary"].startswith("The VIN doesn't match (no warning was shown) on ")
    assert (events[0]["actor_id"], events[0]["dealership_id"]) == ("ua", "DA") and "2010" in events[2]["summary"]
    assert seen.status_code == 200 and "vin_mismatch" not in seen.text and "warning_skipped" not in seen.text


def test_a_check_that_didnt_answer_is_recorded_as_unknown(monkeypatch):
    """The app's last check failed (#1047 review): the record says so, apart from a warning skipped or never shown, and
    keeps that the dealer had skipped one for the same car earlier."""
    async def scenario(api, tokens, db):
        a = auth(tokens["a"])
        await db.users.update_one({"id": "ua"}, {"$set": {"dealer_info": {"first_name": "Ann", "last_name": "A", "phone": "0820000000"},
                                                         "company_info": {"company_name": "A Motors"}}})
        ids = []
        for body in ({**CAR, "year_of_production": 2011, "vin_check_unavailable": True, "vin_warning_skipped": True},
                     {**CAR, "year_of_production": 2011, "vin_check_unavailable": True}):
            r = await api.post("/api/submissions", headers=a, json=body)
            assert r.status_code == 200, r.text
            ids.append(r.json()["id"])
        stored = [await db.submissions.find_one({"id": i}, {"_id": 0}) for i in ids]
        events = await db.audit_events.find({"op": "event", "event": "submission.vin_mismatch"}, {"_id": 0}).sort("at", 1).to_list(None)
        return stored, events

    (earlier, unknown), events = run(monkeypatch, _with_trail(scenario))
    assert earlier["vin_mismatch"]["check_unavailable"] is True and earlier["vin_mismatch"]["warning_skipped"] is True
    assert unknown["vin_mismatch"]["check_unavailable"] is True and unknown["vin_mismatch"]["warning_skipped"] is False
    assert events[0]["summary"].startswith("The VIN doesn't match; the app's last check didn't answer, after the dealer "
                                           "had skipped a warning for this car on ")
    assert events[1]["summary"].startswith("The VIN doesn't match (the app's last check didn't answer, so a warning may "
                                           "not have been shown) on ")
    assert not any("no warning was shown" in e["summary"] for e in events)
