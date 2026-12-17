"""#509: a failed VIN report tells the dealer why, that nothing was charged and what to do next, in TradeAPP's own
words; the supplier's text stays with admins. An old failed order for a make its report doesn't cover (the Suzuki
Service History of 7 December 2026) reads as not covered."""
from test_api_core import auth, pytestmark, run  # noqa: F401  (pytestmark: skip without a database)

from core.cover_view import failed_message

ROW = {"status": "failed", "make": "BMW", "report_label": "Service History", "error": "Kredo 502 at 10.0.0.1"}


def test_each_reason_has_its_own_plain_message():
    msgs = {k: failed_message({**ROW, "failure": k}) for k in ("not_covered", "no_records", "invalid", "unavailable")}
    assert msgs["not_covered"] == "Service History isn't available for BMW. Nothing was charged."
    assert msgs["no_records"].startswith("No Service History records were found for this VIN.")
    assert "Check the VIN" in msgs["invalid"] and "order it again in a few minutes" in msgs["unavailable"]
    assert all("Nothing was charged" in m and "Kredo" not in m and "10.0.0.1" not in m for m in msgs.values())
    assert failed_message(ROW) == msgs["unavailable"]                        # no stored reason: the general message
    assert failed_message({**ROW, "status": "completed"}) is None


def test_dealers_read_the_reason_and_admins_the_stored_error(monkeypatch):
    async def scenario(api, tokens, db):
        base = {"user_id": "ua", "vin": "JSAGJB74V00164500", "ordered_at": "2026-12-07T16:23:00+00:00"}
        await db.vin_report_orders.insert_many([
            # before #509: no reason stored; Suzuki isn't covered by Service History
            {**base, "id": "o1", "make": "Suzuki", "report_type": "kredo_service_history",
             "report_label": "Service History", "status": "failed",
             "error": "The report provider couldn't complete this lookup."},
            # before #509, a make it does cover: the general message
            {**base, "id": "o2", "make": "BMW", "report_type": "kredo_service_history",
             "report_label": "Service History", "status": "failed", "error": "Kredo: upstream 500"},
            # a report type returned as stored, with the supplier's text and a reason
            {**base, "id": "o3", "make": "BMW", "report_type": "vin_history",
             "report_label": "Accident & Claim History", "status": "failed", "failure": "no_records",
             "error": "Kredo says VIN not in database"}])
        dealer = (await api.get("/api/vin-reports/mine", headers=auth(tokens["a"]))).json()["orders"]
        admin = (await api.get("/api/vin-reports/mine", headers=auth(tokens["admin"]))).json()["orders"]
        return {o["id"]: o.get("error") for o in dealer}, {o["id"]: o.get("error") for o in admin}

    dealer, admin = run(monkeypatch, scenario)
    assert dealer["o1"] == "Service History isn't available for Suzuki. Nothing was charged."
    assert dealer["o2"].startswith("Service History couldn't be fetched just now. Nothing was charged.")
    assert dealer["o3"].startswith("No Accident & Claim History records were found for this VIN.")
    assert not any("Kredo" in e or "provider" in e for e in dealer.values())
    assert admin["o2"] == "Kredo: upstream 500" and admin["o3"] == "Kredo says VIN not in database"


def test_vin_list_summary_keeps_scope_status_and_safe_failure_without_report_bodies(monkeypatch):
    async def scenario(api, tokens, db):
        base = {"user_id": "ua", "vin": "WBA8E9C50GK000001", "make": "BMW",
                "report_type": "vin_history", "report_label": "History",
                "ordered_at": "2026-12-07T16:23:00+00:00", "status": "completed",
                "result_data": {"pdf": "x" * 65536}, "callback": "private"}
        await db.vin_report_orders.insert_many([
            {**base, "id": "ready"}, {**base, "id": "other", "user_id": "ub"},
            {**base, "id": "failed", "status": "failed", "failure": "no_records", "error": "private"},
        ])
        headers = {**auth(tokens["a"]), "Accept": "application/json; view=summary"}
        rows = (await api.get("/api/vin-reports/mine", headers=headers)).json()["orders"]
        full = (await api.get("/api/vin-reports/mine", headers=auth(tokens["admin"]))).json()["orders"]
        return {o["id"]: o for o in rows}, {o["id"]: o for o in full}

    rows, full = run(monkeypatch, scenario)
    assert set(rows) == {"ready", "failed"}
    assert rows["ready"]["status"] == "completed" and rows["ready"]["vin"] == "WBA8E9C50GK000001"
    assert "Nothing was charged" in rows["failed"]["error"]
    assert "private" not in str(rows)
    assert all("result_data" not in row and "callback" not in row for row in rows.values())
    assert len(full["ready"]["result_data"]["pdf"]) == 65536


def test_a_failed_order_answers_in_plain_words_and_stores_its_reason(monkeypatch):
    async def scenario(api, tokens, db):
        from routes import vin_reports
        from services.kredo_client import KredoAPIError

        class Broken:
            async def vin_history(self, *a, **k):
                raise KredoAPIError("Kredo upstream 502 at 10.0.0.1", upstream_status=502)

        monkeypatch.setattr(vin_reports, "get_kredo_client", lambda: Broken())
        r = await api.post("/api/vin-reports/order", headers=auth(tokens["a"]), json={
            "make": "BMW", "vin": "WBA8E9C50GK000001", "report_type": "vin_history", "request_id": "fail-509-1"})
        row = await db.vin_report_orders.find_one({"request_id": "fail-509-1"}, {"_id": 0})
        return r.status_code, r.json().get("detail"), row

    status, detail, row = run(monkeypatch, scenario)
    assert status == 502
    assert detail.startswith("Accident & Claim History couldn't be fetched just now. Nothing was charged.")
    assert "Kredo" not in detail and "10.0.0.1" not in detail
    assert row["status"] == "failed" and row["failure"] == "unavailable"
    # Admins can tell what failed from the order itself, in fixed words: never the exception's or supplier's text
    # (#510 review); the dealer's answer carries none of it.
    assert row["error"] == (f"Supplier call failed: vin_history (HTTP 502); see the server log for order {row['id']}")
    assert "Kredo" not in row["error"] and "10.0.0.1" not in row["error"]
    assert "Supplier call failed" not in detail and row["id"] not in detail


def test_a_supplier_that_couldnt_answer_is_not_told_as_no_records(monkeypatch):
    """#510 review: the spec adapter answers "error" on an exception and a transient "not_found" on timeouts or 5xx
    after retries. Those are "unavailable" (502, try again); only a genuine empty answer is "no records" (404)."""
    async def scenario(api, tokens, db):
        from routes import vin_reports
        answers = {
            "empty": {"status": "not_found", "error": "No factory options are on file for this VIN yet."},
            "error": {"status": "error", "error": "The factory options report couldn't be fetched just now."},
            "timeout": {"status": "not_found", "transient": True, "error": "couldn't be fetched just now"},
            "busy": {"status": "not_found", "transient": True, "error": "couldn't be decoded just now"},
        }
        monkeypatch.setattr(vin_reports, "outvin_configured", lambda: True)
        out = {}
        for i, (case, answer) in enumerate(answers.items()):
            async def spec(_vin, answer=answer):
                return answer
            monkeypatch.setattr(vin_reports, "fetch_outvin_spec", spec)
            r = await api.post("/api/vin-reports/order", headers=auth(tokens["a"]), json={
                "make": "BMW", "vin": f"WBA8E9C50GK00000{i}", "report_type": "outvin", "request_id": f"spec-510-{i}"})
            row = await db.vin_report_orders.find_one({"request_id": f"spec-510-{i}"}, {"_id": 0})
            out[case] = (r.status_code, r.json().get("detail"), row["failure"])
        return out

    out = run(monkeypatch, scenario)
    assert out["empty"][0] == 404 and out["empty"][2] == "no_records"
    assert out["empty"][1].startswith("No OEM Spec Decode records were found for this VIN. Nothing was charged.")
    for case in ("error", "timeout", "busy"):
        status, detail, reason = out[case]
        assert status == 502 and reason == "unavailable", case
        assert "couldn't be fetched just now. Nothing was charged. Please order it again" in detail, case
