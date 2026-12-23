"""Private cost dashboard. Only synthetic prices and mocked supplier responses."""
import asyncio
import json
from datetime import datetime, timedelta, timezone
from unittest.mock import AsyncMock, Mock

import httpx
import pytest

from core.running_costs import sources, suppliers, tokens
from core.running_costs.model import Preferences, effective, merge, record_month, snapshot
from test_api_core import auth, pytestmark as database
from test_threat import with_governance

NOW = datetime(2026, 12, 10, tzinfo=timezone.utc)
PATH = "/api/operations/running-costs"


def test_trial_floor_and_stale_readings():
    # A reading saved before Vercel was retired (#1265) is ignored: it has no row any more.
    readings = {"vercel": {"state": "ok", "at": NOW.isoformat(), "data": {"plan": "Pro", "days": [{"project": 2, "team": 4}]}},
                "railway": {"state": "ok", "at": NOW.isoformat(), "data": {"plan": "Hobby", "app": .5, "trial": 1}}}
    b = snapshot(readings, Preferences(), NOW)
    assert [r["key"] for r in b["rows"]] == ["neon", "railway", "cloudflare", "aws", "postmark"]
    assert b["total"] == 5
    assert b["trial"] == pytest.approx(1.5 * 31 / 7 - 5)
    assert b["missing"] == 4
    old = snapshot(readings, Preferences(overrides={"aws": 0, "neon": 7}), NOW + timedelta(days=2))
    assert next(r for r in old["rows"] if r["key"] == "railway")["state"] == "stale"
    assert old["total"] == 7 and old["trial"] is None and old["missing"] == 3


def test_settings_saved_with_the_retired_vercel_row_still_load():
    """#1265: settings stored while Vercel had a row keep loading; only its fields and override are dropped."""
    prefs = effective({"pro_fee": 20, "pro_credit": 20, "overrides": {"vercel": 3, "neon": 7}, "fx": 18})
    assert prefs.overrides == {"neon": 7} and prefs.fx == 18
    with pytest.raises(ValueError):  # a new save may not name it
        Preferences.model_validate({"overrides": {"vercel": 3}})


def test_api_models_and_cache_units():
    a = tokens.usage("openai_api", {"prompt_tokens": 100, "prompt_tokens_details": {"cached_tokens": 40},
                                    "completion_tokens": 10, "completion_tokens_details": {"reasoning_tokens": 6}})
    assert a["input"] == 60 and a["output"] == 10 and a["cached"] == 40
    assert tokens.price(a, tokens.TEXT["gpt-5.2"]) == pytest.approx((60*1.75+40*.175+10*14)/1e6)
    c = tokens.usage("anthropic_api", {"input_tokens": 100, "output_tokens": 8, "cache_read_input_tokens": 50,
                                       "cache_creation_input_tokens": 30, "cache_creation": {"ephemeral_1h_input_tokens": 3}})
    assert c == {"input": 100, "output": 8, "cached": 50, "write5": 27, "write60": 3}
    assert tokens.prices("claude-haiku-5-5", "2026-12", True)[0] == .5
    g = tokens.usage("gemini", {"prompt_token_count": 80, "candidates_token_count": 4, "thoughts_token_count": 8})
    assert g["output"] == 12
    assert tokens.prices("gemini-3.8-flash", "2027-01")[0] == 2*tokens.prices("gemini-3.8-flash", "2026-12")[0]
    assert tokens.prices("unknown", "2026-12") is None
    with pytest.raises(ValueError):
        tokens.usage("chatgpt", {"input_tokens": -1, "output_tokens": 2})


def test_subscription_forecast_and_unknown_tokens(monkeypatch):
    from services.chatgpt_protocol import StreamReader
    monkeypatch.setenv("COST_OWNER_USER_ID", "test")
    meter = Mock()
    monkeypatch.setattr(tokens, "enqueue", meter)

    async def call():
        async with tokens.capture("chatgpt", "gpt-6-sol", "market_analysis"):
            event = {"type": "response.completed", "response": {"model": "gpt-6-sol",
                     "usage": {"input_tokens": 300, "input_tokens_details": {"cached_tokens": 100},
                               "output_tokens": 20}, "private": "never-record"}}
            StreamReader(1000).feed("data: " + json.dumps(event))
        async with tokens.capture("chatgpt", "gpt-6-sol", "vehicle_insights"):
            tokens.observe(None, "never-record")
    asyncio.run(call())
    first, second = [x.args[0] for x in meter.call_args_list]
    assert "never-record" not in str(first) + str(second)
    assert first["counts"]["cached"] == 100 and second["counts"] is None
    group = {**first, **first["counts"], "calls": 2, "missing": 1, "long": False}
    data = {"month": "2026-12", "start": "2026-12-01", "last": NOW.isoformat(), "groups": {"a": group}}
    ai = tokens.summary(data, NOW, Preferences(volume=2), 31)
    assert ai["monthly"] == 0 and ai["missing"] == 1
    assert ai["production"] == pytest.approx((300*1.75+20*14)/1e6*31/9*2)  # nine days are over at 00:00 on the 10th
    assert tokens.summary({}, NOW, Preferences(), 31)["production"] is None


def test_isolated_provider_failures_and_daily_records(monkeypatch):
    assert "vercel" not in sources.SOURCES  # retired (#1265)
    async def run():
        monkeypatch.setattr(sources, "SOURCES", {"bad": AsyncMock(side_effect=ValueError("never-store")),
                                               "ok": AsyncMock(return_value={"n": 1})})
        result = await sources.collect(NOW.date())
        assert result == {"bad": {"state": "failed"}, "ok": {"state": "ok", "data": {"n": 1}}}
    asyncio.run(run())


@database
def test_owner_only_revision_replay_and_encrypted_storage(monkeypatch):
    from core.running_costs import store
    monkeypatch.setenv("COST_OWNER_USER_ID", "other")
    mock = AsyncMock(return_value={"aws": {"state": "missing"}})
    monkeypatch.setattr(sources, "collect", mock)
    async def scenario(api, sessions, db):
        from core.ops_operator import password_version
        from test_threat import strong
        actor = await db.users.find_one({"id": "adm"})
        user = strong(pwv=password_version(actor["password_hash"]))
        assert (await api.get(PATH, headers=user)).status_code == 403
        monkeypatch.setenv("COST_OWNER_USER_ID", "adm")
        assert (await api.get(PATH, headers=auth(sessions["a"]))).status_code == 403
        result = await api.get(PATH, headers=user)
        assert result.status_code == 200 and "no-store" in result.headers["cache-control"]
        assert result.json()["ai"]["monthly"] is None
        mock.assert_not_awaited()
        await asyncio.gather(store.refresh(), store.refresh())
        mock.assert_awaited_once()
        payload = {"revision": 0, "preferences": {"extras": [{"name": "private-service", "usd": 3.20}]}}
        result = await api.put(PATH, headers=user, json=payload)
        assert result.status_code == 200, result.text
        assert result.json()["total"] == 3.2
        assert (await api.put(PATH, headers=user, json=payload)).status_code == 409
        assert (await api.put(PATH, headers=user, json={"revision": 1, "preferences": {"fx": -10}})).status_code == 422
        row = await db.operations_settings.find_one({"id": store.identity()})
        assert "private-service" not in str(row)
        async def record():
            async with tokens.capture("openai_api", "gpt-5.2", "ad_blurb"):
                tokens.observe({"prompt_tokens": 100, "completion_tokens": 40}, "gpt-5.2-2025-12-11")
        await asyncio.gather(record(), record())
        await tokens.flush()
        response = (await api.get(PATH, headers=user)).json()
        assert response["ai"]["groups"][0]["calls"] == 2
        assert response["ai"]["groups"][0]["output"] == 80
        assert response["revision"] == 1
        # Supplier calls share the batch. A page that doesn't know the prices can't clear them (#1465).
        tokens.enqueue({"supplier": "tu_value", "answered": True}, datetime.now(timezone.utc))
        await tokens.flush()
        for revision, prefs in enumerate(({"supplier_prices": {"tu_value": 12.5}}, {"fx": 18}), 1):
            result = await api.put(PATH, headers=user, json={"revision": revision, "preferences": prefs})
            assert result.status_code == 200, result.text
            assert result.json()["preferences"]["supplier_prices"] == {"tu_value": 12.5}
            assert result.json()["suppliers"]["rows"][0]["answered"] == 1
        assert result.json()["suppliers"]["spent"] == 12.5 / 18
        cleared = {"revision": 3, "preferences": {"supplier_prices": {}}}
        assert (await api.put(PATH, headers=user, json=cleared)).json()["suppliers"]["unpriced"] == 1
        # First month starts at activation. The following one includes its quiet days.
        row = {"model": "gpt-5.2", "provider": "openai_api", "purpose": "ad_blurb",
               "counts": dict(input=1000000, output=0, cached=0, write5=0, write60=0)}
        await store.write({}, "-tokens")
        late = NOW.replace(day=31, hour=23)
        january = NOW.replace(year=2027, month=1, day=4)
        await tokens.persist([(row, NOW.replace(day=1)), (row, late), (row, january)])
        await tokens.persist([(row, late)])
        closed = (await store.read())["history"]["2026-12"]
        assert closed["ai"] == 3 * 1.75 and closed["production"] == closed["ai"]
        assert (await store.read("-tokens"))["start"] == "2027-01-01"
        # A new month counts suppliers from its first day once the month before did.
        call = {"supplier": "sms", "answered": True}
        await tokens.persist([(call, january), (row, january.replace(month=2))])
        assert (await store.read("-tokens"))["suppliers_from"] == "2027-02-01"
        await db.users.update_one({"id":"adm"},{"$set":{"security_operator":False}})
        assert (await api.get(PATH, headers=user)).status_code == 403
        assert (await api.put(PATH, headers=user, json=payload)).status_code == 403
    with_governance(monkeypatch, scenario)


def test_production_removes_subscription_and_prices_long_prompts(monkeypatch):
    from core import config
    from core.running_costs.model import effective
    monkeypatch.setattr(config, "IS_PRODUCTION", True)
    monkeypatch.setattr(config, "APP_STAGE", "production")
    prefs = effective({"subscription": 40, "production_model": "claude-haiku-5-5"})
    assert prefs.subscription is None
    text = {"provider": "openai_api", "model": "gpt-5.2", "purpose": "market_analysis",
            "input": 90000, "cached": 11000, "output": 25, "write5": 0, "write60": 0,
            "calls": 1, "missing": 0, "long": True}
    image = {**text, "provider": "gemini", "model": "gemini-3.8-flash", "purpose": "licence_disc",
             "input": 500, "cached": 0, "long": False}
    meter = {"month": "2026-12", "start": "2026-12-01", "last": NOW.isoformat(),
             "groups": {"a": text, "b": image}}
    ai = tokens.summary(meter, NOW, prefs, 31)
    vision = (500*.75 + 25*3.75)/1e6
    assert ai["monthly"] == pytest.approx(((90000*1.75 + 11000*.175 + 25*14)/1e6 + vision)*31/9)
    assert ai["production"] == pytest.approx(((101000*.50 + 25*2.50)/1e6 + vision)*31/9)
    assert tokens.summary(meter, NOW.replace(year=2027, month=1), prefs, 31)["monthly"] is None


def test_project_scoping_and_disabled_paid_requests(monkeypatch):
    for name in ("NEON_PROJECT_IDS", "NEON_ORG_ID", "NEON_API_KEY", "RAILWAY_PROJECT_ID",
                 "RAILWAY_WORKSPACE_ID", "RAILWAY_TOKEN"):
        monkeypatch.setenv("COST_" + name, "core")
    monkeypatch.setenv("COST_RAILWAY_TRIAL_ID", "trial")
    monkeypatch.setenv("COST_AWS_ENABLED", "0")

    def handle(req):
        if req.url.host == "backboard.railway.com":
            assert json.loads(req.content)["variables"]["workspace"] == "core"
            return httpx.Response(200, json={"data": {"workspace": {"plan": "HOBBY"},
                "usage": [{"measurement": "NETWORK_TX_GB", "value": value, "tags": {"projectId": key}}
                          for key, value in (("core", 20), ("trial", 60), ("unrelated", 200))]}})
        assert req.url.host == "console.neon.tech" and req.url.params["project_ids"] in {"core", "core,missing"}
        measurements = [{"timeframe_start": f"2026-12-{day:02}T00:00:00Z",
                         "metrics": [{"metric_name": "compute_unit_seconds", "value": 3600},
                                     {"metric_name": "root_branch_bytes_month", "value": 0}]} for day in range(3, 10)]
        return httpx.Response(200, json={"data": [{"project_id": "unrelated"},
            {"project_id": "core", "periods": [{"period_plan": "launch", "consumption": measurements}]}]})

    async def run():
        async with httpx.AsyncClient(transport=httpx.MockTransport(handle)) as http:
            with pytest.raises(sources.Missing):
                await sources.aws(http, NOW.date())
            rail = await sources.railway(http, NOW.date())
            neon = await sources.neon(http, NOW.date())
            assert rail["app"] == 1 and rail["trial"] == 3
            snap = snapshot({"neon": {"state": "ok", "at": NOW.isoformat(), "data": neon}}, Preferences(), NOW)
            assert snap["total"] == pytest.approx(.106*31)
            monkeypatch.setenv("COST_NEON_PROJECT_IDS", "core,missing")
            with pytest.raises(ValueError):
                await sources.neon(http, NOW.date())
    asyncio.run(run())


def test_each_project_has_its_own_transfer_allowance():
    """Neon includes 500 GB per project (checked 22 December 2026). Two projects at 310 GB a month cost nothing extra."""
    def total(*weekly_gb):
        projects = [{"compute_unit_seconds": 0, "root_branch_bytes_month": 0,
                     "public_network_transfer_bytes": gb * 1e9} for gb in weekly_gb]
        reading = {"state": "ok", "at": NOW.isoformat(), "data": {"projects": projects, "plan": "Launch"}}
        return snapshot({"neon": reading}, Preferences(), NOW)["total"]
    assert total(70, 70) == 0
    assert total(140, 70) == pytest.approx(120*.09)


def test_pro_and_scale_plans_are_priced():
    neon = {"plan": "Scale", "projects": [{"compute_unit_seconds": 7*3600, "root_branch_bytes_month": 0}]}
    readings = {"neon": {"state": "ok", "at": NOW.isoformat(), "data": neon},
                "railway": {"state": "ok", "at": NOW.isoformat(), "data": {"plan": "Pro", "app": 1, "trial": 7}}}
    view = snapshot(readings, Preferences(), NOW)
    usd = {r["key"]: r["usd"] for r in view["rows"]}
    assert usd["neon"] == pytest.approx(31*.222) and usd["railway"] == 20
    assert view["trial"] == pytest.approx(8*31/7 - 20)  # one minimum for both projects
    edited = snapshot(readings, Preferences(neon_rate=.2), NOW)
    assert next(r for r in edited["rows"] if r["key"] == "neon")["usd"] == pytest.approx(31*.2)  # the owner's rate wins


def _days(plans):
    return [{"period_plan": plan, "consumption": [{"timeframe_start": f"2026-12-{day:02}T00:00:00Z", "metrics": [
        {"metric_name": "compute_unit_seconds", "value": 1}, {"metric_name": "root_branch_bytes_month", "value": 0}]}]}
        for day, plan in plans]


def test_a_plan_change_shows_from_the_latest_day(monkeypatch):
    for name in ("PROJECT_IDS", "ORG_ID", "API_KEY"):
        monkeypatch.setenv("COST_NEON_" + name, "a,b")

    async def plan(first, second):
        body = {"data": [{"project_id": "a", "periods": first}, {"project_id": "b", "periods": second}]}
        async with httpx.AsyncClient(transport=httpx.MockTransport(lambda _r: httpx.Response(200, json=body))) as http:
            return (await sources.neon(http, NOW.date()))["plan"]

    moved = _days([(8, "scale"), (5, "launch"), (4, "launch")])  # in any order
    assert asyncio.run(plan(moved, _days([(8, "scale")]))) == "Scale"
    assert asyncio.run(plan(moved, _days([(8, "launch")]))) == "Check plan"  # two projects on different plans
    assert asyncio.run(plan(_days([(8, "business")]), _days([(8, "business")]))) == "Check plan"


RAIL = {"state": "ok", "data": {"plan": "Hobby", "app": 2, "trial": None}}


def _rail(view):
    row = next(r for r in view["rows"] if r["key"] == "railway")
    return row["state"], row["usd"]


def test_a_failed_check_keeps_the_last_good_reading_for_a_week():
    good = merge({"vercel": {"state": "ok"}}, {"railway": RAIL}, NOW)
    assert list(good) == ["railway"]
    price = pytest.approx(2*31/7)
    for problem in ("failed", "access"):
        readings, day = good, NOW
        for n in range(1, 8):
            day = NOW + timedelta(days=n)
            readings = merge(readings, {"railway": {"state": problem}}, day)
            assert _rail(snapshot(readings, Preferences(), day)) == ("kept", price)
        assert readings["railway"]["at"] == NOW.isoformat() and readings["railway"]["problem_at"] == day.isoformat()
        after = day + timedelta(days=1)
        readings = merge(readings, {"railway": {"state": problem}}, after)
        assert _rail(snapshot(readings, Preferences(), after)) == (problem, None)
        assert _rail(snapshot(merge(readings, {"railway": RAIL}, after), Preferences(), after)) == ("ok", price)
    failed = merge(good, {"railway": {"state": "failed"}}, NOW + timedelta(days=1))
    assert _rail(snapshot(failed, Preferences(), NOW + timedelta(days=3))) == ("stale", None)  # the daily job stopped
    gone = merge(good, {"railway": {"state": "missing"}}, NOW)  # the setting was removed: nothing is kept
    assert _rail(snapshot(gone, Preferences(), NOW)) == ("missing", None) and "data" not in gone["railway"]


def test_a_failure_never_rewrites_the_month_as_free():
    book = {"preferences": {}, "readings": merge({}, {"railway": {**RAIL, "data": {**RAIL["data"], "trial": 3}}}, NOW)}
    record_month(book, NOW, {})
    before = dict(book["history"]["2026-12"])
    assert before["total"] == pytest.approx(2*31/7) and before["missing"] == 4 and before["trial"] > 0
    late = NOW + timedelta(days=20)
    book["readings"] = merge(book["readings"], {"railway": {"state": "failed"}}, late)
    book["preferences"] = {"extras": [{"name": "Domain", "usd": 1}]}
    record_month(book, late, {})
    after = book["history"]["2026-12"]
    assert _rail(snapshot(book["readings"], Preferences(), late)) == ("failed", None)
    assert after["total"] == pytest.approx(before["total"] + 1)  # the new service still counts
    assert (after["missing"], after["trial"]) == (4, before["trial"])
    book["readings"] = merge(book["readings"], {"railway": {"state": "missing"}}, late)
    record_month(book, late, {})
    assert book["history"]["2026-12"]["total"] == 1  # taken out on purpose, so it stops counting


def test_the_forecast_counts_the_hours_so_far():
    group = {"provider": "openai_api", "model": "gpt-5.2", "purpose": "ad_blurb", "calls": 1, "missing": 0, "long": False,
             "input": 0, "output": 0, "cached": 0, "write5": 0, "write60": 0}

    def monthly(now, dollars):
        book = {"month": "2026-12", "start": "2026-12-01", "last": now.isoformat(),
                "groups": {"a": {**group, "input": dollars / 1.75 * 1e6}}}
        return tokens.summary(book, now, Preferences(), 31)["monthly"]
    first = NOW.replace(day=1)
    assert monthly(first + timedelta(days=4, hours=6), 4.25) == pytest.approx(31)  # a steady dollar a day
    assert monthly(first + timedelta(hours=1), 1) == pytest.approx(31)  # never scaled up from under one day


@database
def test_failed_reads_are_retried_hourly_and_paid_ones_never(monkeypatch):
    from core.running_costs import store
    from test_api_core import run
    monkeypatch.setenv("COST_OWNER_USER_ID", "adm")
    monkeypatch.setitem(store._retry, "at", None)
    clock = {"now": NOW}

    class Clock(datetime):
        @classmethod
        def now(cls, tz=None):
            return clock["now"]

    monkeypatch.setattr(store, "datetime", Clock)
    asked = []

    async def collect(_end, keys):
        asked.append(sorted(keys))
        return {k: {"state": "failed" if k in ("aws", "neon", "railway") else "access" if k == "cloudflare" else "missing"}
                for k in keys}

    monkeypatch.setattr(sources, "collect", collect)

    async def scenario(api, sessions, db):
        await store.refresh()
        assert await store.next_wait() == 3600
        await store.refresh()  # a restart or another server before the retry is due
        assert len(asked) == 1 and await store.next_wait() == 3600
        for hour in (1, 2, 3, 4):
            clock["now"] = NOW + timedelta(hours=hour)
            await asyncio.gather(store.refresh(), store.refresh())
        assert asked == [sorted(sources.SOURCES), ["neon", "railway"], ["neon", "railway"]]
        assert await store.next_wait() == 20 * 3600 + 600  # tomorrow at 00:10
        clock["now"] = NOW + timedelta(days=1)
        await store.refresh()
        assert len(asked) == 4 and asked[3] == sorted(sources.SOURCES)

    run(monkeypatch, scenario)


def test_ai_replies_release_before_meter_io_and_flush_in_one_batch(monkeypatch):
    monkeypatch.setenv("COST_OWNER_USER_ID", "test")
    calls = []

    async def run():
        release = asyncio.Event()

        async def blocked(batch):
            calls.append(batch)
            await release.wait()

        monkeypatch.setattr(tokens, "persist", blocked)
        for _ in range(50):
            async with tokens.capture("openai_api", "gpt-5.2", "market_analysis"):
                tokens.observe({"prompt_tokens": 10, "completion_tokens": 2}, "gpt-5.2")
        assert not calls
        release.set()
        await tokens.flush()
        assert len(calls) == 1 and len(calls[0]) == 50

    asyncio.run(asyncio.wait_for(run(), 3))

def test_supplier_calls_are_counted_by_service_and_never_break_the_call(monkeypatch):
    """The one place every outbound request passes. Only paid paths count; a refused sign-in is asked again (#1465)."""
    from core import ops_telemetry
    monkeypatch.setattr(httpx.AsyncClient, "send", httpx.AsyncClient.send)
    monkeypatch.setattr(ops_telemetry, "outbound", ops_telemetry.Meter(client_errors_fail=True))
    ops_telemetry.install_outbound()
    rows = []
    monkeypatch.setattr(tokens, "enqueue", lambda row, now: rows.append(row))
    asks = [("POST", "https://api.kredo.co.za/public/tu_values", 200), ("POST", "https://api.kredo.co.za/public/tu_values", 401),
            ("POST", "https://api.kredo.co.za/private/client/user/auth", 200), ("POST", "https://api.kredo.co.za/public/cartrust_pdf", 502),
            ("POST", "https://api.kredo.co.za/vinhistory", 200), ("POST", "https://api.kredo.co.za/vehicle/outvin", 200),
            ("GET", "https://www.outvin.com/api/v1/vehicle/PRIVATEVIN", 404), ("GET", "https://api.vinrequest.xyz/vehicle-order-json", 200),
            ("GET", "https://api.bulksms.com/v1/profile", 200), ("POST", "https://api.bulksms.com/v1/messages", 201),
            ("POST", "https://kredo.co.za.example/public/tu_values", 200)]

    async def ask():
        answers = iter(status for _, _, status in asks)
        async with httpx.AsyncClient(transport=httpx.MockTransport(lambda _: httpx.Response(next(answers)))) as client:
            for method, url, status in asks:
                assert (await client.request(method, url)).status_code == status
    monkeypatch.delenv("COST_OWNER_USER_ID", raising=False)
    asyncio.run(ask())
    assert rows == []  # nobody to show it to: nothing is counted or written
    monkeypatch.setenv("COST_OWNER_USER_ID", "test")
    asyncio.run(ask())
    assert [(r["supplier"], r["answered"]) for r in rows] == [
        ("tu_value", True), ("ownership_report", False), ("accident_report", True), ("service_report", True),
        ("vin_report", False), ("bmw_options", True), ("sms", True)]
    assert "PRIVATEVIN" not in str(rows)


def test_supplier_prices_forecast_and_history():
    book = {"month": "2026-12", "start": "2026-12-01", "groups": {}, "last": NOW.isoformat()}

    def count(kind, n, answered=True):
        for _ in range(n):
            tokens.accumulate(book, {"supplier": kind, "answered": answered}, NOW)
    empty = snapshot({}, Preferences(), NOW, book)["suppliers"]
    assert empty["from"] is None and empty["monthly"] is None and empty["unpriced"] == 0
    count("tu_value", 20)
    count("tu_value", 3, False)
    count("sms", 4)
    late = NOW + timedelta(days=5)  # counting began on the 10th, not on the 1st when the AI meter did
    prefs = Preferences(fx=20, supplier_prices={"tu_value": 10})
    view = snapshot({}, prefs, late, book)["suppliers"]
    row = view["rows"][0]
    assert (row["answered"], row["failed"], row["spent"]) == (20, 3, 10)  # R200 at R20 to the dollar; failures are free
    assert view["monthly"] == pytest.approx(10 * 31 / 5) and view["from"] == "2026-12-10"
    assert view["unpriced"] == 1  # the messages have no price yet: shown, and never counted as free
    priced = snapshot({}, prefs.model_copy(update={"supplier_prices": {"tu_value": 10, "sms": 0}}), late, book)["suppliers"]
    assert priced["unpriced"] == 0
    assert tokens.summary(book, late, prefs, 31)["monthly"] is None
    saved = {"preferences": prefs.model_dump()}
    record_month(saved, late, book)
    assert saved["history"]["2026-12"]["suppliers"] == pytest.approx(62) and saved["history"]["2026-12"]["supplier_gaps"] == 1
    record_month(saved, datetime(2027, 1, 2, tzinfo=timezone.utc), book)  # the month closes at what 22 days add up to
    assert saved["history"]["2026-12"]["suppliers"] == pytest.approx(10 * 31 / 22, rel=.01)
    assert saved["history"]["2027-01"]["suppliers"] is None
    with pytest.raises(ValueError):
        Preferences.model_validate({"supplier_prices": {"unknown": 1}})
    assert set(suppliers.KINDS) == set(Preferences.model_validate({"supplier_prices": dict.fromkeys(suppliers.KINDS, 1.)}).supplier_prices)


@database
def test_a_closed_month_keeps_its_own_supplier_prices_and_exchange_rate(monkeypatch):
    """Settings changed in January price January. December stays at R1 and R20, also when a late call arrives (#1465)."""
    from core.running_costs import store
    monkeypatch.setenv("COST_OWNER_USER_ID", "adm")
    december = datetime(2026, 12, 31, 23, 30, tzinfo=timezone.utc)
    january = datetime(2027, 1, 3, tzinfo=timezone.utc)
    call = {"supplier": "sms", "answered": True}

    async def scenario(api, sessions, db):
        async def settings(now, **prefs):
            book = await store.read()
            book["preferences"] = Preferences(**prefs).model_dump()
            record_month(book, now, await store.read("-tokens"))
            await store.write(book)
            return book["history"]

        async def rand(month):
            entry = (await store.read())["history"][month]
            return round(entry["suppliers"] * entry["fx"], 4)
        await store.write({"month": "2026-12", "start": "2026-12-01", "groups": {}, "suppliers": {},
                           "suppliers_from": "2026-12-01"}, "-tokens")
        await tokens.persist([(call, december)] * 100)
        assert (await settings(december, fx=20, supplier_prices={"sms": 1}))["2026-12"]["suppliers"] == pytest.approx(5, rel=.01)
        was = await rand("2026-12")
        await settings(january, fx=10, supplier_prices={"sms": 1})
        after_rate = await rand("2026-12")
        await settings(january, fx=10, supplier_prices={"sms": 2, "tu_value": 9})
        after_price = await rand("2026-12")
        assert was == pytest.approx(100, rel=.01) and after_rate == after_price == pytest.approx(100, rel=.001)
        await tokens.persist([(call, january)])  # the month rolls over
        await tokens.persist([(call, december)])  # another server's late batch
        assert await rand("2026-12") == pytest.approx(101, rel=.001)
        history = await settings(january, fx=10, supplier_prices={"sms": 2})
        assert history["2027-01"]["suppliers"] == pytest.approx(.2 * 31 / 2)  # one call at R2 and R10, over two days
        assert history["2026-12"]["fx"] == 20 and history["2026-12"]["supplier_gaps"] == 0
        shown = (await store.read())["history"]["2026-12"]
        assert shown["supplier_prices"] == {"sms": 1}
        page = await api.get(PATH, headers=auth(sessions["admin"]))
        assert "supplier_prices" not in str(page.json()["history"])  # kept in the sealed book, no use to the page
    with_governance(monkeypatch, scenario)


def test_live_duration_is_not_text_usage():
    assert tokens.live_duration({"seconds": 60}) == {
        "seconds": 60, "active_seconds": None, "paused_seconds": None}
    assert tokens.live_duration({"seconds": 60, "active_seconds": 50, "paused_seconds": 10})["active_seconds"] == 50
    with pytest.raises(ValueError):
        tokens.live_duration({"seconds": 60, "active_seconds": 90, "paused_seconds": 10})
    book = {"month": "2026-12", "start": "2026-12-01", "groups": {}}
    row = {"provider": "openai_api", "model": "gpt-live-1.2", "purpose": "inspection_live",
           "counts": None, "duration": tokens.live_duration({"seconds": 60})}
    tokens.accumulate(book, row, NOW)
    tokens.accumulate(book, {**row, "duration": None}, NOW)
    group = tokens.summary(book, NOW, Preferences(), 31)["groups"][0]
    assert group["seconds"] == 60 and group["unclassified_seconds"] == 60
    assert group["missing"] == 1 and group["calls"] == 2
    assert group["actual"] == pytest.approx(.05) and group["production"] == pytest.approx(.05)
    row["duration"] = tokens.live_duration({"seconds": 60, "active_seconds": 30, "paused_seconds": 30})
    tokens.accumulate(book, row, NOW)
    group = tokens.summary(book, NOW, Preferences(), 31)["groups"][0]
    assert group["actual"] == pytest.approx(.085)
    assert group["production"] == pytest.approx(.085)
