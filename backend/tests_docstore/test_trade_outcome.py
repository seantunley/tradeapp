"""The trade outcome (#193, docs/design/README.md): a done deal names its buyer (a cover on this car, a dealer outside
TradeAPP, or kept for stock) and the agreed price; a no deal gives one of the listed reasons. A cover on another car
can't be the buyer, and switching the outcome clears what belonged to the other one."""
from test_api_core import URL, auth, pytestmark, run  # noqa: F401  (pytestmark: skip without a database)


def test_outcome_records_buyer_price_and_reason(monkeypatch):
    async def scenario(api, tokens, db):
        h = auth(tokens["b"])
        await db.users.update_one({"id": "ub"}, {"$set": {"is_manager": True}})
        await db.users.update_one({"id": "ua"}, {"$set": {"dealer_info": {"first_name": "Sipho", "last_name": "Ndlovu"}}})
        await db.cover_offers.insert_many([
            {"id": "cov-1", "submission_id": "sub-b", "agent_user_id": "ua", "agent_dealership_id": "DA",
             "price_zar": 338000, "created_at": "2026-12-03T08:00:00+00:00"},
            {"id": "cov-other-car", "submission_id": "sub-x", "agent_user_id": "ua", "agent_dealership_id": "DA",
             "price_zar": 1000, "created_at": "2026-12-03T08:00:00+00:00"}])
        patch = lambda body: api.patch("/api/submissions/sub-b/deal", headers=h, json=body)  # noqa: E731
        out = {
            "wrong car": (await patch({"done": True, "buyer": {"kind": "cover", "cover_id": "cov-other-car"}})).status_code,
            "bad kind": (await patch({"done": True, "buyer": {"kind": "friend"}})).status_code,
            "buyer without done": (await patch({"done": None, "buyer": {"kind": "stock"}})).status_code,
            "bad reason": (await patch({"done": False, "no_deal_reason": "Weather"})).status_code,
        }
        done = await patch({"done": True, "buyer": {"kind": "cover", "cover_id": "cov-1"}, "final_price_zar": 335000})
        out["done"] = done.status_code, done.json()["deal"]
        out["reason while done"] = (await patch({"no_deal_reason": "Other"})).status_code
        nodeal = await patch({"done": False, "no_deal_reason": "Covers too low"})
        out["nodeal"] = nodeal.status_code, nodeal.json()["deal"]
        stock = await patch({"done": True, "buyer": {"kind": "stock"}, "final_price_zar": 300000})
        out["stock"] = stock.json()["deal"]
        return out

    out = run(monkeypatch, scenario)
    assert out["wrong car"] == 400 and out["bad kind"] == 400       # only a cover on this car can be the buyer
    assert out["buyer without done"] == 400 and out["bad reason"] == 400
    status, deal = out["done"]
    assert status == 200 and deal["done"] is True and deal["final_price_zar"] == 335000
    assert deal["buyer"] == {"kind": "cover", "cover_id": "cov-1", "cover_price_zar": 338000,
                             "name": "Sipho Ndlovu", "dealership": "A Motors"}
    assert out["reason while done"] == 400                           # a reason belongs to a no deal
    status, deal = out["nodeal"]
    assert status == 200 and deal["no_deal_reason"] == "Covers too low"
    assert deal["buyer"] is None and deal["final_price_zar"] is None  # the done deal's buyer and price are cleared
    deal = out["stock"]
    assert deal["buyer"] == {"kind": "stock"} and deal["no_deal_reason"] is None
