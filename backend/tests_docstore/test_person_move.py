"""Moving a person to another dealership (#1612): what they could reach at the old one stays there."""
from test_api_core import auth, pytestmark, run  # noqa: F401  (pytestmark: skip without a database)

NOW = "2026-12-20T08:00:00+00:00"


async def _history(db, uid="ub", site="DB"):
    """What someone leaves behind at a dealership: a car with its outcome, a stock item, a report and a draft."""
    from core.util import now_utc
    at = now_utc()
    await db.submissions.insert_one({
        "id": "sold", "reference": "TA-77", "dealership_id": site, "dealer_id": uid, "status": "priced", "price": 1,
        "make_name": "Toyota", "model_name": "Hilux", "created_at": at, "submitted_at": at, "priced_at": at,
        "deal": {"done": True, "sold": True, "sale_price_zar": 100000, "updated_at": at}})
    await db.stock_items.insert_one({"id": "st", "submission_id": "sold", "dealership_id": site, "dealer_id": uid,
                                     "stock_number": "S1", "vin": "OLDSTOCKVIN", "created_at": at})
    await db.vin_report_orders.insert_one({
        "id": "vo", "user_id": uid, "user_role": "dealer", "dealership_id": site, "vin": "OLDREPORTVIN", "make": "BMW",
        "report_type": "outvin", "report_label": "Vehicle build", "status": "completed", "ordered_at": at, "completed_at": at,
        "request_id": "press-old-1", "result_data": {}})


async def _reach(api, h) -> dict:
    """How much of `_history` this session can read."""
    outcomes = (await api.get("/api/stats/deal-outcomes", headers=h)).json()
    page = await api.post("/api/stats/deal-outcomes/page", headers=h, json={"bucket": "deal_done"})
    return {"counts": outcomes["deal_done"],
            "list": "TA-77" in (await api.get("/api/stats/deal-outcomes/list", headers=h)).text,
            "page": "TA-77" in page.text and page.status_code == 200,
            "stock": "OLDSTOCKVIN" in (await api.get("/api/stock", headers=h)).text,
            "csv": "S1" in (await api.get("/api/stock/export.csv", headers=h)).text,
            "orders": "OLDREPORTVIN" in (await api.get("/api/vin-reports/mine", headers=h)).text,
            "press": (await api.get("/api/vin-reports/request/press-old-1", headers=h)).status_code,
            "order": (await api.get("/api/vin-reports/vo", headers=h)).status_code,
            "pdf": (await api.get("/api/vin-reports/vo/pdf", headers=h)).status_code}


ALL = {"counts": 1, "list": True, "page": True, "stock": True, "csv": True, "orders": True, "press": 200, "order": 200, "pdf": 200}
NONE = {"counts": 0, "list": False, "page": False, "stock": False, "csv": False, "orders": False, "press": 404, "order": 403, "pdf": 403}


def test_a_persons_own_records_are_read_only_at_their_dealership(monkeypatch):
    """Deal outcomes, stock and VIN reports were also found by the person's id alone, whatever their dealership."""
    async def scenario(api, tokens, db):
        await _history(db)
        b = auth(tokens["b"])
        before = await _reach(api, b)
        await db.users.update_one({"id": "ub"}, {"$set": {"dealership_id": "DA"}})
        after = await _reach(api, b)
        # A row from before dealerships still belongs to whoever made it.
        await db.vin_report_orders.update_one({"id": "vo"}, {"$unset": {"dealership_id": ""}})
        return before, after, (await api.get("/api/vin-reports/vo", headers=b)).status_code

    before, after, legacy = run(monkeypatch, scenario)
    assert before == ALL
    assert after == NONE
    assert legacy == 200
