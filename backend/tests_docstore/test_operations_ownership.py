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


VIN = "WVWZZZ6RZEY000321"
AGO = "2026-01-02T08:00:00+00:00"


def test_staff_release_an_unconfirmed_order_and_put_a_kept_report_on_the_right_order_only(monkeypatch):
    """#1499: the orders the supplier never confirmed and the reports that matched no order are listed for admins; an
    operator releases, attaches (the same VIN only, charged once) or dismisses, with a reason, audited. Nothing here
    orders anything."""
    async def scenario(api, tokens, db):
        import governance
        from core import ops_operator
        from routes import cartrust
        charged = []

        async def charge(*args, **_k):
            charged.append(args[:3])
        monkeypatch.setattr(governance, "_db", db)
        monkeypatch.setattr(cartrust.billing_capture, "report", charge)

        async def pdf(_ref, _url):
            return {"pdf_b64": "JVBERi0=", "size_bytes": 5}
        monkeypatch.setattr(cartrust, "_fetch_and_host_cartrust_pdf", pdf)
        monkeypatch.setattr(cartrust, "_verify_cartrust_signature", lambda *a, **k: True)
        monkeypatch.setenv("KREDO_API_KEY", "test-key")
        kct = {"ordered_at": AGO, "ordered_by_id": "ua", "vin": VIN}

        def car(cid, vin=VIN, **report):
            return {"id": cid, "reference": f"TA-{cid}", "dealership_id": "DA", "dealer_id": "ua", "vin": vin,
                    "reports": {"kredo_cartrust": {**kct, "vin": vin, **report}}}
        await db.submissions.insert_many([
            car("lost", status="ordering", dispatched_at=AGO, ack={"client_guid": "g-lost"}),
            # From before: neither a reference nor a VIN on the order.
            {**car("old"), "reports": {"kredo_cartrust": {"status": "ordering", "dispatched_at": AGO, "ordered_at": AGO,
                                                          "ordered_by_id": "ua"}}},
            car("other-vin", vin="AHTZZZ1KZAW000002", status="ordering", dispatched_at=AGO, ack={"client_guid": "g-ov"}),
            car("done", status="completed", ownership_status="populated", ack={"client_guid": "g-done"}),
            car("never-sent", status="ordering", ack={"client_guid": "g-ns"})])

        for ts, guid in (("2000", "g-unknown"), ("2001", "g-junk")):
            sent = await api.post("/api/kredo/cartrust/callback", headers={
                cartrust.CARTRUST_HMAC_HEADER: "s", cartrust.CARTRUST_TIMESTAMP_HEADER: ts}, json={
                "vin": VIN, "client_guid": guid, "download_url": "https://k/r.pdf", "status": "completed"})
            assert sent.json()["quarantined"], sent.text
        pwv = ops_operator.password_version((await db.users.find_one({"id": "adm"}))["password_hash"])
        strong = auth(_strong_token(pwv=pwv))
        listing = URL + "/unresolved"
        assert (await api.get(listing, headers=auth(tokens["a"]))).status_code == 403
        first = (await api.get(listing, headers=strong)).json()
        assert first["change_needs"] == "operator"
        assert {o["id"] for o in first["orders"]} == {"lost", "old", "other-vin"}
        assert all("JVBERi" not in str(first) and "sealed" not in r for r in first["reports"])
        report = next(r for r in first["reports"] if r["client_guid"] == "g-unknown")
        junk = next(r for r in first["reports"] if r["client_guid"] == "g-junk")
        assert {o["id"] for o in report["orders"]} == {"lost", "old", "never-sent"}

        def act(path, **body):
            return api.post(f"{URL}/{path}", headers=strong, json={"reason": "Checked with the supplier", **body})
        attach = f"reports/{report['id']}/attach"
        assert (await act(attach, kind="car", order_id="old")).status_code == 403  # not an operator yet
        await db.users.update_one({"id": "adm"}, {"$set": {"security_operator": True}})
        assert (await act(attach, kind="car", order_id="old", reason="    ")).status_code == 422
        assert (await act(attach, kind="car", order_id="other-vin")).status_code == 409  # another VIN: never
        assert (await act(attach, kind="car", order_id="done")).status_code == 409       # it has its report
        assert charged == [] and (await db.cartrust_unmatched_callbacks.find_one({"id": report["id"]}))["resolved"] is False
        put = await act(attach, kind="car", order_id="old")
        assert put.status_code == 200, put.text
        assert (await act(attach, kind="car", order_id="lost")).status_code == 409       # used once
        old = (await db.submissions.find_one({"id": "old"}))["reports"]["kredo_cartrust"]
        assert old["status"] == "completed" and old["vin"] == VIN and old["pdf_size_bytes"] == 5
        assert charged == [("kredo_cartrust", old["ack"]["client_guid"], "DA")]

        assert (await act(f"reports/{junk['id']}/dismiss")).status_code == 200
        assert (await act("orders/release", kind="car", order_id="lost")).status_code == 200
        assert (await act("orders/release", kind="car", order_id="lost")).status_code == 409
        assert (await act("orders/release", kind="car", order_id="never-sent")).status_code == 409  # frees itself
        lost = (await db.submissions.find_one({"id": "lost"}))["reports"]["kredo_cartrust"]
        assert lost["status"] == "failed" and "dispatched_at" not in lost and lost["ack"] == {"client_guid": "g-lost"}
        left = (await api.get(listing, headers=strong)).json()
        assert [o["id"] for o in left["orders"]] == ["other-vin"] and left["reports"] == []
        assert await db.audit_events.count_documents({"event": "operations.ownership"}) == 3
        # Dismissed by mistake (#1614): listed without its content or who dismissed it, and put back once. An attached
        # report is never put back.
        assert [set(r) for r in left["dismissed"]] == [{"id", "received_at", "resolved_at", "reason", "vin", "client_guid"}]
        back = f"reports/{junk['id']}/put-back"
        assert (await act(f"reports/{report['id']}/put-back")).status_code == 409
        await db.users.update_one({"id": "adm"}, {"$set": {"security_operator": False}})
        assert (await act(back)).status_code == 403
        await db.users.update_one({"id": "adm"}, {"$set": {"security_operator": True}})
        assert (await act(back, reason="    ")).status_code == 422
        assert (await act(back)).status_code == 200 and (await act(back)).status_code == 409
        again = (await api.get(listing, headers=strong)).json()
        assert [r["id"] for r in again["reports"]] == [junk["id"]] and again["dismissed"] == []
        assert await db.audit_events.count_documents({"event": "operations.ownership"}) == 4
        assert (await act(f"reports/{junk['id']}/dismiss")).status_code == 200
        # Its own report after all: it still finds the car, charged once.
        late = await api.post("/api/kredo/cartrust/callback", headers={
            cartrust.CARTRUST_HMAC_HEADER: "s", cartrust.CARTRUST_TIMESTAMP_HEADER: "2002"}, json={
            "vin": VIN, "client_guid": "g-lost", "download_url": "https://k/r.pdf", "status": "completed"})
        assert late.json()["status"] == "completed"
        assert charged[1:] == [("kredo_cartrust", "g-lost", "DA")]

    run(monkeypatch, scenario)
