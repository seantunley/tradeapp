"""Private dealership rate cards, invoice provenance, stale-editor protection and rollups (#1414)."""
from datetime import datetime, timedelta

import pytest
from test_api_core import URL, auth, run


pytestmark = pytest.mark.skipif(not URL, reason="Needs throwaway Postgres")
RATES = "/api/recon/rates"
COSTS = "/api/recon/actuals/sub-b"
SUMMARY = "/api/recon/summary"


def day(offset=0):
    from core.util import SAST
    return (datetime.now(SAST).date() + timedelta(days=offset)).isoformat()


def rate(**values):
    return {**dict(operation="body_spray", repairer="independent", as_of=day(), low=1000, high=1800,
                   source="dealer"), **values}


def invoice(**values):
    return {**dict(operation="body_spray", repairer="independent", as_of=day(), amount=1200,
                   invoice="PRIVATE-INV-1", condition_revision=2, revision=0), **values}


async def managers(db):
    await db.users.update_one({"id": "ua"}, {"$set": {"is_manager": True}})
    await db.users.update_one({"id": "ub"}, {"$set": {"is_manager": True}})
    await db.suppliers.insert_many([
        {"dealership_id": "DA", "id": "A", "name": "Only A"},
        {"dealership_id": "DB", "id": "B", "name": "Only B", "contact_phone": "NEVER-LEAK"},
    ])


def test_private_sourced_rates_and_revisions(monkeypatch, sent):
    async def scenario(api, tokens, db):
        from routes.recon_costs import evidence
        owner, other = auth(tokens["b"]), auth(tokens["a"])
        for path in [RATES, SUMMARY, COSTS]:
            for key in ["a", "b", "admin"]:
                assert (await api.get(path, headers=auth(tokens[key]))).status_code == 403
        assert (await api.post(RATES, headers=owner, json=rate())).status_code == 403
        await managers(db)
        for bad in [{"low": 2000}, {"high": True}, {"low": -1}, {"low": 4.3}, {"as_of": day(1)},
                    {"as_of": day(-731)}, {"province": "Unknown"}, {"operation": "arbitrary"},
                    {"operation": "tyre_replace"}, {"operation": "other"},
                    {"operation": "body_replace", "source": "supplier", "supplier_id": "B", "reference": "X"},
                    {"source": "invoice"}, {"source": "supplier"},
                    {"supplier_id": "A"}, {"panel": "windscreen"}, {"dealership_id": "DA"}]:
            assert (await api.post(RATES, headers=owner, json=rate(**bad))).status_code == 422, bad
        payload = rate(source="supplier", supplier_id="B", reference="PRIVATE-RATE", make="VW", model="Polo")
        result = await api.post(RATES, headers=owner, json=payload)
        assert result.status_code == 200, result.text
        assert "NEVER-LEAK" not in result.text
        data = result.json()
        assert data["suppliers"] == [{"id": "B", "name": "Only B"}]
        assert "body_spray" in data["panel_operations"]["bonnet"]
        item, = data["rates"]
        assert item["reference"] == "PRIVATE-RATE"
        assert (await api.post(RATES, headers=owner, json=payload)).status_code == 409
        assert (await api.get(RATES, headers=other)).json()["rates"] == []
        sent.clear()
        assert (await api.get(RATES, headers=owner)).json() == data
        assert len(sent) == 3, sent  # sign-in, the live dealership, the rates with their workshops and choices (#1444)
        assert await evidence("DA", ["body_spray"]) == []
        assert await evidence("DB", ["body_spray"]) == [rate(source="supplier", make="VW", model="Polo")]
        path = RATES + "/" + item["id"]
        patch = rate(high=2200, revision=item["revision"])
        assert (await api.put(path, headers=other, json=patch)).status_code == 409
        assert (await api.delete(path + "?revision=1", headers=other)).status_code == 409
        await db.suppliers.update_one({"id": "B"}, {"$set": {"deleted_at": day()}})
        assert await evidence("DB", ["body_spray"]) == []
        assert (await api.put(path, headers=owner, json=patch)).json()["rates"][0]["high"] == 2200
        assert (await api.put(path, headers=owner, json=patch)).status_code == 409
        assert (await api.delete(path + "?revision=1", headers=owner)).status_code == 409
        assert (await api.delete(path + "?revision=2", headers=owner)).json()["rates"] == []
        assert await evidence("DB", ["body_spray"]) == []
        await db.dealer_groups.insert_one({"id": "G", "name": "Test", "dealership_ids": ["DA", "DB"]})
        await db.users.update_one({"id": "ua"}, {"$set": {"dealer_group_id": "G"}})
        assert (await api.get(RATES, headers={**other, "X-Dealership-Id": "all"})).status_code == 403
        assert (await api.post(RATES, headers={**other, "X-Dealership-Id": "DB"}, json=rate())).status_code == 200
        assert await evidence("DB", ["body_spray"]) == [rate()]
        assert await evidence("DA", ["body_spray"]) == []
    run(monkeypatch, scenario)


def test_authority_is_rechecked_after_login_and_invoice_only_items_stay_unpriced(monkeypatch):
    async def scenario(api, tokens, db):
        from routes import recon_costs
        await managers(db)
        owner = auth(tokens["b"])
        await db.submissions.update_one({"id": "sub-b"}, {"$set": {
            "condition_revision": 2, "deal": {"done": True}, "reconditioning_items": [
                {"body_panel": "detail_other", "category": "Valet", "amount_zar": 1000},
            ],
        }})
        path = COSTS + "/0"
        item = invoice(operation="other", as_of=day(-500))
        response = await api.put(path, headers=owner, json=item)
        assert response.status_code == 200, response.text
        assert response.json()["lines"][0]["actual"]["invoice"] == item["invoice"]
        assert (await api.get(SUMMARY, headers=owner)).json()["overall"]["count"] == 0
        assert await recon_costs.evidence("DB", ["body_spray", "other"]) == []
        # Simulate demotion after the request's initial user lookup.
        real_guard = recon_costs.write_guard
        from contextlib import asynccontextmanager

        @asynccontextmanager
        async def demote_then_lock(dealer, user):
            await db.users.update_one({"id": user["id"]}, {"$set": {"is_manager": False}})
            async with real_guard(dealer, user):
                yield
        monkeypatch.setattr(recon_costs, "write_guard", demote_then_lock)
        assert (await api.post(RATES, headers=owner, json=rate())).status_code == 403
        assert await db.recon_costs.count_documents({"kind": "rate"}) == 0
    run(monkeypatch, scenario)


def test_network_is_opt_in_provincial_anonymous_and_reversible(monkeypatch):
    async def scenario(api, tokens, db):
        from services import recon_research
        monkeypatch.setattr(recon_research, "_key", lambda: "")
        path = "/api/recon/network"
        owner = auth(tokens["b"])
        join = {"enabled": True, "revision": 0}
        assert (await api.put(path, json=join, headers=owner)).status_code == 403
        await managers(db)
        await db.dealerships.update_one({"id": "DB"}, {"$set": {"province": "Western Cape"}})
        request = dict(vehicle=dict(make="Renault", model="Duster", body_type="SUV", warranty="expired"),
                       marks=[dict(panel="bonnet", states=["Scratches"])])
        async def read():
            reply = await api.post("/api/recon/estimate", json=request, headers=owner)
            assert reply.status_code == 200, reply.text
            assert "private" not in reply.text.lower() and "submission_id" not in reply.text
            return reply.json()["lines"][0]

        shops, entries, cars = [], [], []
        for i in range(5):
            shop = f"private-{i}"
            shops.append(dict(id=shop, active=True, province="Western Cape"))
            entries.append(dict(id=f"consent-{i}", kind="network", dealership_id=shop, enabled=True))
            for j in range(2):
                car = f"private-{i}-{j}"
                cars.append(dict(id=car, dealership_id=shop, deal={"done": True}, condition_revision=2))
                entries.append(dict(invoice(amount=2031 + 100*i), id=car, dealership_id=shop,
                                    source="invoice", kind="actual", submission_id=car, panel="bonnet",
                                    province="Western Cape", body_key="suv"))
        await db.dealerships.insert_many(shops)
        await db.submissions.insert_many(cars)
        await db.recon_costs.insert_many(entries)
        assert (await read())["amount"] is None
        assert (await api.get(RATES, headers=owner)).json()["network"] == {"enabled": False, "revision": 0}
        assert (await api.put(path, json=join, headers=owner)).json()["network"] == {"enabled": True, "revision": 1}
        assert (await api.put(path, json=join, headers=owner)).status_code == 409
        line = await read()
        assert line["network"] and line["samples"] == 10 and not line["search_pending"]
        assert (line["low"], line["amount"], line["high"]) == (2150, 2250, 2350)
        for key, value in (("pricing", "local"), ("body_type", "Sedan"), ("paint", "pearl"), ("repairer", "approved")):
            vehicle = request["vehicle"]
            request["vehicle"] = {**vehicle, key: value}
            assert (await read())["amount"] is None, key
            request["vehicle"] = vehicle
        for collection, target, key, off, on in [
            (db.recon_costs, "consent-1", "enabled", False, True),
            (db.recon_costs, cars[0]["id"], "deleted_at", day(), None),
            (db.recon_costs, cars[0]["id"], "as_of", day(-91), day()),
            (db.dealerships, shops[0]["id"], "province", "Gauteng", "Western Cape"),
            (db.dealerships, shops[0]["id"], "active", False, True),
            (db.submissions, cars[0]["id"], "condition_revision", 3, 2),
            (db.submissions, cars[0]["id"], "retracted", True, False),
        ]:
            await collection.update_one({"id": target}, {"$set": {key: off}})
            assert (await read())["amount"] is None, key
            await collection.update_one({"id": target}, {"$set": {key: on}})
            assert (await read()).get("network"), key
        leave = {"enabled": False, "revision": 1}
        assert (await api.put(path, json=leave, headers=owner)).json()["network"] == {"enabled": False, "revision": 2}
        assert (await read())["amount"] is None
    run(monkeypatch, scenario)


def test_recent_invoices_answer_without_a_market_price_and_relearn_on_correction(monkeypatch):
    async def scenario(api, tokens, db):
        from services import recon_research
        await managers(db)
        owner = auth(tokens["b"])
        monkeypatch.setattr(recon_research, "_key", lambda: "")  # no market search on this server
        for i, amount in enumerate((1800, 1900, 2000)):
            await db.submissions.insert_one(dict(id=f"learn-{i}", dealership_id="DB", condition_revision=2,
                deal={"done": True}, make_name="Renault", model_name="Duster", year_of_production=2022,
                body_type="SUV", reconditioning_items=[dict(body_panel="bonnet", amount_zar=2500)]))
            response = await api.put(f"/api/recon/actuals/learn-{i}/0", headers=owner, json=invoice(amount=amount))
            assert response.status_code == 200, response.text
        request = dict(vehicle=dict(make="Renault", model="Duster", body_type="SUV", year=2022),
                       marks=[dict(panel="bonnet", states=["Scratches"])])
        result = (await api.post("/api/recon/research", headers=owner, json=request)).json()
        line, = result["lines"]
        assert line["learned"] and line["amount"] == 1900 and "24% below" in line["reason"]
        assert not result["search_required"] and not line["search_pending"]
        assert await db.recon_research.count_documents({}) == 0
        assert "vehicle_sample" not in str(result) and "learn-" not in str(result)
        corrected = await api.put("/api/recon/actuals/learn-1/0", headers=owner, json=invoice(amount=2100, revision=1))
        assert corrected.status_code == 200
        result = (await api.post("/api/recon/estimate", headers=owner, json=request)).json()
        assert result["lines"][0]["amount"] == 2000
        await db.submissions.update_one({"id": "learn-1"}, {"$set": {"retracted": True}})
        result = (await api.post("/api/recon/estimate", headers=owner, json=request)).json()
        assert not result["lines"][0].get("learned")
    run(monkeypatch, scenario)


def test_evidence_reserves_a_bounded_sample_for_exact_vehicles(monkeypatch):
    async def scenario(api, tokens, db):
        import json
        from time import perf_counter
        from routes.recon_costs import SAMPLE, evidence
        n = SAMPLE * 4
        await db.submissions.insert_many([
            {"id": str(i), "dealership_id": "DB", "deal": {"done": True}, "condition_revision": 2}
            for i in range(n)
        ])
        await db.recon_costs.insert_many([
            {**invoice(as_of=day(-1 if i < SAMPLE else 0)), "kind": "actual", "id": str(i),
             "dealership_id": "DB", "submission_id": str(i), "source": "invoice", "make": "VW", "make_key": "vw",
             "model": "Polo" if i < SAMPLE else "Golf", "model_key": "polo" if i < SAMPLE else "golf"}
            for i in range(n)
        ])
        start = perf_counter()
        rows = await evidence("DB", ["body_spray"], {"make": "VW", "model": "Polo", "repairer": "independent"})
        print("Sample", n, "invoices,", len(rows), "matched,", len(json.dumps(rows)), "bytes,",
              round(1000 * (perf_counter() - start), 1), "ms")
        assert len(rows) == 2 * SAMPLE
        assert sum(r["model"] == "Polo" for r in rows) == SAMPLE
        assert "PRIVATE" not in str(rows)
    run(monkeypatch, scenario)


def test_a_deleted_workshop_stays_on_its_invoice_and_can_be_restored(monkeypatch):
    async def scenario(api, tokens, db):
        owner, other = auth(tokens["b"]), auth(tokens["a"])
        await managers(db)
        await db.submissions.update_one({"id": "sub-b"}, {"$set": {
            "condition_revision": 2, "deal": {"done": True, "sale_price_zar": 300000}, "reconditioning_items": [
                {"body_panel": "bonnet", "category": "Bodywork", "amount_zar": 950},
                {"body_panel": "bonnet", "category": "Bodywork", "amount_zar": 500}]}})
        path = COSTS + "/0"
        assert (await api.put(path, json=invoice(supplier_id="B"), headers=owner)).status_code == 200
        assert (await api.delete("/api/suppliers/B", headers=owner)).status_code == 200
        book = (await api.get(COSTS, headers=owner)).json()
        assert book["suppliers"] == [] and book["lines"][0]["actual"]["supplier_name"] == "Only B"
        # Correcting the amount keeps the workshop. A new invoice can't pick one that was deleted.
        fixed = await api.put(path, json=invoice(revision=1, amount=1100, supplier_id="B"), headers=owner)
        assert fixed.status_code == 200, fixed.text
        assert fixed.json()["lines"][0]["actual"]["supplier_name"] == "Only B"
        assert (await api.put(COSTS + "/1", json=invoice(supplier_id="B"), headers=owner)).status_code == 422
        assert (await api.get(SUMMARY, headers=owner)).json()["by_supplier"][0]["name"] == "Only B"

        async def names(query="", who=owner):
            return [s["name"] for s in (await api.get("/api/suppliers" + query, headers=who)).json()["suppliers"]]
        assert await names() == [] and await names("?deleted=true") == ["Only B"]
        assert await names("?deleted=true", other) == []
        restore = "/api/suppliers/B/restore"
        assert (await api.post(restore, headers=other)).status_code == 403
        await db.users.update_one({"id": "ub"}, {"$set": {"is_manager": False}})
        assert (await api.get("/api/suppliers?deleted=true", headers=owner)).status_code == 403
        assert (await api.post(restore, headers=owner)).status_code == 403
        await db.users.update_one({"id": "ub"}, {"$set": {"is_manager": True}})
        assert (await api.post(restore, headers=owner)).json()["supplier"]["name"] == "Only B"
        assert await names() == ["Only B"] and await names("?deleted=true") == []
    run(monkeypatch, scenario)


def test_actuals_use_server_amounts_and_never_touch_the_cover_or_original_budget(monkeypatch):
    async def scenario(api, tokens, db):
        from routes.recon_costs import evidence
        owner, other = auth(tokens["b"]), auth(tokens["a"])
        await managers(db)
        assert (await api.get(COSTS, headers=other)).status_code == 404
        assert (await api.get(COSTS, headers=owner)).status_code == 409
        assert (await api.put(COSTS + "/0", json=invoice(), headers=owner)).status_code == 409
        await db.dealerships.update_one({"id": "DB"}, {"$set": {"province": "Gauteng"}})
        await db.submissions.update_one({"id": "sub-b"}, {"$set": {
            "condition_revision": 2, "deal": {"done": True, "sale_price_zar": 300000},
            "body_type": "Hatchback", "mileage": 65000, "year_of_production": 2019,
            "submitted_by_name": "Dealer", "reconditioning_items": [
                {"body_panel": "bonnet", "category": "Bodywork", "amount_zar": 950.25,
                 "photos": ["SENSITIVE"], "supplier": {"id": "B", "name": "Only B", "contact_phone": "NEVER-LEAK"}},
                {"category": "Tyres", "amount_zar": 2500, "body_panel": "left_front_tyre"},
            ],
        }})
        car = await db.submissions.find_one({"id": "sub-b"})
        before = await api.get(COSTS, headers=owner)
        assert "SENSITIVE" not in before.text and "NEVER-LEAK" not in before.text
        assert before.json()["condition_revision"] == 2 and before.json()["lines"][0]["estimate"] == 950.25
        path = COSTS + "/0"
        assert (await api.put(path, json=invoice(), headers=other)).status_code == 404
        for invalid in [{"estimate": 500}, {"amount": True}, {"amount": 0}, {"operation": "tyre_replace"},
                        {"supplier_id": "A"}, {"invoice": "   "}, {"as_of": day(3)}]:
            assert (await api.put(path, json=invoice(**invalid), headers=owner)).status_code == 422, invalid
        assert (await api.put(path, json=invoice(condition_revision=1), headers=owner)).status_code == 409
        assert (await api.put(COSTS + "/2", json=invoice(), headers=owner)).status_code == 409
        first = await api.put(path, json=invoice(supplier_id="B"), headers=owner)
        assert first.status_code == 200, first.text
        assert first.json()["lines"][0]["actual"]["revision"] == 1
        assert (await api.put(path, json=invoice(), headers=owner)).status_code == 409
        price = rate(source="invoice", low=1200, high=1200, year=2020, body_type="Hatchback", estimate=950.25, vehicle_sample=0,
                     year_of_production=2019, mileage=65000, panel="bonnet", make="VW", model="Polo", province="Gauteng")
        assert await evidence("DB", ["body_spray"]) == [price]
        request = {"vehicle": {"make": "VW", "model": "Polo", "year": 2019, "body_type": "Hatchback"},
                   "marks": [{"panel": "bonnet", "states": ["Scratches"]}]}
        lookup = "/api/recon/estimate"
        suggestion = (await api.post(lookup, headers=owner, json=request)).json()["lines"][0]
        assert suggestion["amount"] == 1200 and suggestion["samples"] == 1
        assert suggestion["source"] == "Workshop invoices" and suggestion["confidence"] == "Low"
        assert "PRIVATE" not in str(suggestion)
        assert (await api.post(lookup, headers=other, json=request)).json()["lines"][0]["amount"] is None
        for target in ({"make": " vw ", "model": "POLO"}, {"make": "vw", "model": "Golf"},
                       {"make": "Audi", "body_type": "hatchback"}):
            assert await evidence("DB", ["body_spray"], target) == [price]
        assert await evidence("DB", ["body_spray"], {"make": "Ford", "body_type": "Sedan"}) == []
        assert await evidence("DB", ["body_spray"], {"make": "VW", "repairer": "approved"}) == []
        assert await evidence("DA", ["body_spray"]) == []
        assert (await api.put(path, json=invoice(revision=1, amount=1100, supplier_id="B"), headers=owner)).status_code == 200
        tyre = invoice(amount=2300, operation="tyre_replace", tyre_size="205/55 R16")
        assert (await api.put(COSTS + "/1", json=tyre, headers=owner)).status_code == 200
        comparable = {"make": "Renault", "tyre_size": "205/55r16"}
        assert (await evidence("DB", ["tyre_replace"], comparable))[0]["low"] == 2300
        assert await evidence("DB", ["body_spray"], comparable) == []
        assert (await api.get(SUMMARY, headers=other)).json()["overall"]["count"] == 0
        summary = (await api.get(SUMMARY, headers=owner)).json()
        assert "PRIVATE" not in str(summary)
        assert summary["overall"] == {"name": "All recorded lines", "count": 2, "vehicles": 1,
            "estimated": 3450.25, "actual": 3400, "variance": -50.25, "margin_impact": 50.25,
            "average": 3400, "overruns": 1}
        assert summary["by_agent"][0]["name"] == "Dealer"
        assert summary["by_vehicle"][0]["name"] == "VW Polo"
        assert {r["name"] for r in summary["by_supplier"]} == {"Only B", "Unassigned"}
        remove = path + "?condition_revision=2&revision="
        assert (await api.delete(remove + "1", headers=owner)).status_code == 409
        assert (await api.delete(remove + "2", headers=owner)).status_code == 200
        assert await evidence("DB", ["body_spray"]) == []
        new = await api.put(path, json=invoice(), headers=owner)
        assert new.json()["lines"][0]["actual"]["revision"] == 4
        assert (await api.delete(remove + "1", headers=owner)).status_code == 409
        assert await db.submissions.find_one({"id": "sub-b"}) == car
        for change in [{"deal": {"done": False}}, {"deleted_at": day()}, {"retracted": True},
                       {"condition_revision": 3}]:
            await db.submissions.update_one({"id": "sub-b"}, {"$set": {
                "deal": {"done": True}, "deleted_at": None, "retracted": False, **change}})
            assert (await api.get(SUMMARY, headers=owner)).json()["overall"]["count"] == 0
            assert await evidence("DB", ["body_spray", "tyre_replace"]) == []
    run(monkeypatch, scenario)
