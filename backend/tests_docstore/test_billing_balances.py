"""The admin's Balances tab (#1188): per payer, unpaid on open invoices (and the overdue part) plus an estimate of this month so
far: Lago's usage with VAT plus the subscription to date at the price of the plan Lago holds, which current usage leaves
out. Never a silent zero: a month that can't be read, isn't for today's period or doesn't check out leaves the total
unknown and the summary incomplete; "no subscription" is only Lago's own code, and an ended subscription waits for a
final invoice that really covers it. Every payer with charges is listed. Lago's answers are kept a few minutes per payer
and day (a failure or a malformed answer is not); admins only. Lago is faked at the HTTP layer."""
import asyncio
import calendar
import os
from datetime import datetime, timedelta, timezone

import httpx
import pytest

from billing import balances, invoices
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
NOON = datetime(2026, 12, 16, 12, 0, tzinfo=SAST)


def test_the_estimate_follows_lagos_own_month_when_it_bills_in_utc():
    """Lago without a licence ignores the customer's SAST zone and bills UTC months (#1206): the period Lago really
    sent on development, for a client started on 12 December. Its last second is 01:59 on 1 January in SAST."""
    utc = {**USAGE, "from_datetime": "2026-12-12T17:33:06Z", "to_datetime": "2026-12-31T23:59:59Z",
           "charges_usage": [], "amount_cents": 0, "taxes_amount_cents": 0}
    out = balances.month_so_far(utc, 31000, NOON)
    assert (out["from"], out["to"]) == ("2026-12-12", "2026-12-31") and out["lines"][0]["units"] == 5  # 12th to 16th
    late = balances.month_so_far(utc, 31000, datetime(2027, 1, 1, 1, 30, tzinfo=SAST))  # still 31 Dec for Lago
    assert late["lines"][0]["name"] == "TradeApp monthly subscription (20 of 31 days)"
    with pytest.raises(ValueError):                                          # Lago's January has begun
        balances.month_so_far(utc, 31000, datetime(2027, 1, 1, 2, 0, 1, tzinfo=SAST))
    assert invoices.lago_zone("2026-12-31T21:59:59Z").utcoffset(None) == timedelta(hours=2)  # a licensed, SAST Lago
    assert invoices.lago_zone("2026-12-31T23:59:59Z").utcoffset(None) == timedelta(0)


def test_the_estimate_adds_the_subscription_to_date_and_checks_every_field():
    out = balances.month_so_far(USAGE, 31000, NOON)
    assert (out["from"], out["to"]) == ("2026-12-01", "2026-12-31")            # a SAST period, as SAST dates
    assert out["lines"][0] == {"name": "TradeApp monthly subscription (16 of 31 days)", "units": 16,
                               "amount_cents": 16000, "vat_cents": 2400}
    assert out["lines"][1:] == [{"name": "VIN report", "units": 3.0, "amount_cents": 7500, "vat_cents": None}]  # unused: left out
    assert (out["subtotal_cents"], out["vat_cents"], out["total_cents"]) == (23500, 3525, 27025)
    bare = {**USAGE, "charges_usage": [], "amount_cents": 0, "taxes_amount_cents": 0}
    started = balances.month_so_far({**bare, "from_datetime": "2026-12-10T08:00:00Z"}, 31000, NOON)
    assert started["lines"][0]["units"] == 7 and started["total_cents"] == 7000 + 1050  # started on the 10th: 7 days
    november = {**bare, "from_datetime": "2026-10-31T22:00:00Z", "to_datetime": "2026-11-30T21:59:59Z"}
    charge = USAGE["charges_usage"][0]
    bad = [november,                                                        # another period: never "this month"
           {**USAGE, "to_datetime": "2027-01-31T21:59:59Z"},                 # two months: no monthly period is
           {**USAGE, "currency": "USD"}, {k: v for k, v in USAGE.items() if k != "currency"},
           {k: v for k, v in USAGE.items() if k != "amount_cents"}, {k: v for k, v in USAGE.items() if k != "taxes_amount_cents"},
           {k: v for k, v in USAGE.items() if k != "charges_usage"}, {**USAGE, "charges_usage": "x"},
           {**USAGE, "charges_usage": ["x"]}, {**USAGE, "charges_usage": [{**charge, "units": "nan"}]},
           {**USAGE, "charges_usage": [{**charge, "units": "inf"}]}, {**USAGE, "charges_usage": [{**charge, "charge": "x"}]},
           {**USAGE, "amount_cents": 10 ** 30}, {**USAGE, "amount_cents": "7500"}, {**USAGE, "amount_cents": True},
           {**USAGE, "taxes_amount_cents": -1}, "not an object"]
    for usage in bad:
        with pytest.raises((ValueError, KeyError, TypeError)):
            balances.month_so_far(usage, 31000, NOON)
    with pytest.raises(ValueError):
        balances.month_so_far(USAGE, 10 ** 30, NOON)


class Lago(FakeLago):
    """FakeLago plus current usage: `usage[payer]` is Lago's customer_usage, or (status, error code) it answers with, or
    ("raw", body) for a 200 whose body is `body` as it is."""

    def __init__(self):
        super().__init__()
        self.usage = {}

    def handler(self, request):
        path = request.url.path.removeprefix("/api/v1")
        if path.endswith("/current_usage"):
            payer = path.split("/")[2]
            self.calls.append(("GET", path, dict(request.url.params)))
            got = self.usage.get(payer, (404, "customer_not_found"))
            if isinstance(got, tuple) and got[0] == "raw":
                return httpx.Response(200, json=got[1])
            if isinstance(got, tuple):
                return httpx.Response(got[0], json={"status": got[0], "code": got[1]})
            return httpx.Response(200, json={"customer_usage": got})
        return super().handler(request)

    def reads(self):
        return len([p for p in self.paths() if p.endswith("/current_usage")])


@pytest.mark.skipif(not URL, reason="DATABASE_URL not set")
def test_sync_refreshes_only_accepted_payers_and_rechecks_prices(monkeypatch):
    import server  # noqa: F401
    from billing import sync
    fake = Lago()
    monkeypatch.setattr(balances, "Lago", lambda url, key: fake.lago())
    monkeypatch.setattr(lago_client, "BACKOFF_S", 0)
    monkeypatch.setattr(balances, "FRESH_MIN_S", 0)
    balances.forget()
    now = datetime.now(timezone.utc)
    start = now.replace(day=1, hour=0, minute=0, second=0, microsecond=0)
    end = (start + timedelta(days=32)).replace(day=1) - timedelta(seconds=1)
    current = {**USAGE, "from_datetime": start.isoformat(), "to_datetime": end.isoformat()}
    for p in ("dlr-DA", "dlr-DB"):
        fake.usage[p] = current
        fake.plans[balances.config.plan_code(p)] = {"code": balances.config.plan_code(p), "amount_cents": 31000}

    def plans():
        return len([p for p in fake.paths() if p.startswith("/plans/")])

    async def scenario(api, tokens, db):
        async def get(query=""):
            response = await api.get("/api/admin/billing/balances" + query, headers=auth(tokens["admin"]))
            assert response.status_code == 200
            return {r["payer"]: r for r in response.json()["payers"]}

        async def refresh(changed):
            balances.after_sync(changed)
            await balances._sync_task

        for p in fake.usage:
            await bill(db, p)
        first = await get()
        assert (fake.reads(), plans()) == (2, 2)
        for i, p in enumerate(("dlr-DA", "dlr-DA", "dlr-DB")):
            key = f"charge-{i}"
            await db.billing_charges.insert_one({"id": key, "_id": key, "status": "pending", "payer": p,
                                                 "item": "vin_report", "at": now.isoformat()})
        fake.reject.add("charge-2")
        async with fake.lago() as lago:
            await sync.run_pass(lago)
            changed = lago.changed_payers
        assert changed == {"dlr-DA"} and sync.STATUS["last_pass_ok"]
        fake.usage["dlr-DA"] = {**current, "amount_cents": current["amount_cents"] + 100}
        balances.after_sync(changed)
        balances.after_sync(changed)
        await balances._sync_task
        second = await get()
        assert second["dlr-DA"]["total_cents"] == first["dlr-DA"]["total_cents"] + 100
        assert second["dlr-DB"]["charges_waiting"] == 1 and not second["dlr-DB"]["complete"]
        assert (fake.reads(), plans()) == (3, 2)
        await db.billing_clients.update_one({"id": "dlr-DA"}, {"$set": {"synced_at": now.isoformat()}})
        fake.plans[balances.config.plan_code("dlr-DA")]["amount_cents"] = 62000
        third = await get()
        assert third["dlr-DA"]["total_cents"] > second["dlr-DA"]["total_cents"]
        assert (fake.reads(), plans()) == (4, 3)
        await get("?fresh=true")
        assert (fake.reads(), plans()) == (6, 5)
        monkeypatch.setattr(balances, "PLAN_S", 0)
        await refresh(changed)
        assert (fake.reads(), plans()) == (7, 6)
        fake.usage["dlr-DA"] = (503, None)
        await refresh(changed)
        result = await get()
        assert result["dlr-DA"]["total_cents"] is None and result["dlr-DA"]["month"]["state"] == "unavailable"
        assert result["dlr-DB"]["month_known"] and sync.STATUS["last_pass_ok"]
        balances.forget()
        fake.usage["dlr-DA"] = current
        await get()
        assert fake.reads() == 11  # restart reuses DB's row only, never the invalidated estimate

    _admin_app_scenario(monkeypatch, scenario)
    balances.forget()


@pytest.mark.skipif(not URL, reason="DATABASE_URL not set (run via `npm run test:backend`)")
def test_balances_never_turn_an_unknown_into_zero_and_list_every_payer(monkeypatch):
    # The app is loaded first as the process has it (billing off): server.py installs billing at import while it is on,
    # which would leave billing routes on the shared app for the "billing off" tests that run later in this process.
    for k, v in (("JWT_SECRET", "test-only"), ("ADMIN_PASSWORD", "test-only"), ("DB_NAME", "unused")):
        os.environ.setdefault(k, v)
    import server  # noqa: F401
    fake = Lago()
    monkeypatch.setattr(balances, "Lago", lambda url, key: fake.lago())
    monkeypatch.setattr(lago_client, "BACKOFF_S", 0)
    monkeypatch.setattr(balances, "FRESH_MIN_S", balances.FRESH_MIN_S)
    monkeypatch.setattr(balances, "today_sast", balances.today_sast)
    monkeypatch.setattr(balances, "FAIL_COOLDOWN_S", 0)
    balances.forget()
    today = datetime.now(timezone.utc).astimezone(SAST).date()
    nxt = (today.replace(day=28) + timedelta(days=4)).replace(day=1)
    z = lambda t: t.astimezone(timezone.utc).isoformat().replace("+00:00", "Z")  # noqa: E731
    start, end = z(datetime(today.year, today.month, 1, tzinfo=SAST)), z(datetime(nxt.year, nxt.month, 1, tzinfo=SAST) - timedelta(seconds=1))
    prev_start = z(datetime((today.replace(day=1) - timedelta(days=1)).year, (today.replace(day=1) - timedelta(days=1)).month, 1, tzinfo=SAST))
    current = {**USAGE, "from_datetime": start, "to_datetime": end}
    fake.usage = {"grp-G1": current, "dlr-DB": (503, None), "dlr-DY": (405, "other_reason"),
                  "dlr-DM": {**current, "amount_cents": None}, "dlr-DL": ("raw", ["not", "an", "object"]),
                  "dlr-DP": {**current, "from_datetime": prev_start, "to_datetime": start},  # last month's, not this one
                  "dlr-DX": (405, "no_active_subscription"), "dlr-DT": (405, "no_active_subscription"),
                  "dlr-DA2": (405, "no_active_subscription"), "dlr-DQ": current, "dlr-DJ": current}
    for p in ("grp-G1", "dlr-DM", "dlr-DL", "dlr-DP", "dlr-DQ", "dlr-DJ"):
        fake.plans[f"tradeapp_monthly__{p}"] = {"code": f"tradeapp_monthly__{p}", "amount_cents": 31000, "charges": []}
    now = datetime.now(timezone.utc)
    ago = lambda days: (now - timedelta(days=days)).isoformat()  # noqa: E731
    ends = lambda *days: [{"asked": ago(d), "at": ago(d)} for d in days]  # noqa: E731  confirmed by Lago at once

    async def scenario(api, tokens, db):
        a = auth(tokens["admin"])
        await db.dealer_groups.insert_many([{"id": "G1", "name": "The Group", "dealership_ids": ["DA"]},
                                            {"id": "G2", "name": "Second Group", "dealership_ids": ["DQ"]}])
        await db.dealerships.insert_many([{"id": d, "name": f"{d[1:]} Motors"}
                                          for d in ("DC", "DX", "DY", "DM", "DL", "DP", "DS", "DN", "DT", "DW", "DA2", "DQ", "DR",
                                                    "DK", "DJ", "DF", "DH")])
        await db.billing_settings.update_one({"id": "plan"}, {"$set": {"subscription_cents": 49900}}, upsert=True)
        # The admin changed the group's price to R400, which hasn't reached Lago yet: Lago's plan still has R310.
        await bill(db, "grp-G1", mode="group", overrides={"subscription": 40000}, synced_at="s1")
        for cid in ("dlr-DB", "dlr-DY", "dlr-DM", "dlr-DL", "dlr-DP", "dlr-DA2"):
            await bill(db, cid)
        # Stopped, restarted 2 days ago and running: the first lifecycle's final invoice never came.
        await bill(db, "dlr-DJ", ended={"dlr-DJ": ends(4)}, started={"dlr-DJ": ago(2)})
        await db.billing_clients.insert_many([
            {"id": "dlr-DS", "active": False, "stopped_at": ago(3), "synced": [], "ended": {"dlr-DS": ends(3)}},  # no final invoice
            {"id": "dlr-DR", "active": False, "stopped_at": ago(100), "synced": [], "ended": {"dlr-DR": ends(100)}},  # none, 100 days on
            # Stopped, restarted, stopped again: the first final invoice is in, the second isn't.
            {"id": "dlr-DK", "active": False, "stopped_at": ago(5), "synced": [], "ended": {"dlr-DK": ends(40, 5)}},
            # Who pays changed twice: group -> dealerships -> group -> dealerships. The first ending's invoice is in.
            {"id": "grp-G2", "active": True, "payer_mode": "dealership", "synced": ["dlr-DQ"],
             "ended": {"grp-G2": ends(30, 1), "dlr-DQ": ends(20)}},
            # The DELETE failed over a month end: asked 10 days ago, Lago ended it 8 days ago. The ordinary month's
            # invoice runs over the first attempt but not the termination, so it isn't the final one.
            {"id": "dlr-DF", "active": False, "stopped_at": ago(10), "synced": [],
             "ended": {"dlr-DF": [{"asked": ago(10), "at": ago(8)}]}},
            # Asked, but Lago never confirmed it (it had no such subscription by the retry): no invoice can answer it.
            {"id": "dlr-DH", "active": False, "stopped_at": ago(6), "synced": [],
             "ended": {"dlr-DH": [{"asked": ago(6), "at": None}]}},
            {"id": "dlr-DT", "active": False, "stopped_at": ago(3), "synced": ["dlr-DT"]},  # ended; its final invoice is in
            {"id": "dlr-DX", "active": False, "stopped_at": ago(100), "synced": ["dlr-DX"]},  # ended long ago
            {"id": "dlr-DN", "active": True, "sync_pending": True, "synced": []}])
        await db.billing_charges.insert_many([
            {"id": "c1", "payer": "grp-G1", "status": "pending", "at": ago(0)},
            {"id": "c2", "payer": "grp-G1", "status": "rejected", "at": ago(0)},
            {"id": "c3", "payer": "grp-G1", "status": "sent", "at": ago(0)},
            {"id": "c4", "payer": "dlr-DW", "status": "pending", "at": ago(1)}])          # a payer with nothing else
        old = (today - timedelta(days=20)).isoformat()
        await db.billing_invoices.insert_many([
            {"id": "i1", "payer": "grp-G1", "state": "open", "due_date": old, "total_cents": 50000, "paid_cents": 20000},
            {"id": "i2", "payer": "grp-G1", "state": "open", "due_date": (today + timedelta(days=3)).isoformat(), "total_cents": 10000},
            {"id": "i3", "payer": "grp-G1", "state": "paid", "due_date": old, "total_cents": 99999, "paid_cents": 99999},
            {"id": "i4", "payer": "dlr-DC", "state": "open", "due_date": old, "total_cents": 4000, "paid_cents": 0},
            {"id": "i5", "payer": "dlr-DB", "state": "open", "due_date": old, "total_cents": 7000, "paid_cents": 0},
            {"id": "i6", "payer": "dlr-DP", "state": "open", "due_date": old, "total_cents": 35650, "period_to": start},  # last month's, issued
            # None of these is dlr-DS's final invoice: void; a subscription invoice issued after the stop whose period ends
            # before it; another kind of invoice over the stop.
            {"id": "i7", "payer": "dlr-DS", "type": "subscription", "state": "void", "issuing_date": today.isoformat(),
             "total_cents": 100, "period_from": ago(30), "period_to": ago(0)},
            {"id": "i8", "payer": "dlr-DS", "type": "subscription", "state": "paid", "issuing_date": today.isoformat(),
             "total_cents": 100, "paid_cents": 100, "period_from": ago(40), "period_to": ago(10)},
            {"id": "i12", "payer": "dlr-DS", "type": "one_off", "state": "paid", "issuing_date": today.isoformat(),
             "total_cents": 100, "paid_cents": 100, "period_from": ago(30), "period_to": ago(0)},
            {"id": "i11", "payer": "dlr-DR", "type": "subscription", "state": "paid", "total_cents": 100, "paid_cents": 100,
             "period_from": ago(50), "period_to": ago(20)},                          # a later period: not its final one
            {"id": "i9", "payer": "dlr-DT", "type": "subscription", "state": "open", "due_date": today.isoformat(),
             "total_cents": 2000, "period_from": ago(20), "period_to": ago(2)},       # over the stop: the final invoice
            {"id": "i10", "payer": "dlr-DX", "type": "subscription", "state": "paid", "total_cents": 900, "paid_cents": 900,
             "period_from": ago(110), "period_to": ago(99)},
            # One invoice answers one ending: i13 covers dlr-DK's first only; i14 covers grp-G2's first, i15 dlr-DQ's.
            {"id": "i13", "payer": "dlr-DK", "type": "subscription", "state": "paid", "total_cents": 100, "paid_cents": 100,
             "period_from": ago(45), "period_to": ago(39)},
            {"id": "i14", "payer": "grp-G2", "type": "subscription", "state": "paid", "total_cents": 100, "paid_cents": 100,
             "period_from": ago(31), "period_to": ago(29)},
            {"id": "i15", "payer": "dlr-DQ", "type": "subscription", "state": "paid", "total_cents": 100, "paid_cents": 100,
             "period_from": ago(21), "period_to": ago(19)},
            # dlr-DF's ordinary month, over its first attempt only; dlr-DH's period runs over its request, unconfirmed.
            {"id": "i16", "payer": "dlr-DF", "type": "subscription", "state": "paid", "total_cents": 100, "paid_cents": 100,
             "period_from": ago(40), "period_to": ago(9)},
            {"id": "i17", "payer": "dlr-DH", "type": "subscription", "state": "paid", "total_cents": 100, "paid_cents": 100,
             "period_from": ago(10), "period_to": ago(2)}])
        get = lambda q="": api.get(f"/api/admin/billing/balances{q}", headers=a)  # noqa: E731
        out = {"dealer": (await api.get("/api/admin/billing/balances", headers=auth(tokens["a"]))).status_code}
        first = await get()
        out["first"], out["no-store"], out["reads"] = first.json(), first.headers.get("cache-control"), [fake.reads()]
        fake.usage["dlr-DM"] = current                                      # Lago's answer is fine again: read, not cached
        await db.billing_invoices.insert_one(                                # dlr-DF's real final invoice, late
            {"id": "i18", "payer": "dlr-DF", "type": "subscription", "state": "paid", "total_cents": 100, "paid_cents": 100,
             "period_from": ago(9), "period_to": ago(8)})
        out["second"] = (await get()).json()
        out["reads"].append(fake.reads())
        await get("?fresh=true")                                             # too soon after the last read: cached
        out["reads"].append(fake.reads())
        balances.FRESH_MIN_S = 0
        await get("?fresh=true")
        out["reads"].append(fake.reads())
        tomorrow = (today + timedelta(days=1)).isoformat()
        balances.today_sast = lambda: tomorrow                               # a new day: nothing of yesterday's is used
        await get()
        out["reads"].append(fake.reads())
        balances.FAIL_COOLDOWN_S = 30                                        # in an outage, a failed payer waits
        again = (await get()).json()
        out["reads"].append(fake.reads())
        out["cooling"] = {r["payer"]: r["month"]["state"] for r in again["payers"]}
        # Restart with a mix of current and failed estimates. Hold Lago back to prove the first screen
        # can show invoices immediately and repeated opens share the same pending batch.
        balances.forget()
        gate = asyncio.Event()
        read = balances._read

        async def held(*args):
            await gate.wait()
            return await read(*args)

        monkeypatch.setattr(balances, "_read", held)
        preview = (await asyncio.wait_for(get("?defer=true"), 3)).json()
        by_id = {r["payer"]: r for r in preview["payers"]}
        assert preview["refreshing"] and not preview["summary"]["complete"]
        assert by_id["grp-G1"]["month"]["state"] == "ok"
        assert by_id["dlr-DB"]["month"]["state"] == "loading"
        assert by_id["dlr-DB"]["total_cents"] is None
        assert preview["summary"]["unpaid_cents"] == again["summary"]["unpaid_cents"]
        task = balances._task
        try:
            assert (await get("?defer=true")).json()["refreshing"]
            assert balances._task is task
        finally:
            gate.set()
            await task
        assert not (await get("?defer=true")).json()["refreshing"]
        saved = await db[balances.sync.STATE].find_one({"id": balances.SNAPSHOT})
        assert "grp-G1" not in str(saved) and "billable_metric" not in str(saved)
        for v in saved["entries"].values():
            v[0] -= balances.CACHE_S + 1
        await db[balances.sync.STATE].update_one({"id": balances.SNAPSHOT}, {"$set": {"entries": saved["entries"]}})
        balances.forget()
        expired = (await get("?defer=true")).json()
        await balances._task
        assert next(r for r in expired["payers"] if r["payer"] == "grp-G1")["month"]["state"] == "loading"
        return out

    out = _admin_app_scenario(monkeypatch, scenario)
    assert out["dealer"] == 403 and out["no-store"] == "no-store"
    rows = {r["payer"]: r for r in out["first"]["payers"]}
    assert sorted(rows) == sorted(["grp-G1", "dlr-DA2", "dlr-DB", "dlr-DC", "dlr-DL", "dlr-DM", "dlr-DN", "dlr-DP", "dlr-DS",
                                   "dlr-DT", "dlr-DW", "dlr-DX", "dlr-DY", "grp-G2", "dlr-DQ", "dlr-DR", "dlr-DK", "dlr-DJ",
                                   "dlr-DF", "dlr-DH"])
    state = {p: r["month"]["state"] for p, r in rows.items()}
    assert state == {"grp-G1": "ok", "dlr-DB": "unavailable", "dlr-DY": "unavailable", "dlr-DM": "unavailable",
                     "dlr-DL": "unavailable", "dlr-DP": "unavailable",           # failed, another 405, malformed, last month's
                     "dlr-DA2": "not_in_lago", "dlr-DN": "not_in_lago", "dlr-DW": "not_in_lago",  # billed, Lago has none
                     "dlr-DS": "final_invoice_due", "dlr-DR": "final_invoice_due",  # no matching final invoice, however long
                     "grp-G2": "final_invoice_due", "dlr-DQ": "ok",                # the old payer waits; the new one runs
                     "dlr-DK": "final_invoice_due", "dlr-DJ": "ok",                # second ending open; restarted and running
                     "dlr-DF": "final_invoice_due", "dlr-DH": "final_invoice_due",  # ordinary invoice only; unconfirmed
                     "dlr-DT": "none", "dlr-DX": "none", "dlr-DC": "none"}       # final invoice in, ended long ago, just owing
    finals = {p: r["final_invoices_due"] for p, r in rows.items() if r["final_invoices_due"]}
    assert finals == {"dlr-DS": 1, "dlr-DR": 1, "dlr-DK": 1, "grp-G2": 1, "dlr-DJ": 1, "dlr-DF": 1, "dlr-DH": 1}
    # A restart doesn't hide the earlier lifecycle's missing final invoice: the month reads, the total stays unknown.
    assert rows["dlr-DJ"]["month_known"] is True and rows["dlr-DJ"]["total_cents"] is None and rows["dlr-DJ"]["complete"] is False
    assert rows["dlr-DQ"]["complete"] is True                               # its earlier ending's invoice is in

    g = rows["grp-G1"]
    assert (g["open_invoices"], g["unpaid_cents"], g["overdue_cents"]) == (2, 40000, 30000)
    sub = g["month"]["lines"][0]                                             # Lago's price, not the one waiting to sync
    assert sub["units"] == today.day and sub["amount_cents"] == round(31000 * today.day / calendar.monthrange(today.year, today.month)[1])
    assert g["price_change_pending"] is True and g["charges_waiting"] == 2
    assert g["month_known"] is True and g["complete"] is False                # the estimate leaves out 2 unsent charges
    assert g["total_cents"] == g["known_cents"] == 40000 + g["month"]["total_cents"]
    for p in ("dlr-DB", "dlr-DP", "dlr-DS", "dlr-DW"):
        assert rows[p]["total_cents"] is None and rows[p]["complete"] is False
    assert rows["dlr-DP"]["known_cents"] == 35650                           # last month's invoice once, never twice
    assert rows["dlr-DW"]["charges_waiting"] == 1
    assert rows["dlr-DT"]["total_cents"] == 2000 and rows["dlr-DT"]["complete"] is True
    assert rows["dlr-DC"]["total_cents"] == 4000 and rows["dlr-DX"]["total_cents"] == 0

    s = out["first"]["summary"]
    assert s["complete"] is False and s["months_unknown"] == 14 and s["incomplete_payers"] == 16 and s["charges_waiting"] == 3
    assert s["final_invoices_due"] == 7
    assert s["unpaid_cents"] == 40000 + 4000 + 7000 + 35650 + 2000 and s["known_cents"] == sum(r["known_cents"] for r in rows.values())
    assert {r["payer"]: r["month"]["state"] for r in out["second"]["payers"]}["dlr-DM"] == "ok"  # recovered on the next look
    # dlr-DF's real final invoice arrived late: settled, so it leaves the list (nothing owed, nothing running).
    assert "dlr-DF" not in {r["payer"] for r in out["second"]["payers"]} and out["second"]["summary"]["final_invoices_due"] == 6
    # Reads of current usage. First: G1, DB (503, tried 3 times), DY, DM, DL, DP, DX, DT, DA2, DQ, DJ = 13. Again: only
    # those not kept (DB 3, DY, DM, DL, DP) = 7; DM is now fine and kept. Fresh too soon: DB 3, DY, DL, DP = 6. Fresh: all
    # 13. A new day: all 13. Then, with the cooldown on, a look straight after reads none of the failed ones again, and
    # they still show as unknown, never as a balance.
    assert out["reads"] == [13, 20, 26, 39, 52, 52]
    assert all(out["cooling"][p] == "unavailable" for p in ("dlr-DB", "dlr-DY", "dlr-DL", "dlr-DP"))
    assert out["cooling"]["grp-G1"] == "ok"
