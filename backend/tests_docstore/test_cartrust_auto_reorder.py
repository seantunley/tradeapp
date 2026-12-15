"""#1114 (owner, 15 Dec 2026): a report delivered without its ownership section is re-ordered once, by the system, free
to the dealer, 15 minutes after ordering; 15 minutes after that, still without owners, it opens and staff are alerted.
The system orders through this one path only, and never more than the hourly limit."""
import pathlib
import re
from datetime import datetime, timedelta, timezone

from test_cartrust_callback import OWNERS, VIN, pytestmark, run  # noqa: F401  (pytestmark: needs a database)

from core import notify_outbox
from routes import cartrust, cartrust_reorder

P = "reports.kredo_cartrust"


def _car(sid, guid="g1", ownership="not_included", minutes=16):
    at = (datetime.now(timezone.utc) - timedelta(minutes=minutes)).isoformat()
    return {"id": sid, "reference": f"TA-{sid}", "dealership_id": "D1", "dealer_id": "u1", "vin": VIN,
            "license_plate": "CA123456", "reports": {"kredo_cartrust": {
                "status": "completed", "ownership_status": ownership, "ordered_at": at, "completed_at": at,
                "ack": {"client_guid": guid}, "ordered_by_id": "u1", "ordered_by_role": "dealer", "vin": VIN}}}


def _setup(monkeypatch, limit="20"):
    orders, charged = [], []

    class Kredo:
        async def order_cartrust_pdf(self, **kw):
            orders.append(kw["vin"])
            return {"client_guid": f"re-{len(orders)}"}

    async def charge(*a, **k):
        charged.append(a)

    monkeypatch.setattr(cartrust, "get_kredo_client", lambda: Kredo())
    monkeypatch.setattr(cartrust.billing_capture, "report", charge)
    monkeypatch.setattr(notify_outbox, "kick", lambda: None)
    monkeypatch.setenv("KREDO_AUTO_REORDER_PER_HOUR", limit)
    monkeypatch.setattr(cartrust_reorder, "_placed", cartrust_reorder.collections.deque())
    return orders, charged


async def _report(db, sid):
    return (await db.submissions.find_one({"id": sid}, {"_id": 0}))["reports"]["kredo_cartrust"]


def test_reordered_once_free_and_the_owners_from_the_reorder_are_taken(monkeypatch):
    orders, charged = _setup(monkeypatch)

    async def scenario(db, callback):
        await db.users.insert_one({"id": "u1", "email": "u1@example.com", "role": "dealer", "dealership_id": "D1"})
        await db.submissions.insert_one(_car("S1"))
        await cartrust_reorder.check("S1")
        await cartrust_reorder.check("S1")  # again (a restart's sweep, a second timer): no second order
        held = await _report(db, "S1")
        res = await callback(client_guid="re-1", download_url="https://k/re.pdf", status="completed", **OWNERS)
        late = await callback(client_guid="g1", download_url="https://k/late.pdf", status="completed", **OWNERS)
        await cartrust_reorder.check("S1")  # owners in: nothing more
        return held, res, late, await _report(db, "S1"), await db.notify_outbox.count_documents({"id": "ownership-missing:S1"})

    held, res, late, report, emails = run(monkeypatch, scenario)
    assert orders == [VIN]                                          # one automatic re-order, as the ordering dealer
    assert held["ack"] == {"client_guid": "re-1"} and held["status"] == "completed"   # the first report stays
    assert held["auto_reorder"]["first_client_guid"] == "g1" and held["auto_reorder"]["client_guid"] == "re-1"
    from services.cartrust_ownership import history_arriving
    assert history_arriving(held["status"], held["ordered_at"], held["ownership_status"])  # held 15 more minutes
    assert res["matched"] and report["ownership_status"] == "populated"
    assert late["matched"] and not late.get("quarantined")         # the first order's late part still lands
    assert charged == []                                           # nothing charged for the re-order
    assert emails == 0


def test_no_owners_after_the_reorder_alerts_staff_once(monkeypatch):
    _setup(monkeypatch)

    async def scenario(db, callback):
        await db.users.insert_one({"id": "u1", "email": "u1@example.com", "role": "dealer", "dealership_id": "D1"})
        await db.submissions.insert_one(_car("S1"))
        await cartrust_reorder.check("S1")
        await cartrust_reorder.check("S1")  # the re-order's 15 minutes haven't passed: no alert yet
        early = await db.notify_outbox.count_documents({"id": "ownership-missing:S1"})
        later = (datetime.now(timezone.utc) - timedelta(minutes=16)).isoformat()
        await db.submissions.update_one({"id": "S1"}, {"$set": {f"{P}.ordered_at": later}})
        for _ in range(2):
            await cartrust_reorder.check("S1")
        assert early == 0
        emails = await db.notify_outbox.find({"id": {"$regex": "^ownership"}},
                                             {"_id": 0, "id": 1, "to": 1, "payload": 1}).to_list(None)
        findings = await db.audit_findings.find({"rule": "ownership_missing"}, {"_id": 0}).to_list(None)
        return emails, findings, await _report(db, "S1")

    emails, findings, report = run(monkeypatch, scenario)
    assert [e["id"] for e in emails] == ["ownership-missing:S1"]
    body = emails[0]["payload"]["html"]
    assert "g1" in body and "re-1" in body and VIN in body and "SAST" in body   # both orders, for the supplier query
    assert len(findings) == 1 and findings[0]["count"] == 1
    assert report["auto_reorder"]["alerted_at"]


def test_the_hourly_limit_and_the_off_switch_stop_reorders(monkeypatch):
    orders, _ = _setup(monkeypatch, limit="1")

    async def scenario(db, callback):
        await db.users.insert_one({"id": "u1", "email": "u1@example.com", "role": "dealer", "dealership_id": "D1"})
        await db.submissions.insert_many([_car("S1", "g1"), _car("S2", "g2"), _car("S3", "g3")])
        await cartrust_reorder.check("S1")
        await cartrust_reorder.check("S2")                    # over the limit: released, one staff alert
        monkeypatch.setenv("KREDO_AUTO_REORDER_PER_HOUR", "0")
        await cartrust_reorder.check("S3")                    # switched off
        limit = await db.audit_findings.count_documents({"rule": "ownership_reorder_limit"})
        return [(await _report(db, s))["auto_reorder"].get("skipped") for s in ("S1", "S2", "S3")], limit

    skipped, limit = run(monkeypatch, scenario)
    assert orders == [VIN] and skipped == [None, "hourly limit", "off"] and limit == 1


def test_only_reports_missing_their_ownership_section_are_reordered(monkeypatch):
    orders, _ = _setup(monkeypatch)

    async def scenario(db, callback):
        await db.users.insert_one({"id": "u1", "email": "u1@example.com", "role": "dealer", "dealership_id": "D1"})
        await db.submissions.insert_many([_car("A", ownership="populated"), _car("B", ownership="no_record"),
                                          _car("C", ownership="unknown")])
        for sid in "ABC":
            await cartrust_reorder.check(sid)

    run(monkeypatch, scenario)
    assert orders == []


def test_the_system_orders_through_one_path_only():
    """The supplier's order call lives in one function, reached only by the dealer's order route and the re-order."""
    root = pathlib.Path(cartrust.__file__).parents[1]
    callers = {}
    for path in root.rglob("*.py"):
        if "tests" in path.parts[len(root.parts)] or ".venv" in path.parts:
            continue
        text = path.read_text(encoding="utf-8")
        for name in ("order_cartrust_pdf(", "_kredo_order("):
            if name in text:
                callers.setdefault(name, set()).add(path.relative_to(root).as_posix())
    # the dealer's car order (routes/cartrust) and standalone VIN order (routes/vin_reports), both dealer-triggered
    assert callers["order_cartrust_pdf("] == {"routes/cartrust.py", "routes/vin_reports.py", "services/kredo_client.py"}
    assert callers["_kredo_order("] == {"routes/cartrust.py", "routes/cartrust_reorder.py"}
    source = (root / "routes/cartrust.py").read_text(encoding="utf-8")
    assert len(re.findall(r"\.order_cartrust_pdf\(", source)) == 1 and len(re.findall(r"await _kredo_order\(", source)) == 1
