"""#555: routes that need a few of a car's fields read only those (core.car_fields), never the photos, the licence-disc
photo, stored reports or supplier payloads, and still answer as before: live listings, TransUnion values, the market
values refresh, placing and declining a cover, the deal, the recon supplier, transfer to stock and back, a report
order and the identity edit."""
import docstore
from test_api_core import auth, pytestmark, run  # noqa: F401  (pytestmark: skip without a database)

BIG = {"photos", "license_disk_photo", "outvin_spec", "reports", "thumbnail"}


def test_car_routes_read_only_the_fields_they_use(monkeypatch):
    reads, step = [], {"now": "setup"}
    orig = docstore.Collection.find_one

    async def spy(self, filter=None, projection=None, *a, **k):
        if self.name == "submissions":
            reads.append((step["now"], projection))
        return await orig(self, filter, projection, *a, **k)

    monkeypatch.setattr(docstore.Collection, "find_one", spy)

    async def scenario(api, tokens, db):
        from routes import live_listings as L
        from services import market_listings, outvin_client, tu_supplier, tu_valuation
        mv = {"status": "ok", "mm_code": "04012345", "trade_price_zar": 150000}
        await db.submissions.update_one({"id": "sub-b"}, {"$set": {
            "photos": {"front": "data:image/jpeg;base64," + "A" * 5000}, "license_disk_photo": "data:x;base64,QQ==",
            "outvin_spec": {"big": "B" * 5000}, "reports": {"kredo_cartrust": {"status": "completed", "pdf_b64": "C" * 99}},
            "thumbnail": "data:image/jpeg;base64,QQ==", "market_values": mv, "mileage": 61000, "year_of_production": 2020,
            "license_disk_info": {"licenseNumber": "CA123456"}, "derivative_name": "1.0 TSI", "priced_at": "2026-12-01",
            "reconditioning_items": [{"category": "Tyres", "amount_zar": 4000}]}})
        await db.users.update_one({"id": "ua"}, {"$set": {"is_cover_agent": True}})
        await db.users.update_one({"id": "ub"}, {"$set": {"is_manager": True}})
        a, b = auth(tokens["a"]), auth(tokens["b"])
        out = {}

        searched = []

        async def search(*args, **kw):
            searched.append(kw)
            return {"status": "ok"}
        monkeypatch.setattr(L.live_listings, "search", search)
        monkeypatch.setattr(market_listings, "storing", lambda: False)
        monkeypatch.setattr(outvin_client, "configured", lambda: False)  # no supplier call: the order stops at 503
        step["now"] = "listings"
        q = "/api/live-listings?source=autotrader&make=VW&model=Polo&year=2020&submission_id=sub-b"
        out["listings"] = [(await api.get(q, headers=h)).status_code for h in (b, a)]  # the owner, a cover agent
        await db.users.update_one({"id": "ua"}, {"$set": {"is_cover_agent": False}})
        out["listings, other dealer"] = (await api.get(q, headers=a)).status_code
        await db.users.update_one({"id": "ua"}, {"$set": {"is_cover_agent": True}})

        step["now"] = "refresh"
        out["refresh"] = (await api.post("/api/submissions/sub-b/market-values/refresh", headers=b)).json()

        sent = {}

        class Kredo:
            async def tu_values(self, **kw):
                sent.update(kw)
                return {"code": 0, "data": {"VehicleValueInfo": {"VehicleValue": {"TradePrice": "140000",
                                                                                     "RetailPrice": "170000"}}}}

        async def no_charge(_uid):
            return None
        monkeypatch.setattr(tu_supplier, "get_kredo_client", lambda: Kredo())
        monkeypatch.setattr(tu_valuation, "charge_lookup", no_charge)
        step["now"] = "tu"
        tu = await api.post("/api/kredo/tu-values", headers=b, json={"submission_id": "sub-b"})
        out["tu"] = (tu.status_code, tu.json().get("trade"), sent)

        step["now"] = "cover"
        placed = await api.post("/api/submissions/sub-b/covers", headers=a, json={"price_zar": 120000})
        cover = placed.json()["cover"]
        out["cover"] = (placed.status_code, cover["status"])
        declined = await api.post(f"/api/submissions/sub-b/covers/{cover['id']}/decline", headers=b,
                                  json={"expected_version": cover["updated_at"]})
        out["decline"] = (declined.status_code, declined.json()["cover"]["status"])

        step["now"] = "supplier"
        sup = await api.post("/api/submissions/sub-b/reconditioning/0/supplier", headers=b, json={"supplier_id": None})
        out["supplier"] = (sup.status_code, sup.json().get("item"))
        step["now"] = "stock"
        moved = await api.post("/api/submissions/sub-b/transfer-to-stock", headers=b,
                               json={"stock_number": "s1", "target_sell_price_zar": 180000})
        stock = await db.stock_items.find_one({"submission_id": "sub-b"}, {"_id": 0})
        out["stock"] = (moved.status_code, {k: stock.get(k) for k in ("mm_code", "make_name", "mileage", "vin")})
        out["unstock"] = (await api.post("/api/submissions/sub-b/untransfer-from-stock", headers=b)).status_code
        step["now"] = "report"
        await db.submissions.update_one({"id": "sub-b"}, {"$set": {"make_name": "Toyota"}})  # a make the report covers (#1601)
        out["report"] = (await api.post("/api/submissions/sub-b/reports", headers=b, json={"type": "outvin_spec"})).status_code
        step["now"] = "deal"
        deal = await api.patch("/api/submissions/sub-b/deal", headers=b, json={"done": False, "no_deal_reason": "Other"})
        out["deal"] = (deal.status_code, deal.json()["deal"]["done"])
        step["now"] = "identity"
        ident = await api.patch("/api/submissions/sub-b/identity", headers=b, json={"engine_number": "ENG12345"})
        out["identity"] = (ident.status_code, ident.json()["submission"]["engine_number"])
        return out, searched

    out, searched = run(monkeypatch, scenario)
    assert out["listings"] == [200, 200] and out["listings, other dealer"] == 403
    assert [s["submission_id"] for s in searched] == ["sub-b", "sub-b"]
    assert out["refresh"] == {"market_values": {"status": "ok", "mm_code": "04012345", "trade_price_zar": 150000},
                              "locked": True}
    status, trade, sent = out["tu"]
    assert (status, trade) == (200, 140000.0)
    assert (sent["vin_number"], sent["reg_number"], sent["mileage"], sent["manufacture_year"]) == \
        ("WVWZZZ1KZAW000001", "CA123456", 61000, 2020)
    assert out["cover"] == (200, "active") and out["decline"] == (200, "declined")
    assert out["supplier"] == (200, {"category": "Tyres", "amount_zar": 4000})
    assert out["stock"] == (200, {"mm_code": "04012345", "make_name": "VW", "mileage": 61000, "vin": "WVWZZZ1KZAW000001"})
    assert out["unstock"] == 200 and out["report"] == 503  # every check passed; the supplier isn't set up here
    assert out["deal"] == (200, False) and out["identity"] == (200, "ENG12345")

    # Every car read names its fields (an include projection) and none loads the heavy parts; only the identity edit's
    # answer, the car as the app shows it, is read whole afterwards, as before.
    checked = [(s, p) for s, p in reads if s != "setup"]
    assert {s for s, _ in checked} >= {"listings", "refresh", "tu", "cover", "supplier", "stock", "report", "deal",
                                       "identity"}
    assert [p for s, p in checked if s == "identity"][-1] == {"_id": 0}
    for s, p in checked[:-1]:
        assert isinstance(p, dict) and any(v for k, v in p.items() if k != "_id"), (s, p)
        assert not set(p) & BIG, (s, p)




def test_market_values_fetch_reads_its_failures_in_a_row(monkeypatch):
    """The background fetch reads what it sends and market_values.failures (the back-off count, #551), not the car.
    The TransUnion lookup's own state is the paid-lookup guard's read (#571, its _TU_STATE)."""
    async def scenario(api, tokens, db):
        from routes import kredo, market_values
        await db.submissions.update_one({"id": "sub-b"}, {"$set": {
            "photos": {"front": "A" * 5000}, "license_plate": "CA123456",
            "market_values": {"status": "error", "failures": 2, "fetched_at": "2026-12-08T10:00:00+00:00"}}})
        return (await db.submissions.find_one({"id": "sub-b"}, kredo._MV_FETCH_FIELDS),
                await db.submissions.find_one({"id": "sub-b"}, market_values._TU_FIELDS))

    mv, tu = run(monkeypatch, scenario)
    assert mv["market_values"] == {"failures": 2} and "photos" not in mv
    assert tu["license_plate"] == "CA123456" and tu["vin"] == "WVWZZZ1KZAW000001" and "photos" not in tu


def test_ownership_order_reads_the_disc_photo_only_to_recover_the_plate(monkeypatch):
    """The order's car read leaves the disc photo out. With no plate known it is read on its own: the record's own copy
    first (not moved to the photo store yet), else the store's original (moved, #552); the plate read from it is sent
    and kept. With a plate, the photo is never read."""
    import sys
    import types

    import core
    from routes import cartrust
    reads, sent, ocr, store_asked = [], [], [], []
    orig = docstore.Collection.find_one

    async def spy(self, filter=None, projection=None, *a, **k):
        if self.name == "submissions":
            reads.append(projection)
        return await orig(self, filter, projection, *a, **k)

    class Kredo:
        async def order_cartrust_pdf(self, **kw):
            sent.append(kw["registration_number"])
            return {"client_guid": "g-1"}

    async def read_plate(photo, vin):
        ocr.append(photo)
        return "CA" + str(len(ocr))

    async def originals(sub_id, fields):  # the photo store (#552): the moved car's original
        store_asked.append((sub_id, tuple(fields)))
        return {"license_disk_photo": "data:image/jpeg;base64,U1RPUkU="} if sub_id == "moved" else {}

    store = types.ModuleType("core.photo_store")
    store.originals = originals
    monkeypatch.setitem(sys.modules, "core.photo_store", store)
    monkeypatch.setattr(core, "photo_store", store, raising=False)
    monkeypatch.setattr(docstore.Collection, "find_one", spy)
    monkeypatch.setattr(cartrust, "get_kredo_client", lambda: Kredo())
    monkeypatch.setattr(cartrust, "_ocr_plate_from_disk_photo", read_plate)

    async def scenario(api, tokens, db):
        car = {"dealership_id": "DB", "dealer_id": "ub", "status": "priced", "vin": "WVWZZZ1KZAW000001",
               "photos": {"front": "A" * 5000}}
        await db.submissions.insert_many([
            {**car, "id": "inline", "license_disk_photo": "data:image/jpeg;base64,SU5MSU5F"},  # not moved yet
            {**car, "id": "moved"}])  # moved: its disc photo is in the store only
        b = auth(tokens["b"])
        order = lambda sid: api.post("/api/kredo/cartrust/order", headers=b, json={"submission_id": sid})  # noqa: E731
        codes = [(await order("inline")).status_code, (await order("moved")).status_code]
        plates = {s: (await db.submissions.find_one({"id": s}, {"_id": 0, "license_plate": 1})).get("license_plate")
                  for s in ("inline", "moved")}
        await db.submissions.update_one({"id": "moved"}, {"$unset": {"reports": ""}})
        n = len(reads)
        again = (await order("moved")).status_code
        return codes, plates, again, reads[n:]

    codes, plates, again, again_reads = run(monkeypatch, scenario)
    assert codes == [200, 200] and plates == {"inline": "CA1", "moved": "CA2"}
    assert ocr == ["data:image/jpeg;base64,SU5MSU5F", "data:image/jpeg;base64,U1RPUkU="]  # inline first, else the store
    assert store_asked == [("moved", ("license_disk_photo",))]  # the store isn't asked when the record has its own
    assert sent == ["CA1", "CA2", "CA2"]
    assert again == 200 and not any("license_disk_photo" in (p or {}) for p in again_reads)  # the plate is known now
    car_reads = [p for p in reads if p and "vin" in p]
    assert car_reads and all("license_disk_photo" not in p and "photos" not in p for p in car_reads)
