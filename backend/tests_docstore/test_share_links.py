"""#1092: a car's valuation details shared by link. Only the car's own dealership shares it, only while it is in the
live feed; the link is public and read only; it ends after 24 hours, when the car leaves the live feed or the
dealership, and a relisted car never reopens an older link; what it shows is an allowlist of the rendered fields,
never ownership, covers, offers, the plate, the submitter, market data or supplier names and results; its photos are
the car's own display copies only. The secret is never stored. All data is synthetic."""
import base64
import hashlib
import io
import json
from datetime import datetime, timedelta, timezone

from PIL import Image
from test_api_core import auth, pytestmark, run  # noqa: F401  (pytestmark: skip without a database)

VENDOR = "PLANTEDVENDOR"
PRIVATE = ("PLANTEDOWNER", "PLANTEDBANK", "PLANTEDSUBMITTER", "PLANTEDMODEL", VENDOR, "CA123456", "777777", "654321",
           "8001015009087", "0821234567")
# supplier and report-type names, anywhere in the answer (keys included), in any case
SUPPLIERS = ("kredo", "cartrust", "outvin", "bimmervin", "landrover", "osh", "lightstone", "mbtools", "ownership")
ALLOWED = {
    "id", "reference", "year", "year_registered", "year_of_production", "make_name", "model_name", "derivative_name",
    "mileage", "dealership_province", "mm_code", "tu_values_mm_code", "vin", "engine_number", "colour", "transmission",
    "fuel_type", "overall_condition", "cosmetic_condition", "interior_condition", "mechanical_condition",
    "history_condition", "service_history", "last_service_date", "factory_warranty_status", "maintenance_plan_status",
    "service_plan_status", "extras_other", "extras_fitted", "marked_panels", "reconditioning_total_zar",
    "reconditioning_items", "tu_values_trade", "tu_values_retail", "tu_values_list_price", "tu_values_fetched_at",
    "value_estimate", "vehicle_insights", "report_orders", "photos"}


def _img(colour: str) -> str:
    out = io.BytesIO()
    Image.new("RGB", (800, 600), colour).save(out, format="JPEG")
    return "data:image/jpeg;base64," + base64.b64encode(out.getvalue()).decode()


def token_of(made) -> str:
    """The secret rides after `#` in the page's address, which no server sees."""
    url = made.json()["url"]
    assert "/share#" in url and "?" not in url
    return url.split("#", 1)[1]


async def _plant(db):
    """sub-b (dealership DB, in the live feed) with everything a shared link must never show."""
    await db.users.update_one({"id": "ub"}, {"$set": {"dealer_info": {"first_name": "Bea", "last_name": "Bee",
                                                                       "phone": "0829876543"}}})
    await db.submissions.update_one({"id": "sub-b"}, {"$set": {
        "status": "priced", "company_name": "B Motors", "license_number": "CA123456", "mileage": 84500,
        "created_at": datetime.now(timezone.utc).isoformat(),
        "deal": {"dealer_offer_zar": 777777}, "submitter_name": "PLANTEDSUBMITTER",
        "market_values": {"status": "ok", "source": VENDOR, "trade": 1, "retail": 2, "model": "PLANTEDMODEL"},
        "value_estimate": {"trade": 100000, "retail": 120000, "answered": True, "model": "PLANTEDMODEL", "source": VENDOR},
        "vehicle_insights": {"model": "PLANTEDMODEL", "recalls": [{"title": "Airbag recall", "source": VENDOR}],
                             "buying_checklist": ["Check the timing chain"]},
        "outvin_spec": {"source": VENDOR}, "landrover_osh": {"dealer": VENDOR}, "market_analysis": {"model": "PLANTEDMODEL"},
        "reconditioning_items": [{"category": "Tyres", "area": "Front pair", "amount_zar": 3000, "supplier_id": VENDOR,
                                  "photo": "https://evil.example/x.jpg"}],
        "marked_panels": [{"panel": "bonnet", "state": "Scratches", "microns": 180, "note": VENDOR}],
        "reports": {"kredo_cartrust": {"status": "completed", "ownership_status": "populated", "ownership_summary": {
            "count": 1, "timeline": [{"name": "PLANTEDOWNER 8001015009087", "kind": "current", "role": "owner"},
                                     {"name": "PLANTEDBANK", "kind": "current", "role": "title_holder"}]}}},
        "dealer_info": {"phone": "0821234567"}}})
    await db.report_orders.insert_many([
        {"id": "r1", "submission_id": "sub-b", "type": "kredo_cartrust", "name": "Ownership", "status": "delivered",
         "result_data": {"owner": "PLANTEDOWNER"}},
        {"id": "r2", "submission_id": "sub-b", "type": "kredo_vin_history", "name": VENDOR, "vendor_ref": VENDOR,
         "status": "delivered", "ordered_by": "ub", "result_data": {"claim_count": 0, "source": VENDOR}},
        {"id": "r3", "submission_id": "sub-b", "type": "outvin_spec", "name": VENDOR, "status": "failed"}])
    await db.cover_offers.insert_one({"id": "co", "submission_id": "sub-b", "agent_user_id": "ua", "price_zar": 654321,
                                      "status": "active"})


def test_only_the_cars_dealership_shares_it_and_the_link_shows_only_the_rendered_fields(monkeypatch):
    async def scenario(api, tokens, db):
        await _plant(db)
        out = {"other dealer": (await api.post("/api/submissions/sub-b/share", headers=auth(tokens["a"]))).status_code,
               "admin": (await api.post("/api/submissions/sub-b/share", headers=auth(tokens["admin"]))).status_code,
               "nobody": (await api.post("/api/submissions/sub-b/share")).status_code}
        made = await api.post("/api/submissions/sub-b/share", headers=auth(tokens["b"]))
        out["made"], out["link"], token = made.status_code, made.json(), token_of(made)
        from routes import share_links
        live = share_links._live

        async def checked_live(secret, projection):
            assert projection.get("vehicle_insights") and projection.get("deal")
            assert not {"photos", "license_disk_photo", "reports", "outvin_spec", "market_analysis"} & projection.keys()
            return await live(secret, projection)

        monkeypatch.setattr(share_links, "_live", checked_live)
        read = await api.get(f"/api/share?token={token}")  # no sign-in
        monkeypatch.setattr(share_links, "_live", live)
        out["read"], out["cache"] = read.json(), read.headers.get("cache-control", "")
        out["status"] = (await api.get(f"/api/share/status?token={token}")).json()
        out["rows"] = await db.share_links.find({}, {"_id": 0}).to_list(None)
        out["token"] = token
        return out

    out = run(monkeypatch, scenario)
    assert (out["other dealer"], out["admin"], out["nobody"], out["made"]) == (404, 403, 401, 200)
    ends = datetime.fromisoformat(out["link"]["expires_at"])
    assert timedelta(hours=23, minutes=59) < ends - datetime.now(timezone.utc) <= timedelta(hours=24)
    assert out["status"] == {"expires_at": out["link"]["expires_at"]}  # the small read the open page repeats
    read = out["read"]
    car = read["car"]
    assert set(car) <= ALLOWED, set(car) - ALLOWED
    assert car["make_name"] == "VW" and car["mileage"] == 84500
    assert car["value_estimate"] == {"trade": 100000, "retail": 120000, "answered": True}
    assert set(car.get("vehicle_insights") or {}) <= {"recalls", "common_issues", "buying_checklist"}
    assert car["reconditioning_items"] == [{"category": "Tyres", "area": "Front pair", "amount_zar": 3000}]
    assert car["marked_panels"] == [{"panel": "bonnet", "state": "Scratches", "microns": 180}]
    # the ownership report is left out altogether, a failed order too; the rest by its public label only
    assert car["report_orders"] == [{"id": "0", "name": "Accident and claim history report", "status": "delivered"}]
    assert read["shared_by"] == {"name": "Bea Bee", "company": "B Motors", "phone": "0829876543"}
    text = json.dumps(read)
    assert [p for p in PRIVATE if p in text] == []
    assert [s for s in SUPPLIERS if s in text.lower()] == []
    assert "no-store" in out["cache"]
    rows = out["rows"]
    assert len(rows) == 1 and out["token"] not in json.dumps(rows, default=str)  # only the secret's hash is kept


def test_a_link_ends_with_its_hours_its_stay_in_the_feed_or_its_dealership(monkeypatch):
    async def scenario(api, tokens, db):
        await _plant(db)
        b = auth(tokens["b"])
        share = lambda: api.post("/api/submissions/sub-b/share", headers=b)  # noqa: E731
        first, second = token_of(await share()), token_of(await share())
        get = lambda t: api.get(f"/api/share?token={t}")  # noqa: E731
        out = {"live": (await get(first)).status_code,
               "unknown": (await get("x" * 32)).status_code,
               "none": (await api.get("/api/share")).status_code,
               "bad photo": (await api.get(f"/api/share/photos/not-a-digest?token={first}")).status_code}
        past = (datetime.now(timezone.utc) - timedelta(minutes=1)).isoformat()
        await db.share_links.update_one({"id": hashlib.sha256(first.encode()).hexdigest()}, {"$set": {"expires_at": past}})
        out["expired"] = (await get(first)).status_code
        out["expired status"] = (await api.get(f"/api/share/status?token={first}")).status_code
        out["expired photo"] = (await api.get(f"/api/share/photos/{'a' * 32}?token={first}")).status_code
        out["second still"] = (await get(second)).status_code
        # withdrawn, then back in the feed for a new stay before the link's 24 hours are up: the old link stays shut
        await db.submissions.update_one({"id": "sub-b"}, {"$set": {"retracted": True}})
        out["withdrawn"] = (await get(second)).status_code
        later = (datetime.now(timezone.utc) + timedelta(minutes=5)).isoformat()
        await db.submissions.update_one({"id": "sub-b"}, {"$set": {"retracted": False, "cover_relisted_at": later}})
        out["relisted, old link"] = (await get(second)).status_code
        third = token_of(await share())
        out["relisted, new link"] = (await get(third)).status_code
        await db.submissions.update_one({"id": "sub-b"}, {"$set": {"dealership_id": "DA"}})
        out["moved dealership"] = (await get(third)).status_code
        await db.submissions.update_one({"id": "sub-b"}, {"$set": {"dealership_id": "DB", "deal": {"done": True, "sold": True}}})
        out["sold"] = (await get(third)).status_code
        out["share sold"] = (await share()).status_code
        old = (datetime.now(timezone.utc) - timedelta(days=20)).isoformat()
        await db.submissions.insert_one({"id": "old-b", "dealership_id": "DB", "dealer_id": "ub", "status": "priced",
                                         "created_at": old})
        out["share out of feed"] = (await api.post("/api/submissions/old-b/share", headers=b)).status_code
        return out

    out = run(monkeypatch, scenario)
    assert out["live"] == out["second still"] == out["relisted, new link"] == 200
    gone = ("unknown", "none", "expired", "expired status", "withdrawn", "relisted, old link", "moved dealership", "sold")
    assert {k: out[k] for k in gone} == dict.fromkeys(gone, 410)  # every ended link reads the same
    assert out["bad photo"] == 404 and out["expired photo"] == 410
    assert out["share sold"] == out["share out of feed"] == 409


def test_a_link_opens_only_its_own_cars_photos(monkeypatch):
    async def scenario(api, tokens, db):
        from core import photo_store
        await _plant(db)
        await db.submissions.update_one({"id": "sub-b"}, {"$set": {
            "photos": {"front": _img("red"), "rear": "https://old-image-host.example/rear.jpg"},
            "license_disk_photo": _img("blue")}})
        await db.submissions.insert_one({"id": "sub-x", "dealership_id": "DA", "dealer_id": "ua", "status": "priced",
                                         "created_at": datetime.now(timezone.utc).isoformat(),
                                         "photos": {"front": _img("green")}})
        await photo_store.move_existing()
        token = token_of(await api.post("/api/submissions/sub-b/share", headers=auth(tokens["b"])))
        photos = (await api.get(f"/api/share?token={token}")).json()["car"]["photos"]
        digest = lambda url: url.split("/photos/", 1)[1].split("?", 1)[0]  # noqa: E731
        own = (await api.get("/api/submissions/sub-b/media", headers=auth(tokens["b"]))).json()["media"]
        other = (await api.get("/api/submissions/sub-x/media", headers=auth(tokens["a"]))).json()["media"]
        front = await api.get(photos["front"])
        return {"slots": sorted(photos), "front": (front.status_code, front.headers.get("content-type", "")),
                "disc": (await api.get(f"/api/share/photos/{digest(own['license_disk_photo'])}?token={token}")).status_code,
                "other car": (await api.get(f"/api/share/photos/{digest(other['photos']['front'])}?token={token}")).status_code,
                "wrong token": (await api.get(f"/api/share/photos/{digest(photos['front'])}?token={'y' * 32}")).status_code}

    out = run(monkeypatch, scenario)
    assert out["slots"] == ["front"]  # the older image-host link is left out
    assert out["front"][0] == 200 and out["front"][1].startswith("image/")
    assert out["disc"] == out["other car"] == 404 and out["wrong token"] == 410


def test_a_link_never_outlives_the_cars_place_in_the_feed(monkeypatch):
    async def scenario(api, tokens, db):
        nearly = (datetime.now(timezone.utc) - timedelta(days=13, hours=20)).isoformat()  # 4 hours of 14 days left
        await db.submissions.update_one({"id": "sub-b"}, {"$set": {"created_at": nearly, "status": "priced"}})
        return (await api.post("/api/submissions/sub-b/share", headers=auth(tokens["b"]))).json()

    ends = datetime.fromisoformat(run(monkeypatch, scenario)["expires_at"])
    assert ends - datetime.now(timezone.utc) < timedelta(hours=4, minutes=1)
