"""Standalone VIN orders wait through closed hours without buying another report (#1449)."""
from datetime import date, datetime, timezone
from unittest.mock import AsyncMock

import pytest

from services.ownership_calendar import Calendar
from services.vin_ownership import progress, start_of_wait
from test_api_core import URL, auth, run


def utc(day, hour, minute=0):
    return datetime(2026, 12, day, hour, minute, tzinfo=timezone.utc)


def test_standalone_wait_needs_thirty_service_minutes():
    calendar = Calendar(closed_dates=[date(2026, 12, 21)])
    assert start_of_wait(calendar, utc(18, 14, 30)) == utc(18, 14, 30)
    assert start_of_wait(calendar, utc(18, 14, 31)) == utc(19, 6)
    assert start_of_wait(calendar, utc(19, 11)) == utc(22, 6)
    row = {"report_type": "kredo_cartrust", "status": "completed", "ordered_at": utc(19, 11).isoformat(),
           "result_data": {"ownership_status": "not_included"}, "ownership_starts_at": utc(22, 6).isoformat()}
    assert progress(row, utc(21, 10))["ownership_stage"] == "scheduled"
    assert progress(row, utc(22, 6))["ownership_stage"] == "processing"
    assert not progress(row, utc(22, 6, 30))
    assert not progress({**row, "result_data": {"ownership_status": "no_record"}}, utc(21, 10))


@pytest.mark.skipif(not URL, reason="needs DATABASE_URL")
def test_scheduled_standalone_order_across_dealer_views(monkeypatch):
    from routes import vin_reports
    from services import vin_ownership

    class Clock(datetime):
        @classmethod
        def now(cls, tz=None):
            return utc(19, 12)

    client = AsyncMock()
    client.order_cartrust_pdf.return_value = {"client_guid": "vin-hours"}
    monkeypatch.setattr(vin_reports, "get_kredo_client", lambda: client)
    monkeypatch.setattr(vin_reports, "now_utc", lambda: utc(19, 11).isoformat())
    monkeypatch.setattr(vin_ownership, "datetime", Clock)
    monkeypatch.setattr(vin_reports, "ownership_report_pdf", AsyncMock(return_value=b"%PDF-available"))

    async def scenario(api, tokens, db):
        headers = auth(tokens["a"])
        summary = {**headers, "Accept": "application/json; view=summary"}
        base = "/api/vin-reports"
        payload = {"make": "Porsche", "vin": "WP0ZZZ99ZTS392124", "report_type": "kredo_cartrust",
                   "registration_number": "XYZ123GP", "mileage": 30000, "request_id": "order-hours"}
        first = await api.post(base + "/order", headers=summary, json=payload)
        assert first.status_code == 200, first.text
        order = first.json()["order"]
        assert order["ownership_stage"] == "scheduled"
        assert order["ownership_resumes_at"] == utc(21, 6).isoformat()
        assert order["ownership_next_check_at"] == utc(21, 6, 30).isoformat()
        path = base + "/" + order["id"]
        await db.vin_report_orders.update_one({"id": order["id"]}, {"$set": {
            "status": "completed", "result_data": {"ownership_status": "not_included"}}})
        delivered = {**order, "status": "completed"}
        assert (await api.get(base + "/mine", headers=summary)).json()["orders"] == [delivered]
        assert (await api.get(base + "/request/order-hours", headers=summary)).json()["order"] == delivered
        assert (await api.get(path, headers=headers)).json()["order"]["result_data"]["ownership_status"] == "not_included"
        assert (await api.get(path + "/pdf", headers=headers)).content == b"%PDF-available"
        replay = await api.post(base + "/order", headers=summary, json=payload)
        assert not replay.json()["async_pending"] and replay.json()["order"] == delivered
        duplicate = await api.post(base + "/order", headers=summary, json={**payload, "request_id": "second-press"})
        assert duplicate.status_code == 409
        await vin_ownership.refresh_vin_calendar(db, Calendar(closed_dates=[date(2026, 12, 21)]), 2)
        await vin_ownership.refresh_vin_calendar(db, Calendar(), 1)  # an older worker cannot move it back
        moved = (await api.get(path, headers=headers)).json()["order"]
        assert moved["ownership_resumes_at"] == utc(22, 6).isoformat()
        await db.vin_report_orders.update_one({"id": order["id"]}, {"$set": {"result_data.ownership_status": "no_record"}})
        final = (await api.get(path, headers=headers)).json()["order"]
        assert final["status"] == "completed" and "ownership_stage" not in final
        assert (await api.post(base + "/order", headers=summary, json={**payload, "request_id": "third-press"})).status_code == 409
        await db.vin_report_orders.update_one({"id": order["id"]}, {"$set": {"result_data.ownership_status": "populated"}})
        ready = (await api.get(base + "/request/order-hours", headers=headers)).json()["order"]
        assert ready["status"] == "completed" and ready["ownership_stage"] == "received"
        assert ready["result_data"] is None
        client.order_cartrust_pdf.assert_awaited_once()

    run(monkeypatch, scenario)
