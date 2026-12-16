"""The admin's Balances tab (#1188): per payer, unpaid on open invoices (and the overdue part) plus an estimate of this month so
far: Lago's usage with VAT plus the subscription to date at the price of the plan Lago holds, which current usage leaves
out. Never a silent zero: a month that can't be read leaves the total unknown and the summary incomplete, and "no
subscription" is only Lago's own error code. Lago's answers are kept a few minutes per payer and day (an outage is not);
admins only. Lago is faked at the HTTP layer."""
import calendar
from datetime import date, datetime, timedelta, timezone

import httpx
import pytest

from billing import balances
from billing import client as lago_client
from core.util import SAST
from test_api_core import URL, auth
from test_billing_core import FakeLago, _admin_app_scenario, bill

USAGE = {"from_datetime": "2026-11-30T22:00:00Z", "to_datetime": "2026-12-31T21:59:59Z", "currency": "ZAR",
         "amount_cents": 7500, "taxes_amount_cents": 1125, "total_amount_cents": 8625, "lago_invoice_id": None,
         "charges_usage": [
             {"units": "3.0", "amount_cents": 7500, "charge": {"invoice_display_name": "VIN report"},
              "billable_metric": {"name": "VIN report", "code": "vin_report"}},
             {"units": "0.0", "amount_cents": 0, "charge": {"invoice_display_name": "Ownership history report"},
              "billable_metric": {"name": "Ownership history report", "code": "ownership_report"}}]}


def test_the_estimate_adds_the_subscription_to_date_within_lagos_period():
    out = balances.month_so_far(USAGE, 31000, date(2026, 12, 16))
    assert (out["from"], out["to"]) == ("2026-12-01", "2026-12-31")            # Lago's UTC period, as SAST dates
    assert out["lines"][0] == {"name": "TradeAPP monthly subscription (16 of 31 days)", "units": 16,
                               "amount_cents": 16000, "vat_cents": 2400}
    assert out["lines"][1:] == [{"name": "VIN report", "units": 3.0, "amount_cents": 7500, "vat_cents": None}]  # unused: left out
    assert (out["subtotal_cents"], out["vat_cents"], out["total_cents"]) == (23500, 3525, 27025)
    bare = {**USAGE, "charges_usage": [], "amount_cents": 0, "taxes_amount_cents": 0}
    started = balances.month_so_far({**bare, "from_datetime": "2026-12-10T08:00:00Z"}, 31000, date(2026, 12, 16))
    assert started["lines"][0]["units"] == 7 and started["total_cents"] == 7000 + 1050  # started on the 10th: 7 days
    # A reply from an earlier period never counts more than that period's days, over that month's days (November: 30).
    late = balances.month_so_far({**bare, "from_datetime": "2026-10-31T22:00:00Z", "to_datetime": "2026-11-30T21:59:59Z"},
                                 30000, date(2026, 12, 2))
    assert late["lines"][0]["name"].endswith("(30 of 30 days)") and late["subtotal_cents"] == 30000
    for bad in ({**USAGE, "currency": "USD"}, {**USAGE, "to_datetime": "2026-11-01T00:00:00Z"}):
        with pytest.raises(ValueError):
            balances.month_so_far(bad, 31000, date(2026, 12, 16))


class Lago(FakeLago):
    """FakeLago plus current usage: `usage[payer]` is Lago's customer_usage, or (status, error code) it answers with."""

    def __init__(self):
        super().__init__()
        self.usage = {}

    def handler(self, request):
        path = request.url.path.removeprefix("/api/v1")
        if path.endswith("/current_usage"):
            payer = path.split("/")[2]
            self.calls.append(("GET", path, dict(request.url.params)))
            got = self.usage.get(payer, (404, "customer_not_found"))
            if isinstance(got, tuple):
                return httpx.Response(got[0], json={"status": got[0], "code": got[1]})
            return httpx.Response(200, json={"customer_usage": got})
        return super().handler(request)

    def usage_reads(self):
        return len([p for p in self.paths() if p.endswith("/current_usage")])


@pytest.mark.skipif(not URL, reason="DATABASE_URL not set (run via `npm run test:backend`)")
def test_balances_never_turn_an_unknown_month_into_zero(monkeypatch):
    fake = Lago()
    monkeypatch.setattr(balances, "Lago", lambda url, key: fake.lago())
    monkeypatch.setattr(lago_client, "BACKOFF_S", 0)
    balances.forget()
    today = datetime.now(timezone.utc).astimezone(SAST).date()
    start = datetime(today.year, today.month, 1, tzinfo=SAST).astimezone(timezone.utc).isoformat().replace("+00:00", "Z")
    nxt = (today.replace(day=28) + timedelta(days=4)).replace(day=1)
    end = (datetime(nxt.year, nxt.month, 1, tzinfo=SAST) - timedelta(seconds=1)).astimezone(timezone.utc).isoformat()
    fake.usage = {"grp-G1": {**USAGE, "from_datetime": start, "to_datetime": end.replace("+00:00", "Z")},
                  "dlr-DB": (503, None), "dlr-DX": (405, "no_active_subscription"), "dlr-DY": (405, "other_reason"),
                  "dlr-DM": {"from_datetime": "not a time"}}
    fake.plans["tradeapp_monthly__grp-G1"] = {"code": "tradeapp_monthly__grp-G1", "amount_cents": 31000, "charges": []}
    fake.plans["tradeapp_monthly__dlr-DM"] = {"code": "tradeapp_monthly__dlr-DM", "amount_cents": 1000, "charges": []}
    now = datetime.now(timezone.utc)

    async def scenario(api, tokens, db):
        a = auth(tokens["admin"])
        await db.dealer_groups.insert_one({"id": "G1", "name": "The Group", "dealership_ids": ["DA"]})
        await db.dealerships.insert_many([{"id": d, "name": f"{d[1]} Motors"} for d in ("DC", "DX", "DY", "DM", "DS", "DN")])
        await db.billing_settings.update_one({"id": "plan"}, {"$set": {"subscription_cents": 49900}}, upsert=True)
        # The admin changed the group's price to R400, which hasn't reached Lago yet: Lago's plan still has R310.
        await bill(db, "grp-G1", mode="group", overrides={"subscription": 40000}, synced_at="s1")
        for cid in ("dlr-DB", "dlr-DX", "dlr-DY", "dlr-DM"):
            await bill(db, cid)
        await db.billing_clients.insert_many([
            {"id": "dlr-DS", "active": False, "stopped_at": (now - timedelta(days=3)).isoformat(), "synced": []},
            {"id": "dlr-DN", "active": True, "sync_pending": True, "synced": []}])
        await db.billing_charges.insert_many([
            {"id": "c1", "payer": "grp-G1", "status": "pending", "at": now.isoformat()},
            {"id": "c2", "payer": "grp-G1", "status": "rejected", "at": now.isoformat()},
            {"id": "c3", "payer": "grp-G1", "status": "sent", "at": now.isoformat()}])
        old = (today - timedelta(days=20)).isoformat()
        await db.billing_invoices.insert_many([
            {"id": "i1", "payer": "grp-G1", "state": "open", "due_date": old, "total_cents": 50000, "paid_cents": 20000},
            {"id": "i2", "payer": "grp-G1", "state": "open", "due_date": (today + timedelta(days=3)).isoformat(),
             "total_cents": 10000},
            {"id": "i3", "payer": "grp-G1", "state": "paid", "due_date": old, "total_cents": 99999, "paid_cents": 99999},
            {"id": "i4", "payer": "dlr-DC", "state": "open", "due_date": old, "total_cents": 4000, "paid_cents": 0},
            {"id": "i5", "payer": "dlr-DB", "state": "open", "due_date": old, "total_cents": 7000, "paid_cents": 0}])
        get = lambda q="": api.get(f"/api/admin/billing/balances{q}", headers=a)  # noqa: E731
        out = {"dealer": (await api.get("/api/admin/billing/balances", headers=auth(tokens["a"]))).status_code}
        first = await get()
        out["first"], out["no-store"], out["reads"] = first.json(), first.headers.get("cache-control"), [fake.usage_reads()]
        await get()                                                          # cached, except what Lago couldn't answer
        out["reads"].append(fake.usage_reads())
        await get("?fresh=true")                                             # too soon after the last read: cached
        out["reads"].append(fake.usage_reads())
        balances.FRESH_MIN_S = 0
        await get("?fresh=true")
        out["reads"].append(fake.usage_reads())
        tomorrow = (today + timedelta(days=1)).isoformat()
        balances.today_sast = lambda: tomorrow                               # a new day: nothing of yesterday's is used
        await get()
        out["reads"].append(fake.usage_reads())
        return out

    monkeypatch.setattr(balances, "FRESH_MIN_S", balances.FRESH_MIN_S)
    monkeypatch.setattr(balances, "today_sast", balances.today_sast)
    out = _admin_app_scenario(monkeypatch, scenario)
    assert out["dealer"] == 403 and out["no-store"] == "no-store"
    rows = {r["payer"]: r for r in out["first"]["payers"]}
    assert sorted(rows) == ["dlr-DB", "dlr-DC", "dlr-DM", "dlr-DN", "dlr-DS", "dlr-DX", "dlr-DY", "grp-G1"]

    g = rows["grp-G1"]
    assert (g["open_invoices"], g["unpaid_cents"], g["overdue_cents"]) == (2, 40000, 30000)
    assert g["month"]["state"] == "ok" and g["complete"] is True
    sub = g["month"]["lines"][0]                                             # Lago's price, not the one waiting to sync
    assert sub["units"] == today.day and sub["amount_cents"] == round(31000 * today.day / calendar.monthrange(today.year, today.month)[1])
    assert g["price_change_pending"] is True and g["charges_waiting"] == 2
    assert g["total_cents"] == g["known_cents"] == 40000 + g["month"]["total_cents"]

    b = rows["dlr-DB"]                                                       # Lago failed: the total is unknown, not R70
    assert b["month"] == {"state": "unavailable"} and b["complete"] is False
    assert b["total_cents"] is None and b["known_cents"] == 7000
    assert rows["dlr-DY"]["month"] == {"state": "unavailable"}              # a 405 for another reason isn't "none"
    assert rows["dlr-DM"]["month"] == {"state": "unavailable"}              # malformed: that payer only
    assert rows["dlr-DX"]["month"] == {"state": "none"} and rows["dlr-DX"]["total_cents"] == 0  # Lago's own code
    assert rows["dlr-DC"]["month"] == {"state": "none"} and rows["dlr-DC"]["total_cents"] == 4000  # stopped long ago, owing
    assert rows["dlr-DS"]["month"] == {"state": "final_invoice_due"} and rows["dlr-DS"]["total_cents"] is None
    assert rows["dlr-DN"]["month"] == {"state": "not_in_lago"} and rows["dlr-DN"]["complete"] is False

    s = out["first"]["summary"]
    assert s["complete"] is False and s["incomplete_payers"] == 5 and s["charges_waiting"] == 2
    assert s["unpaid_cents"] == 40000 + 4000 + 7000 and s["known_cents"] == sum(r["known_cents"] for r in rows.values())
    # Reads of current usage: G1, DB (503, tried 3 times), DX, DY, DM. Again: only DB and DY, which aren't kept. Fresh
    # too soon: the same. Fresh: all five again. A new day: everything again.
    assert out["reads"] == [7, 11, 15, 22, 29]
