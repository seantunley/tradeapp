"""The warning when the car picked doesn't match its VIN (#1044): what it says, when it stays quiet, that it never blocks
a car or pays for a lookup, and that every mismatch saved is on the record and the audit trail."""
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
            {"id": "l1", "user_id": "ua", "vin": GOLF, "mm_code": "064070100", "timestamp": now - timedelta(minutes=2)},  # a leading zero
            {"id": "l2", "user_id": "ua", "vin": GOLF, "timestamp": now}])  # a later lookup that named no car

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
    assert r["signed out"] in (401, 403) and r["lookups"] == 2  # it reads lookups; it never makes one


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
