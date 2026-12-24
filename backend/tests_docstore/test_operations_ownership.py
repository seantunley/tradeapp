"""Ownership NOC access, settings and queue measurements."""
from datetime import datetime

from test_api_core import auth, pytestmark, run  # noqa: F401
from test_operations_insights import _strong_token

URL = "/api/operations/ownership"


def test_calendar_permissions_validation_revision_audit_and_wake(monkeypatch):
    async def scenario(api, tokens, db):
        import governance
        from core import ops_operator
        from routes import cartrust_reorder
        monkeypatch.setattr(governance, "_db", db)
        wakes = []
        monkeypatch.setattr(cartrust_reorder, "nudge", lambda: wakes.append(True))
        assert (await api.get(URL, headers=auth(tokens["a"]))).status_code == 403
        password_hash = (await db.users.find_one({"id": "adm"}))["password_hash"]
        pwv = ops_operator.password_version(password_hash)
        strong = auth(_strong_token(pwv=pwv))
        stale = auth(_strong_token(minutes_ago=60, pwv=pwv))
        result = await api.get(URL, headers=strong)
        assert "no-store" in result.headers["cache-control"]
        original = result.json()
        assert original["change_needs"] == "operator" and original["revision"] == 0
        assert original["average_minutes"] is None and original["success_percent"] is None
        calendar = {**original["calendar"], "closed_dates": ["2026-12-25"], "saturday": None}
        edit = {"calendar": calendar, "revision": 0, "reason": "Year-end closures"}
        assert (await api.patch(URL, headers=strong, json=edit)).status_code == 403
        await db.users.update_one({"id": "adm"}, {"$set": {"security_operator": True}})
        assert (await api.get(URL, headers=stale)).json()["change_needs"] == "mfa"
        refused = await api.patch(URL, headers=stale, json=edit)
        assert refused.status_code == 403 and refused.json()["detail"]["step_up"] == "mfa"  # the app reads it there
        for bad in ({"reason": "     "}, {"calendar": {}}, {"calendar": {**calendar, "weekdays": None}},
                    {"calendar": {**calendar, "weekdays": {"start": "08:00", "end": "08:15"}}},
                    {"calendar": {**calendar, "closed_dates": ["2026-12-25"] * 2}}):
            assert (await api.patch(URL, headers=strong, json={**edit, **bad})).status_code == 422
        assert (await api.patch(URL, headers=strong, json=edit)).json() == {"calendar": calendar, "revision": 1}
        assert (await api.patch(URL, headers=strong, json=edit)).status_code == 409
        saved = (await api.get(URL, headers=strong)).json()
        assert saved["calendar"] == calendar and saved["can_change"] and saved["revision"] == 1
        assert wakes == [True]
        event = await db.audit_events.find_one({"event": "operations.ownership"})
        assert event["details"] == {"before": original["calendar"], "after": calendar, "revision": 1}
        assert edit["reason"] in str(event)

    run(monkeypatch, scenario)


def test_queue_counts_service_windows_and_sast_day(monkeypatch):
    async def scenario(api, tokens, db):
        from routes.operations_ownership import _metrics
        from services.ownership_calendar import Calendar

        now = datetime.fromisoformat("2026-12-21T08:00:00+00:00")
        due = "2026-12-21T07:45:00+00:00"
        retry = {"ordered_at": "2026-12-20T22:05:00+00:00"}
        reports = [
            {"status": "pending"},
            {"hold": {"open": True, "due_at": due}, "auto_reorder": retry},
            {"hold": {"open": True, "resumes_at": "2026-12-22T06:00:00+00:00"}},
            {"status": "completed", "auto_reorder": retry, "ownership_status": "populated", "ordered_at": "2026-12-20T21:50:00+00:00",
             "ownership_received_at": "2026-12-20T22:10:00+00:00"},
            {"status": "completed", "auto_reorder": retry, "hold": {"open": False}, "note": "a\x00b"},
            {"status": "completed", "auto_reorder": {"ordered_at": "2026-12-20T21:59:00+00:00"}},
            # Not today's work, or not readable as it: a finished report, dates that aren't text, a hold said in words.
            {"status": "completed", "ownership_status": "populated", "ordered_at": "2026-12-19T08:00:00+00:00",
             "ownership_received_at": "2026-12-19T08:20:00+00:00"},
            {"status": "completed", "ownership_received_at": 20261221, "auto_reorder": {"ordered_at": None}},
            {"status": "failed", "hold": {"open": "true"}},
            None,
        ]
        await db.submissions.insert_many([{"id": f"ownership-{i}", "reports": {"kredo_cartrust": r}}
                                          for i, r in enumerate(reports)])
        metrics = await _metrics(Calendar(), now)
        assert metrics["overdue"] == 1 and metrics["processing"] == 2 and metrics["scheduled"] == 1
        assert metrics["average_minutes"] == 20 and metrics["success_percent"] == 50
        assert metrics["reorders_today"] == 3
        closed = await _metrics(Calendar(closed_dates=["2026-12-21"]), now)
        assert not closed["is_open"] and closed["overdue"] == closed["processing"] == 0
        assert closed["scheduled"] == 3 and closed["next_open"].isoformat() == "2026-12-22T06:00:00+00:00"

    run(monkeypatch, scenario)
