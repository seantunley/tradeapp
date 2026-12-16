"""The admin's Balances tab (#1188): per payer, unpaid on open invoices (and the overdue part) plus this month so far, which is
Lago's usage with VAT plus the subscription to date that Lago's current usage leaves out. Lago's answers are kept a few
minutes (an outage is not); a payer with no running subscription shows none; admins only. Lago is faked at the HTTP layer."""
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


def test_this_month_adds_the_subscription_to_date_that_lagos_usage_leaves_out():
    out = balances.month_so_far(USAGE, 31000, date(2026, 12, 16))
    assert (out["from"], out["to"]) == ("2026-12-01", "2026-12-31")            # Lago's UTC period, as SAST dates
    assert out["lines"][0] == {"name": "TradeAPP monthly subscription (16 of 31 days)", "units": 16,
                               "amount_cents": 16000, "vat_cents": 2400}
    assert out["lines"][1:] == [{"name": "VIN report", "units": 3.0, "amount_cents": 7500, "vat_cents": None}]  # unused: left out
    assert (out["subtotal_cents"], out["vat_cents"], out["total_cents"]) == (23500, 3525, 27025)
    started = balances.month_so_far({**USAGE, "from_datetime": "2026-12-10T08:00:00Z", "charges_usage": [],
                                     "amount_cents": 0, "taxes_amount_cents": 0}, 31000, date(2026, 12, 16))
    assert started["lines"][0]["units"] == 7 and started["total_cents"] == 7000 + 1050  # started on the 10th: 7 days


class Lago(FakeLago):
    """FakeLago plus current usage: `usage[payer]` is Lago's customer_usage, or the status it answers with."""

    def __init__(self):
        super().__init__()
        self.usage = {}

    def handler(self, request):
        path = request.url.path.removeprefix("/api/v1")
        if path.endswith("/current_usage"):
            payer = path.split("/")[2]
            self.calls.append(("GET", path, dict(request.url.params)))
            got = self.usage.get(payer, 404)
            return httpx.Response(got, json={}) if isinstance(got, int) else httpx.Response(200, json={"customer_usage": got})
        return super().handler(request)


@pytest.mark.skipif(not URL, reason="DATABASE_URL not set (run via `npm run test:backend`)")
def test_balances_per_payer_unpaid_overdue_this_month_and_the_cache(monkeypatch):
    fake = Lago()
    monkeypatch.setattr(balances, "Lago", lambda url, key: fake.lago())
    monkeypatch.setattr(lago_client, "BACKOFF_S", 0)
    balances.forget()
    today = datetime.now(timezone.utc).astimezone(SAST).date()
    start = datetime(today.year, today.month, 1, tzinfo=SAST).astimezone(timezone.utc).isoformat().replace("+00:00", "Z")
    fake.usage = {"grp-G1": {**USAGE, "from_datetime": start}, "dlr-DB": 503, "dlr-DX": 405}

    async def scenario(api, tokens, db):
        a = auth(tokens["admin"])
        await db.dealer_groups.insert_one({"id": "G1", "name": "The Group", "dealership_ids": ["DA"]})
        await db.dealerships.insert_many([{"id": "DC", "name": "C Motors"}, {"id": "DX", "name": "X Motors"}])
        await db.billing_settings.update_one({"id": "plan"}, {"$set": {"subscription_cents": 49900}}, upsert=True)
        await bill(db, "grp-G1", mode="group", overrides={"subscription": 31000})
        await bill(db, "dlr-DB")
        await bill(db, "dlr-DX")
        old = (today - timedelta(days=20)).isoformat()
        await db.billing_invoices.insert_many([
            {"id": "i1", "payer": "grp-G1", "state": "open", "due_date": old, "total_cents": 50000, "paid_cents": 20000},
            {"id": "i2", "payer": "grp-G1", "state": "open", "due_date": (today + timedelta(days=3)).isoformat(),
             "total_cents": 10000},
            {"id": "i3", "payer": "grp-G1", "state": "paid", "due_date": old, "total_cents": 99999, "paid_cents": 99999},
            {"id": "i4", "payer": "dlr-DC", "state": "open", "due_date": old, "total_cents": 4000, "paid_cents": 0}])
        out = {"dealer": (await api.get("/api/admin/billing/balances", headers=auth(tokens["a"]))).status_code}
        first = await api.get("/api/admin/billing/balances", headers=a)
        out["first"], out["no-store"] = first.json(), first.headers.get("cache-control")
        out["lago reads"] = len(fake.paths())
        await api.get("/api/admin/billing/balances", headers=a)
        out["again"] = len(fake.paths())
        await api.get("/api/admin/billing/balances?fresh=true", headers=a)
        out["fresh"] = len(fake.paths())
        return out

    out = _admin_app_scenario(monkeypatch, scenario)
    assert out["dealer"] == 403 and out["no-store"] == "no-store"
    rows = {r["payer"]: r for r in out["first"]["payers"]}
    assert [r["name"] for r in out["first"]["payers"]] == ["B Motors", "C Motors", "The Group", "X Motors"]
    g = rows["grp-G1"]
    assert (g["open_invoices"], g["unpaid_cents"], g["overdue_cents"]) == (2, 40000, 30000)
    assert g["month"]["state"] == "ok" and g["month"]["from"] == today.replace(day=1).isoformat()
    assert [line["name"] for line in g["month"]["lines"]][1:] == ["VIN report"]
    assert g["month"]["lines"][0]["units"] == today.day                         # the client's own price, days so far
    assert g["month"]["lines"][0]["amount_cents"] == round(31000 * today.day / ((today.replace(day=28) + timedelta(days=4)).replace(day=1) - timedelta(days=1)).day)
    assert g["total_cents"] == 40000 + g["month"]["total_cents"]
    assert rows["dlr-DB"]["month"] == {"state": "unavailable"} and rows["dlr-DB"]["total_cents"] == 0
    assert rows["dlr-DX"]["month"] == {"state": "none"}                         # no running subscription
    assert rows["dlr-DC"]["month"] == {"state": "none"} and rows["dlr-DC"]["unpaid_cents"] == 4000  # stopped, still owing
    assert rows["dlr-DC"]["overdue_cents"] == 4000 and rows["dlr-DC"]["total_cents"] == 4000
    # One read each, DB retried three times (Lago's 503); a second look reads only the payer Lago couldn't answer.
    assert out["lago reads"] == 1 + 3 + 1
    assert out["again"] - out["lago reads"] == 3 and out["fresh"] - out["again"] == 1 + 3 + 1
