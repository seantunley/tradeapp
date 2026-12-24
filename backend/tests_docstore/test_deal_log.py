"""#829: the deal log. Only the owning dealership's managers can read it. Each entry is a plain-English line from the
audit trail: who (TradeAPP for staff and automatic tasks), what (old → new values), where (the device, never the IP
address) and when. Nothing else from the trail reaches the dealer: no field names, no data-source names, no emails,
no IP addresses."""
import json

import pytest

from test_api_core import URL, auth, run

pytestmark = pytest.mark.skipif(not URL, reason="DATABASE_URL not set (run via `npm run test:backend`)")

LOG = "/api/submissions/sub-b/deal-log"
CHROME = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36"
IPHONE_APP = "Expo/1017699 CFNetwork/1568.100.1 Darwin/24.0.0 (iPhone; iOS 18.1)"


def _entry(db, **fields):
    base = {"id": fields.pop("id"), "op": fields["event"].rsplit(".", 1)[-1], "actor_type": "user", "ip": "10.1.2.3"}
    return db.audit_events.insert_one({**base, **fields})


def test_deal_log_is_for_managers_and_tells_who_what_where_when(monkeypatch, sent):
    async def scenario(api, tokens, db):
        await db.users.update_one({"id": "ua"}, {"$set": {"dealer_info": {"first_name": "Lesedi", "last_name": "Moloi"},
                                                         "is_manager": True}})
        await db.users.update_one({"id": "ub"}, {"$set": {"dealer_info": {"first_name": "Pieter", "last_name": "Botha"}}})
        refused = {
            "dealer, not a manager": (await api.get(LOG, headers=auth(tokens["b"]))).status_code,
            "another dealership's manager": (await api.get(LOG, headers=auth(tokens["a"]))).status_code,
            "admin": (await api.get(LOG, headers=auth(tokens["admin"]))).status_code,
        }
        await db.users.update_one({"id": "ub"}, {"$set": {"is_manager": True}})
        owner = {**auth(tokens["b"]), "User-Agent": CHROME}
        await db.cover_offers.insert_one({"id": "cov-1", "submission_id": "sub-b", "agent_user_id": "ua",
                                          "agent_dealership_id": "DA", "price_zar": 260000, "status": "active"})
        await _entry(db, id="e1", at="2026-12-10T08:00:00+00:00", event="submissions.insert", collection="submissions",
                     entity_id="sub-b", actor_id="ub", actor_dealership_id="DB", actor_email="b@example.com",
                     user_agent=CHROME, document={"status": "pending"})
        await _entry(db, id="e2", at="2026-12-10T09:00:00+00:00", event="submissions.update", collection="submissions",
                     entity_id="sub-b", actor_type="system", actor_id=None, changed_fields=["status", "reports"],
                     changes={"status": ["pending", "priced"], "reports": [None, {"kredo_cartrust": {"owner": "Jan"}}]})
        await _entry(db, id="e3", at="2026-12-10T10:00:00+00:00", event="cover_offers.insert", collection="cover_offers",
                     entity_id="cov-1", actor_id="ua", actor_dealership_id="DA", actor_email="a@example.com",
                     user_agent=IPHONE_APP, document={"price_zar": 260000, "agent_user_id": "ua"})
        await _entry(db, id="e4", at="2026-12-10T11:00:00+00:00", event="cover_offers.update", collection="cover_offers",
                     entity_id="cov-1", actor_id="ua", actor_dealership_id="DA", user_agent=IPHONE_APP,
                     changed_fields=["price_zar"], changes={"price_zar": [260000, 265000]})
        await _entry(db, id="e5", at="2026-12-10T12:00:00+00:00", event="submissions.update", collection="submissions",
                     entity_id="sub-b", actor_id="adm", actor_role="admin", actor_email="admin@example.com",
                     user_agent=CHROME, changed_fields=["mileage", "outvin_spec", "idempotency_key"],
                     changes={"mileage": [88000, 90000], "outvin_spec": [None, {"options": ["x"]}]})
        await _entry(db, id="e6", at="2026-12-10T13:00:00+00:00", event="api.request", collection="app",
                     path="/api/submissions/sub-b/valuation-dealer-file.pdf", method="GET", actor_id="ub",
                     actor_dealership_id="DB", user_agent=CHROME, details={"status": 200})
        await _entry(db, id="e8", at="2026-12-10T14:00:00+00:00", event="submissions.update", collection="submissions",
                     entity_id="sub-b", actor_id="ub", actor_dealership_id="DB", user_agent=CHROME,
                     changed_fields=["deal"], changes={"deal": [{}, {"dealer_offer_zar": 249000,
                                                                   "dealer_offer_history": [{"by_name": "Pieter"}]}]})
        await _entry(db, id="e9", at="2026-12-10T15:00:00+00:00", event="submissions.update", collection="submissions",
                     entity_id="sub-b", actor_id="ub", actor_dealership_id="DB", user_agent=CHROME, changed_fields=["deal"],
                     changes={"deal": [{"dealer_offer_zar": 249000}, {"dealer_offer_zar": 249000, "done": True,
                                                                     "buyer": {"kind": "cover", "cover_id": "cov-1"}}]})
        await _entry(db, id="e7", at="2026-12-10T13:05:00+00:00", event="api.request", collection="app",
                     path="/api/submissions/sub-b/valuation.pdf", method="GET", actor_id="ub", details={"status": 403})
        await api.get(LOG, headers=owner)
        sent.clear()
        response = await api.get(LOG, headers=owner)
        assert len(sent) == 5, sent  # sign-in, the car, what is on it, its trail, the people named (#1444)
        return refused, response.status_code, response.json()

    refused, status, body = run(monkeypatch, scenario)
    assert refused == {"dealer, not a manager": 403, "another dealership's manager": 403, "admin": 403}
    assert status == 200 and body["truncated"] is False
    rows = [(e["who"], e["dealership"], e["what"], e["detail"], e["kind"], e["device"]) for e in body["entries"]]
    expected = [  # in this order (other rows, such as the test's own inserts, may sit between them)
        ("Pieter Botha", "B Motors", "Submitted the vehicle", None, "vehicle", "Chrome on Windows"),
        ("TradeAPP", None, "Completed the checks", None, "checks", ""),
        ("TradeAPP", None, "Updated vehicle history reports", None, "vehicle", ""),
        ("Lesedi Moloi", "A Motors", "Placed a cover", "R 260 000", "covers", "TradeAPP app on iPhone"),
        ("Lesedi Moloi", "A Motors", "Raised the cover", "R 260 000 → R 265 000", "covers", "TradeAPP app on iPhone"),
        ("TradeAPP", None, "Changed mileage", "88 000 km → 90 000 km", "vehicle", ""),
        ("TradeAPP", None, "Updated factory options", None, "vehicle", ""),
        ("Pieter Botha", "B Motors", "Downloaded the Dealer File", None, "documents", "Chrome on Windows"),
    ]
    assert [r for r in rows if r in expected] == expected, rows
    assert not any(r[2] == "Downloaded the Trust Report" for r in rows)  # a refused download didn't happen
    assert ("Pieter Botha", "B Motors", "Set My Offer", "R 249 000", "deal", "Chrome on Windows") in rows
    assert ("Pieter Botha", "B Motors", "Recorded the outcome: Deal Done", "sold to Lesedi Moloi · A Motors", "deal",
            "Chrome on Windows") in rows
    text = json.dumps(body)
    for hidden in ("10.1.2.3", "@example.com", "kredo", "cartrust", "outvin", "\"Jan\"", "idempotency", "admin@"):
        assert hidden.lower() not in text.lower(), hidden


def test_ownership_orders_typed_notes_and_cents_read_right():
    """#831 review: an ownership report order shows who ordered it, with no contents; text a dealer types is
    summarised, never printed; amounts keep their cents."""
    from core.deal_log import _Names, _translate

    names = _Names({}, {}, {}, {})
    order = {"event": "report.ordered", "collection": "submissions", "entity_id": "s1",
             "details": {"kind": "kredo_cartrust", "status": "pending"}}
    assert _translate(order, names) == [("Ordered an ownership, finance and microdot report", None, "reports")]
    # Another report's purchase: its report_orders insert says "Ordered"; its later report.ordered event adds nothing.
    purchase = {"event": "report_orders.insert", "collection": "report_orders", "op": "insert", "entity_id": "o1",
                "document": {"type": "outvin"}}
    named = {"event": "report.ordered", "collection": "report_orders", "entity_id": "o1", "details": {"status": "delivered"}}
    assert [w for e in (purchase, named) for w, _, _ in _translate(e, names)] == ["Ordered a factory options report"]
    from core.deal_log import _ordered
    assert _ordered("VIN history report") == "Ordered a VIN history report"
    assert _ordered("Factory options report") == "Ordered a factory options report"

    def edit(field, old, new):
        return _translate({"event": "submissions.update", "collection": "submissions", "op": "update",
                           "changes": {field: {"old": old, "new": new}}, "changed_fields": [field]}, names)

    for field in ("extras_other", "stock_number"):
        lines = edit(field, "", "Call Thabo on 082 555 0101")
        assert lines and all("Thabo" not in (d or "") and "082" not in w for w, d, _ in lines), lines
    assert edit("reconditioning_total_zar", 850.10, 850.40) == [("Changed recon total", "R 850.10 → R 850.40", "vehicle")]
    assert edit("reconditioning_total_zar", 850, 900) == [("Changed recon total", "R 850 → R 900", "vehicle")]


def test_every_accident_and_claim_history_lookup_shows_once(monkeypatch):
    """#831 review: the lookup route writes its report_orders row on the first lookup and refreshes it on a later
    one, and names every lookup on the car. Written through the real writers and read through the API: one entry
    per lookup."""
    async def scenario(api, tokens, db):
        from core import business_events
        await db.users.update_one({"id": "ub"}, {"$set": {"is_manager": True}})
        for n in (1, 2):  # as routes/kredo_vin_history.py does: the row and its event in one transaction (#326)
            async with business_events.change():
                if n == 1:
                    await db.report_orders.insert_one({"id": "kvh-1", "submission_id": "sub-b", "type": "kredo_vin_history",
                                                       "name": "Accident / Claim History", "status": "delivered",
                                                       "ordered_at": "2026-12-11T08:00:00+00:00"})
                else:
                    await db.report_orders.update_one({"id": "kvh-1"}, {"$set": {"delivered_at": "2026-12-11T09:00:00+00:00"}})
                await business_events.emit("report.ordered", "VIN history looked up (paid)", "submissions", "sub-b",
                                           dealership_id="DB", kind="kredo_vin_history")
        return (await api.get(LOG, headers=auth(tokens["b"]))).json()

    body = run(monkeypatch, scenario)
    lines = [e["what"] for e in body["entries"] if e["kind"] == "reports"]
    assert lines == ["Looked up the accident and claim history"] * 2, lines


def test_an_automatic_close_is_nobodys_doing(monkeypatch):
    """Review M19 (#1499). A car past its time closes by itself when somebody opens a list of outcomes. The log said that
    person had recorded "No Deal Done". It is TradeAPP's now, in entries recorded before the fix too."""
    from datetime import datetime, timedelta, timezone
    import docstore
    import governance

    async def scenario(api, tokens, db):
        monkeypatch.setattr(governance, "_db", db)
        monkeypatch.setattr(docstore, "AUDIT_HOOK", governance.change_entries)  # the trail, as at server start
        await db.users.update_one({"id": "ub"}, {"$set": {"is_manager": True, "dealer_info": {"first_name": "Pieter", "last_name": "Botha"}}})
        await db.users.update_one({"id": "ua"}, {"$set": {"dealer_info": {"first_name": "Lesedi", "last_name": "Moloi"}}})
        ago = lambda days: (datetime.now(timezone.utc) - timedelta(days=days)).isoformat()  # noqa: E731
        await db.submissions.update_one({"id": "sub-b"}, {"$set": {"status": "priced", "created_at": ago(40), "priced_at": ago(40)}})
        await db.cover_offers.insert_many([{"id": f"cov-{n}", "submission_id": "sub-b", "agent_user_id": "ua", "agent_dealership_id": "DA",
                                            "price_zar": 100000, "status": "active", "created_at": ago(39), "updated_at": ago(39)} for n in (1, 2)])
        owner = {**auth(tokens["b"]), "User-Agent": CHROME}
        await db.audit_events.delete_many({})
        assert (await api.get("/api/stats/deal-outcomes/list", headers=owner)).status_code == 200
        kept = await db.audit_events.find({"op": "update"}, {"_id": 0}).to_list(None)
        new = (await api.get(LOG, headers=owner)).json()["entries"]
        # The same change as the older server recorded it, with one the reader did make in another request.
        await db.audit_events.delete_many({})
        seen = {"actor_id": "ub", "actor_dealership_id": "DB", "user_agent": CHROME}
        await _entry(db, id="o1", at=ago(3), event="submissions.update", collection="submissions", entity_id="sub-b",
                     request_id="r1", changed_fields=["deal"], changes={"deal": [None, {"done": False, "auto_expired": True}]}, **seen)
        await _entry(db, id="o2", at=ago(3), event="cover_offers.update", collection="cover_offers", entity_id="cov-1",
                     request_id="r1", changed_fields=["status"], changes={"status": ["active", "closed"]}, **seen)
        await _entry(db, id="o3", at=ago(2), event="submissions.update", collection="submissions", entity_id="sub-b",
                     request_id="r2", changed_fields=["deal"], changes={"deal": [
                         {"done": False, "auto_expired": True}, {"done": False, "auto_expired": False, "no_deal_reason": "Other"}]}, **seen)
        await _entry(db, id="o4", at=ago(1), event="submissions.update", collection="submissions", entity_id="sub-b",
                     request_id="r3", changed_fields=["deal"], changes={"deal": [{"done": None}, {"done": False, "no_deal_reason": "Other"}]}, **seen)
        old = (await api.get(LOG, headers=owner)).json()["entries"]
        return kept, new, old

    kept, new, old = run(monkeypatch, scenario)
    line = lambda e: (e["who"], e["what"], e["device"])  # noqa: E731
    closed = "Cover from Lesedi Moloi · A Motors closed"
    assert {(e["actor_type"], e["actor_id"], e["actor_name"], e.get("ip"), e.get("user_agent")) for e in kept
            if e["collection"] in ("submissions", "cover_offers")} == {("system", None, "outcome-expiry", None, None)}
    assert [line(e) for e in new if e["kind"] in ("deal", "covers")] == [
        ("TradeAPP", "Closed automatically, no outcome recorded", ""), ("TradeAPP", closed, ""), ("TradeAPP", closed, "")]
    old = [line(e) for e in old]
    assert old[:2] == [("TradeAPP", "Closed automatically, no outcome recorded", ""), ("TradeAPP", closed, "")]
    assert ("Pieter Botha", "Recorded the outcome: No Deal Done", "Chrome on Windows") in old
    assert not any(who == "TradeAPP" for who, _, _ in old[2:])
