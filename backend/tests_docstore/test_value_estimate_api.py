"""#704 review: the estimate through the real routes. A covering dealer gets the same estimate on the Give cover list and
on the car (both cover routes and the standard car route) as the owner, never the guide on a list row, never the
latest TransUnion answer, and never a TransUnion price that answer superseded. A Refresh while a fetch is running
rides on it instead of paying the supplier again."""
from datetime import datetime, timedelta, timezone

from test_api_core import auth, pytestmark, run  # noqa: F401  (pytestmark: skip without a database)

RECENT = (datetime.now(timezone.utc) - timedelta(days=1)).isoformat()
DETAILS = {"make_name": "BMW", "model_name": "X1 (F48)", "derivative_name": "X1 sDRIVE18i M-SPORT",
           "year_of_production": 2025, "mileage": 34971, "mm_code": "5020560"}
NO_MATCH = {"at": "2026-12-09T08:29:14+00:00", "result_code": "MSG039", "trade": None, "retail": None,
            "list_price": None, "mm_code": None, "key": "WBA-secret-inputs"}


def _guide():
    from core.value_estimate import guide_inputs
    return {"status": "ok", "trade_price_zar": 617000.0, "retail_price_zar": 729784.89, "mm_code": "5020560",
            "resolved_year": "2025", "input_mileage": 34971, "fetched_at": "2026-12-09T08:29:49+00:00",
            "inputs": guide_inputs(DETAILS)}


def test_owner_and_covering_dealer_see_the_same_estimate_everywhere(monkeypatch):
    async def scenario(api, tokens, db):
        await db.users.update_one({"id": "ua"}, {"$set": {"is_cover_agent": True}})
        await db.submissions.insert_one({
            "id": "est-1", "reference": "TA-50", "dealership_id": "DB", "dealer_id": "ub", "status": "pending",
            "created_at": RECENT, **DETAILS, "market_values": _guide(),
            # TransUnion priced older details; its newer answer for the corrected ones has no price
            "tu_values_trade": 600000, "tu_values_retail": 700000, "tu_values_fetched_at": "2026-12-01T00:00:00+00:00",
            "tu_values_attempt": NO_MATCH})
        a, b = auth(tokens["a"]), auth(tokens["b"])
        lists = (await api.get("/api/cover/submissions", headers=a)).json()
        row = next(s for s in lists["submissions"] if s["id"] == "est-1")
        detail = (await api.get("/api/cover/submissions/est-1", headers=a)).json()["submission"]
        standard = (await api.get("/api/submissions/est-1", headers=a)).json()["submission"]
        owner = (await api.get("/api/submissions/est-1", headers=b)).json()["submission"]
        owner_list = (await api.get("/api/submissions/my", headers=b)).json()["submissions"]
        return row, detail, standard, owner, next(s for s in owner_list if s["id"] == "est-1")

    row, detail, standard, owner, owner_list = run(monkeypatch, scenario)
    for view in (row, detail, standard, owner, owner_list):
        assert view["value_estimate"]["trade"] == 617000.0 and view["value_estimate"]["retail"] == 729784.89
    for agent in (row, detail, standard):
        assert "tu_values_trade" not in agent and "tu_values_retail" not in agent  # superseded: never as current
        assert "tu_values_attempt" not in agent and "WBA-secret-inputs" not in str(agent)
    assert "market_values" not in row  # a list row carries the estimate, never the guide
    assert "market_values" not in owner_list and "WBA-secret-inputs" not in str(owner_list)
    assert owner_list["tu_values_attempt"]["at"] > owner_list["tu_values_fetched_at"]
    assert owner_list["value_estimate"]["answered"] is True
    assert owner["tu_values_attempt"]["result_code"] == "MSG039"  # the owner's app labels the older price itself


def test_transunions_price_means_no_estimate_for_anyone(monkeypatch):
    async def scenario(api, tokens, db):
        await db.users.update_one({"id": "ua"}, {"$set": {"is_cover_agent": True}})
        await db.submissions.insert_one({
            "id": "est-2", "reference": "TA-51", "dealership_id": "DB", "dealer_id": "ub", "status": "pending",
            "created_at": RECENT, **DETAILS, "market_values": _guide(),
            "tu_values_trade": 600000, "tu_values_retail": 700000, "tu_values_fetched_at": "2026-12-09T09:00:00+00:00"})
        a, b = auth(tokens["a"]), auth(tokens["b"])
        row = next(s for s in (await api.get("/api/cover/submissions", headers=a)).json()["submissions"]
                   if s["id"] == "est-2")
        detail = (await api.get("/api/cover/submissions/est-2", headers=a)).json()["submission"]
        owner = (await api.get("/api/submissions/est-2", headers=b)).json()["submission"]
        owner_list = (await api.get("/api/submissions/my", headers=b)).json()["submissions"]
        return row, detail, owner, next(s for s in owner_list if s["id"] == "est-2")

    for view in run(monkeypatch, scenario):
        assert view.get("value_estimate") is None and view["tu_values_trade"] == 600000


def test_a_refresh_during_a_fetch_rides_on_it_and_pays_nothing_more(monkeypatch):
    import routes.kredo as kredo

    calls = []

    async def fake_fetch(sub_id, failures=0, claimed_at=None):  # the supplier call, counted
        calls.append(sub_id)
        return {"status": "ok"}

    monkeypatch.setattr(kredo, "_run_market_values_fetch", fake_fetch)

    async def scenario(api, tokens, db):
        running = {"status": "loading", "fetched_at": datetime.now(timezone.utc).isoformat()}
        await db.submissions.insert_one({"id": "est-3", "reference": "TA-52", "dealership_id": "DB", "dealer_id": "ub",
                                         "status": "pending", "created_at": RECENT, **DETAILS, "market_values": running})
        b = auth(tokens["b"])
        r = await api.post("/api/submissions/est-3/market-values/refresh", headers=b)
        kept = (await db.submissions.find_one({"id": "est-3"}, {"_id": 0, "market_values": 1}))["market_values"]
        return r.status_code, r.json()["market_values"]["status"], kept, running

    status, answered, kept, running = run(monkeypatch, scenario)
    assert status == 200 and answered == "loading" and kept == running and calls == []  # nothing cleared, nothing paid
