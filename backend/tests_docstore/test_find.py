"""Find anything (#1546): it finds only what each list already shows, and says nothing private."""
import pytest
from test_api_core import RECENT, URL, auth, run

pytestmark = pytest.mark.skipif(not URL, reason="DATABASE_URL not set")


def ids(answer, kind):
    return {row["id"] for row in answer[kind]["rows"]}


def test_finds_each_kind_within_its_own_reach(monkeypatch):
    async def scenario(api, tokens, db):
        await db.users.update_one({"id": "ua"}, {"$set": {"is_cover_agent": True, "is_manager": True}})
        car = {"make_name": "Toyota", "model_name": "Hilux", "year_registered": 2021, "status": "pending", "created_at": RECENT,
               "license_disk_data": "PRIVATE-DISC", "thumbnail": "data:image/jpeg;base64,YQ=="}
        await db.submissions.insert_many([
            {**car, "id": "own", "dealership_id": "DA", "dealer_id": "ua", "reference": "TA-100", "license_number": "CA 123-456"},
            {**car, "id": "sold", "dealership_id": "DA", "dealer_id": "ua", "reference": "TA-101", "deal": {"done": True}},
            {**car, "id": "gone", "dealership_id": "DA", "dealer_id": "ua", "reference": "TA-102", "retracted": True},
            {**car, "id": "feed", "dealership_id": "DB", "dealer_id": "ub", "reference": "TA-200", "vin": "AHTFR22G106000001"},
            {**car, "id": "covered", "dealership_id": "DB", "dealer_id": "ub", "reference": "TA-201"},
            {**car, "id": "closed", "dealership_id": "DB", "dealer_id": "ub", "reference": "TA-202", "deal": {"done": True}},
        ])
        await db.cover_offers.insert_one({"id": "o", "submission_id": "covered", "agent_user_id": "ua", "price_zar": 1,
                                          "status": "active", "created_at": RECENT})
        await db.outside_contacts.insert_many([
            {"id": "x1", "tenant": "DA", "name": "Toyota Town", "active": True, "contact_enc": "sealed"},
            {"id": "x2", "tenant": "DA", "name": "Toyota Old", "active": False},
            {"id": "x3", "tenant": "DB", "name": "Toyota Rival", "active": True}])

        async def find(q, who="a", status=200):
            r = await api.post("/api/find", headers=auth(tokens[who]), json={"q": q})
            assert r.status_code == status, r.text[:300]
            return r.json()

        found = await find(" toyota ")
        assert ids(found, "cars") == {"own", "sold"} and ids(found, "waiting") == {"feed"}
        assert ids(found, "given") == {"covered"} and found["dealers"]["rows"] == [{"id": "x1", "name": "Toyota Town"}]
        text = str(found)
        assert not any(private in text for private in ("PRIVATE-DISC", "sealed", "base64", "price", "dealership_id", "dealer_id"))
        assert ids(await find("ca123456"), "cars") == {"own"}  # a plate, however it is spaced
        assert ids(await find("AHTFR22G106000001"), "waiting") == {"feed"}
        assert ids(await find("TA-201"), "given") == {"covered"}
        assert not any(kind["rows"] for kind in (await find("%%")).values())

        # No cover rights and no manager: their own cars only.
        await db.users.update_one({"id": "ub"}, {"$set": {"is_cover_agent": False, "is_pricing_agent": False, "is_manager": False}})
        other = await find("toyota", "b")
        assert ids(other, "cars") == {"feed", "covered", "closed"}
        assert not (other["waiting"]["rows"] or other["given"]["rows"] or other["dealers"]["rows"])

        await find("toyota", "admin", 403)
        assert (await api.post("/api/find", json={"q": "toyota"})).status_code == 401
        for bad in ("a", " a ", "x" * 81, "a\x00b"):
            await find(bad, status=422)
    run(monkeypatch, scenario)


def test_a_long_answer_is_cut_and_says_so(monkeypatch):
    async def scenario(api, tokens, db):
        await db.submissions.insert_many([
            {"id": f"n{i}", "dealership_id": "DA", "dealer_id": "ua", "status": "pending", "created_at": RECENT, "make_name": "Kia"}
            for i in range(9)])
        cars = (await api.post("/api/find", headers=auth(tokens["a"]), json={"q": "kia"})).json()["cars"]
        assert len(cars["rows"]) == 6 and cars["more"] is True
    run(monkeypatch, scenario)
