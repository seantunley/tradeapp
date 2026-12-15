"""#1092: a car's valuation details shared by link. Only the car's own dealership shares it, only while it is in the
live feed; the link is public and read only; it ends after 24 hours, or when the car leaves the live feed; and what it
shows is the covering dealer's allowlist without ownership, covers, offers or the plate. The secret is never stored.
All data is synthetic."""
import json
from datetime import datetime, timedelta, timezone

from test_api_core import auth, pytestmark, run  # noqa: F401  (pytestmark: skip without a database)

PRIVATE = ("PLANTEDOWNER", "PLANTEDBANK", "CA123456", "777777", "654321", "8001015009087", "0821234567",
           "kredo_cartrust", "ownership")


async def _plant(db):
    """sub-b (dealership DB, in the live feed) with everything a shared link must never show."""
    await db.users.update_one({"id": "ub"}, {"$set": {"dealer_info": {"first_name": "Bea", "last_name": "Bee",
                                                                       "phone": "0829876543"}}})
    await db.submissions.update_one({"id": "sub-b"}, {"$set": {
        "status": "priced", "company_name": "B Motors", "license_number": "CA123456", "mileage": 84500,
        "deal": {"dealer_offer_zar": 777777},
        "reports": {"kredo_cartrust": {"status": "completed", "ownership_status": "populated", "ownership_summary": {
            "count": 1, "timeline": [{"name": "PLANTEDOWNER 8001015009087", "kind": "current", "role": "owner"},
                                     {"name": "PLANTEDBANK", "kind": "current", "role": "title_holder"}]}}},
        "dealer_info": {"phone": "0821234567"}}})
    await db.report_orders.insert_many([
        {"id": "r1", "submission_id": "sub-b", "type": "kredo_cartrust", "name": "Ownership", "status": "delivered",
         "result_data": {"owner": "PLANTEDOWNER"}},
        {"id": "r2", "submission_id": "sub-b", "type": "kredo_vin_history", "name": "Accident and claim history",
         "status": "delivered", "ordered_by": "ub", "result_data": {"claim_count": 0}}])
    await db.cover_offers.insert_one({"id": "co", "submission_id": "sub-b", "agent_user_id": "ua", "price_zar": 654321,
                                      "status": "active"})


def test_only_the_cars_dealership_shares_it_and_the_link_shows_no_private_detail(monkeypatch):
    async def scenario(api, tokens, db):
        await _plant(db)
        out = {"other dealer": (await api.post("/api/submissions/sub-b/share", headers=auth(tokens["a"]))).status_code,
               "admin": (await api.post("/api/submissions/sub-b/share", headers=auth(tokens["admin"]))).status_code,
               "nobody": (await api.post("/api/submissions/sub-b/share")).status_code}
        made = await api.post("/api/submissions/sub-b/share", headers=auth(tokens["b"]))
        out["made"] = made.status_code
        out["link"] = made.json()
        token = out["link"]["url"].rsplit("/", 1)[1]
        out["read"] = (await api.get(f"/api/share?token={token}")).json()  # no sign-in
        out["rows"] = await db.share_links.find({}, {"_id": 0}).to_list(None)
        out["token"] = token
        return out

    out = run(monkeypatch, scenario)
    assert (out["other dealer"], out["admin"], out["nobody"], out["made"]) == (404, 403, 401, 200)
    ends = datetime.fromisoformat(out["link"]["expires_at"])
    assert timedelta(hours=23, minutes=59) < ends - datetime.now(timezone.utc) <= timedelta(hours=24)
    read = out["read"]
    assert read["car"]["make_name"] == "VW" and read["car"]["mileage"] == 84500
    assert read["shared_by"] == {"name": "Bea Bee", "company": "B Motors", "phone": "0829876543"}
    assert [r["name"] for r in read["car"]["report_orders"]] == ["Accident and claim history"]
    text = json.dumps(read)
    assert [p for p in PRIVATE if p in text] == []  # no owner, title holder, plate, offer, cover, ID or seller phone
    assert "result_data" not in text and "license_number" not in text
    rows = out["rows"]
    assert len(rows) == 1 and out["token"] not in json.dumps(rows, default=str)  # only the secret's hash is kept


def test_a_link_ends_after_its_hours_or_when_the_car_leaves_the_feed(monkeypatch):
    async def scenario(api, tokens, db):
        await _plant(db)
        b = auth(tokens["b"])
        first = (await api.post("/api/submissions/sub-b/share", headers=b)).json()["url"].rsplit("/", 1)[1]
        second = (await api.post("/api/submissions/sub-b/share", headers=b)).json()["url"].rsplit("/", 1)[1]
        out = {"live": (await api.get(f"/api/share?token={first}")).status_code,
               "unknown": (await api.get("/api/share?token=" + "x" * 32)).status_code,
               "bad photo": (await api.get(f"/api/share/photos/not-a-digest?token={first}")).status_code}
        past = (datetime.now(timezone.utc) - timedelta(minutes=1)).isoformat()
        import hashlib
        await db.share_links.update_one({"id": hashlib.sha256(first.encode()).hexdigest()},
                                        {"$set": {"expires_at": past}})
        out["expired"] = (await api.get(f"/api/share?token={first}")).status_code
        out["expired photo"] = (await api.get(f"/api/share/photos/{'a' * 32}?token={first}")).status_code
        out["second still"] = (await api.get(f"/api/share?token={second}")).status_code
        await db.submissions.update_one({"id": "sub-b"}, {"$set": {"deal": {"done": True, "sold": True}}})
        out["sold"] = (await api.get(f"/api/share?token={second}")).status_code
        out["share sold"] = (await api.post("/api/submissions/sub-b/share", headers=b)).status_code
        old = (datetime.now(timezone.utc) - timedelta(days=20)).isoformat()
        await db.submissions.insert_one({"id": "old-b", "dealership_id": "DB", "dealer_id": "ub", "status": "priced",
                                         "created_at": old})
        out["share out of feed"] = (await api.post("/api/submissions/old-b/share", headers=b)).status_code
        return out

    out = run(monkeypatch, scenario)
    assert out["live"] == 200 and out["second still"] == 200
    assert out["unknown"] == out["expired"] == out["sold"] == 410  # unknown, expired and ended read the same
    assert out["bad photo"] == 404 and out["expired photo"] == 410
    assert out["share sold"] == out["share out of feed"] == 409


def test_a_link_never_outlives_the_cars_place_in_the_feed(monkeypatch):
    async def scenario(api, tokens, db):
        nearly = (datetime.now(timezone.utc) - timedelta(days=13, hours=20)).isoformat()  # 4 hours of 14 days left
        await db.submissions.update_one({"id": "sub-b"}, {"$set": {"created_at": nearly, "status": "priced"}})
        return (await api.post("/api/submissions/sub-b/share", headers=auth(tokens["b"]))).json()

    ends = datetime.fromisoformat(run(monkeypatch, scenario)["expires_at"])
    assert ends - datetime.now(timezone.utc) < timedelta(hours=4, minutes=1)
