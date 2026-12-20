"""Recon evidence and explicit image guidance (#1414). No network or provider credentials."""
import asyncio
import base64
import io
import json
from datetime import timedelta

import httpx
import pytest
from fastapi import FastAPI, HTTPException, Response
from fastapi.testclient import TestClient
from PIL import Image

from core import db as app_db
from core.auth import get_current_user
from services import recon_research as rr
from test_docstore import URL, run

database = pytest.mark.skipif(not URL, reason="requires disposable PostgreSQL")
CAR = dict(make="Renault", model="Duster", derivative="1.5 dCi", year=2022, mileage=34000,
           province="Gauteng", repairer="independent", paint="standard", parts="original")
OPS = {"body_spray": "Repaint one panel"}
USER = {"id": "a", "role": "dealer", "dealership_id": "d", "active": True, "_session": {"sv": 0}}
ADMIN = {"id": "adm", "role": "admin", "active": True, "_session": {"sv": 0}}
SOURCE = "https://example.co.za/price"
TODAY = rr._now().date()
PRICE = dict(operation="body_spray", basis="fitted", url=SOURCE, low=1000, high=3000, as_of=TODAY.isoformat(), check=None)
REMINDER = dict(PRICE, operation="checks", basis="check", check="belt", low=None, high=None)


def output(*rows):
    return [{"type": "web_search_call", "status": "completed", "action": {"type": "search",
             "sources": [{"type": "url", "url": SOURCE}]}},
            {"type": "message", "role": "assistant", "content": [{"type": "output_text",
             "text": json.dumps({"rows": rows})}]}]


def test_source_and_value_validation():
    bad = [dict(PRICE, **fields) for fields in [
        {"url": "https://unsourced.co.za/price"}, {"low": True}, {"high": 0}, {"low": -1}, {"high": 10_000_001},
        {"operation": "other"}, {"check": "belt"}, {"as_of": "invalid"},
        {"as_of": (TODAY - timedelta(days=181)).isoformat()}, {"as_of": (TODAY + timedelta(days=1)).isoformat()},
    ]]
    bad.extend((dict(REMINDER, check="diagnosis"), dict(REMINDER, high=4000)))
    assert not any(rr._evidence(output(*bad), ["body_spray", "checks"], TODAY).values())
    assert not rr._evidence(output(PRICE)[1:], OPS, TODAY)["body_spray"]
    assert len(rr._evidence(output(PRICE, PRICE), OPS, TODAY)["body_spray"]) == 1
    for url in ("http://example.co.za", "https://example.co.za@localhost", "https://example.co.za/?token=private",
                "https://127.0.0.1", "file:///etc/passwd", "https://example.co.za.evil.com", "https://example.co.za\n"):
        assert rr._source_url(url) is None


def test_guide_sources_are_bounded_and_do_not_recycle_a_generic_charge():
    vehicle = rr._vehicle(dict(CAR, body_type="SUV"))
    ops = {"body_spray:rear_bumper": "Respray", "body_repair:front_fender": "Dent and paint",
           "detail_valet": "Valet", "rim_refinish": "Refinish", "brake_pads:brakes": "Pads",
           "body_replace:bonnet": "Replace", "tyre_replace": "Tyre", "checks": "Checks"}
    queries = json.loads(rr._request(vehicle, ops)["input"])["guide_queries"]
    assert set(queries) == set(list(ops)[:4])
    assert "SUV" in queries["detail_valet"] and "DUSTER" not in str(queries)
    assert not rr._guide_queries(dict(vehicle, repairer="APPROVED"), ops)
    row = dict(PRICE, operation="detail_valet", basis="guide", as_of=None)
    def eligible(*rows):
        return rr._evidence(output(*rows), ops, TODAY, queries)
    for key in set(ops) - set(queries):
        assert not eligible(dict(row, operation=key))[key]
    for bad in (dict(row, basis="fitted"), dict(row, basis="from"), dict(row, basis="check"),
                dict(row, as_of=(TODAY - timedelta(days=366)).isoformat()),
                dict(row, as_of=(TODAY + timedelta(days=1)).isoformat())):
        assert not eligible(bad)["detail_valet"]
    repeated = [dict(row, operation=key) for key in list(ops)[:2]]
    assert not any(eligible(*repeated).values())
    assert sum(map(len, eligible(repeated[0], dict(repeated[1], high=4000)).values())) == 2
    now = rr._now()
    candidate = rr._candidate("detail_valet", eligible(row)["detail_valet"], now)
    assert candidate["prices"] == [dict(low=1000, high=3000, guide=True, as_of=None)]
    assert candidate["purge_at"] == now + timedelta(days=7)


def test_private_fields_do_not_enter_queries_or_claims():
    private = dict(CAR, photos=["image"], vin="private", registration="private", name="private", description="private")
    assert rr._vehicle(private) == rr._vehicle(CAR)
    assert rr._vehicle(private)["mileage"] == 30000
    assert not rr._vehicle(dict(CAR, model="WVWZZZ1KZAW000001"))
    assert not rr._vehicle(dict(CAR, model="a@example.com"))
    assert not rr._vehicle(dict(CAR, model="https://example.co.za"))


def test_no_access_without_dealership_or_admin():
    app = FastAPI()
    app.include_router(rr.router)
    app.dependency_overrides[get_current_user] = lambda: USER
    with TestClient(app) as client:
        assert client.get("/admin/recon-research").status_code == 403
        assert client.post("/admin/recon-research/test/review",
                           json={"decision": "approve", "revision": "a" * 32}).status_code == 403
    for actor in (ADMIN, dict(USER, view_all=True), dict(USER, active=False), dict(USER, dealership_id=None)):
        with pytest.raises(HTTPException) as exc:
            asyncio.run(rr.lookup(actor, CAR, OPS, request=True))
        assert exc.value.status_code == 403


def test_development_only(monkeypatch):
    monkeypatch.setattr(rr.config, "APP_STAGE", "production")
    monkeypatch.setenv("OPENAI_INSPECTION_API_KEY", "test-key")
    assert not rr.enabled()
    assert asyncio.run(rr.lookup(USER, CAR, OPS, request=True))["status"] == "unavailable"
    with pytest.raises(HTTPException) as exc:
        asyncio.run(rr.photo_hint(USER, "bonnet", ""))
    assert exc.value.status_code == 503


def test_image_is_explicit_and_sanitised():
    original = io.BytesIO()
    Image.new("RGB", (40, 100)).save(original, format="JPEG", exif=b"Exif\0\0private")
    data = "data:image/jpeg;base64," + base64.b64encode(original.getvalue()).decode()
    cleaned = rr._image(data)
    assert b"private" not in cleaned and Image.open(io.BytesIO(cleaned)).size == (40, 100)
    for bad in ("https://example.co.za/file.jpg", "data:image/jpeg;base64,AAAA", "a" * 1_400_001):
        with pytest.raises((OSError, ValueError)):
            rr._image(bad)


async def setup(monkeypatch, db):
    monkeypatch.setattr(rr, "db", db)
    monkeypatch.setattr(app_db, "db", db)
    monkeypatch.setattr(rr.ai_guard, "db", db)
    monkeypatch.setattr(rr.config, "APP_STAGE", "development")
    monkeypatch.setenv("OPENAI_INSPECTION_API_KEY", "test-key")
    await db.users.insert_many([dict(ADMIN), dict(USER)])
    await db.dealerships.insert_one({"id": "d", "active": True})


@database
def test_concurrent_requests_and_admin_review_are_scoped(monkeypatch):
    async def scenario(db):
        await setup(monkeypatch, db)
        started, release = asyncio.Event(), asyncio.Event()
        calls = []

        async def web(user, dealer, purpose, payload):
            calls.append(payload)
            started.set()
            await release.wait()
            return output(PRICE, REMINDER)
        monkeypatch.setattr(rr, "_provider", web)
        before = await rr.lookup(USER, CAR, OPS)
        assert before == {"status": "available", "rows": [], "checks": []}
        jobs = await asyncio.gather(*(rr.lookup(USER, CAR, OPS, request=True) for _ in range(3)))
        assert all(j["status"] == "pending" for j in jobs)
        await asyncio.wait_for(started.wait(), 2)
        assert len(calls) == 1 and calls[0]["tools"][0]["type"] == "web_search"
        assert "34000" not in calls[0]["input"]
        release.set()
        await asyncio.gather(*rr._background)
        gated = await rr.lookup(USER, CAR, OPS, request=True)
        assert gated == {"status": "review", "checks": [], "rows": []}
        pending = await rr.queue(Response(), 1, 0, ADMIN)
        assert pending["more"] and len(pending["rows"]) == 1
        second = await rr.queue(Response(), 1, 1, ADMIN)
        assert not second["more"] and len(second["rows"]) == 1
        for item in pending["rows"] + second["rows"]:
            assert item["sources"][0]["url"] == SOURCE
            decision = rr.Decision(decision="approve", revision=item["revision"])
            assert (await rr.review(item["id"], decision, ADMIN))["status"] == "approved"
            with pytest.raises(HTTPException) as exc:
                await rr.review(item["id"], decision, ADMIN)
            assert exc.value.status_code == 409
        approved = await rr.lookup(USER, CAR, OPS, request=True)
        assert approved == {"status": "ready", "checks": [rr.CHECKS["belt"]],
                            "rows": [{k: PRICE[k] for k in ("operation", "low", "high", "as_of")}]}
        assert SOURCE not in json.dumps(approved)
        assert (await rr.lookup(dict(USER, dealership_id="other"), CAR, OPS))["rows"] == []
        for k in ("paint", "province", "tyre_size", "parts", "repairer"):
            assert (await rr.lookup(USER, {**CAR, k: "different"}, OPS))["rows"] == []
        assert len(calls) == 1
    run(scenario)


@database
def test_automatic_market_average_needs_distinct_sites_and_respects_rejection(monkeypatch):
    async def scenario(db):
        from routes import recon
        await setup(monkeypatch, db)
        monkeypatch.setattr(recon, "evidence", local)
        calls = []

        async def fetch(user, dealer, purpose, payload):
            calls.append(json.loads(payload["input"]))
            assert "body_spray:bonnet" in calls[-1]["operations"]
            sources = [SOURCE, "https://www.example.co.za/work", "https://alternate.co.za/work"]
            result = output(*(dict(PRICE, operation="body_spray:bonnet", url=url, low=v, high=v)
                              for url, v in zip(sources, [2400, 9999, 3200])), REMINDER)
            result[0]["action"]["sources"] = [{"type": "url", "url": u} for u in sources]
            return result
        monkeypatch.setattr(rr, "_provider", fetch)
        data = recon.Estimate(vehicle={k: v for k, v in CAR.items() if k != "province"},
                              marks=[{"panel": "bonnet", "states": ["Scratches"]}])
        identity = USER, "Gauteng"
        before = await recon.calculate(data, identity)
        assert before["search_required"] and before["lines"][0]["amount"] == 1300 and not calls
        assert (await recon.calculate(data, identity, request=True))["research"] == "pending"
        await asyncio.gather(*rr._background)
        for request in (False, True):
            result = await recon.calculate(data, identity, request=request)
            line, = result["lines"]
            assert line["amount"] == 2800 and line["samples"] == 2 and line["provisional"]
            assert SOURCE not in str(result) and rr.CHECKS["belt"] not in result["checks"]
            assert not result["search_required"]
        data.vehicle.pricing = "local"
        assert (await recon.calculate(data, identity, request=True))["lines"][0]["amount"] == 1300
        data.vehicle.pricing = "market"
        item = next(i for i in (await rr.queue(Response(), 20, 0, ADMIN))["rows"] if i["operation"] != "checks")
        await rr.review(item["id"], rr.Decision(decision="reject", revision=item["revision"]), ADMIN)
        assert (await recon.calculate(data, identity))["lines"][0]["amount"] == 1300
        assert len(calls) == 1

    async def local(*args):
        return [dict(source="dealer", as_of=TODAY.isoformat(), low=1300, high=1300,
                     repairer="independent", operation="body_spray")]
    run(scenario)


@database
def test_guide_cache_preserves_uncertainty_and_review_controls(monkeypatch):
    async def scenario(db):
        await setup(monkeypatch, db)
        calls = []
        ops = {"detail_valet": "Valet"}
        async def web(*args):
            calls.append(1)
            urls = [SOURCE, "https://alternate.co.za/menu", "https://www.example.co.za/valet"]
            result = output(*(dict(PRICE, operation="detail_valet", url=u, low=n, high=n,
                                   basis="guide", as_of=None) for u, n in zip(urls, (900, 1000, 2000))))
            result[0]["action"]["sources"] = [{"type": "url", "url": u} for u in urls]
            return result
        monkeypatch.setattr(rr, "_provider", web)
        await rr.lookup(USER, CAR, ops, request=True)
        await asyncio.gather(*rr._background)
        result = await rr.lookup(USER, CAR, ops, request=True)
        assert len(result["rows"]) == 2 and SOURCE not in str(result)
        assert all(r["guide"] and r["provisional"] and r["as_of"] is None for r in result["rows"])
        item, = (await rr.queue(Response(), 20, 0, ADMIN))["rows"]
        assert item["sources"][0]["guide"]
        await rr.review(item["id"], rr.Decision(decision="reject", revision=item["revision"]), ADMIN)
        assert not (await rr.lookup(USER, CAR, ops, request=True))["rows"] and len(calls) == 1
    run(scenario)


@database
def test_service_cache_works_across_cars_and_only_publishes_after_review(monkeypatch):
    async def scenario(db):
        await setup(monkeypatch, db)
        car = dict(CAR, body_type="SUV")
        other = dict(car, make="Ford", model="Kuga", mileage=118000, year=2019)
        peer = dict(USER, dealership_id="peer")
        ops = {"body_spray:bonnet": "Respray bonnet"}
        calls = []
        async def web(*args):
            calls.append(1)
            urls = [SOURCE, "https://alternate.co.za/menu"]
            result = output(*(dict(PRICE, operation="body_spray:bonnet", url=url) for url in urls), REMINDER)
            result[0]["action"]["sources"] = [{"type": "url", "url": u} for u in urls]
            return result
        monkeypatch.setattr(rr, "_provider", web)
        await rr.lookup(USER, car, ops, request=True)
        await asyncio.gather(*rr._background)
        result = await rr.lookup(USER, other, ops, request=True)
        assert len(result["rows"]) == 2 and not result["checks"] and len(calls) == 1
        assert not (await rr.lookup(peer, other, ops))["rows"]
        queue = (await rr.queue(Response(), 20, 0, ADMIN))["rows"]
        item = next(r for r in queue if r["operation"] != "checks")
        await rr.review(item["id"], rr.Decision(decision="approve", revision=item["revision"]), ADMIN)
        shared = await rr.lookup(peer, other, ops)
        assert shared["status"] == "ready" and len(shared["rows"]) == 2 and not shared["checks"]
        saved = await db.recon_research.find_one({"kind": "published"})
        assert not {"vehicle", "sources", "dealership_id", "allowance", "reviewed_by"}.intersection(saved)
        for attr, value in (("paint", "pearl"), ("province", "Free State"), ("repairer", "approved"),
                            ("body_type", "Sedan"), ("warranty", "active")):
            assert not (await rr.lookup(peer, {**other, attr: value}, ops))["rows"]
        assert not rr._public_ids(rr._vehicle(car), {"brake_pads:brakes": "Pads", "body_replace:bonnet": "Bonnet"})
        assert len(calls) == 1
    run(scenario)


@database
def test_indicative_allowance_is_not_a_quote_or_a_second_search(monkeypatch):
    async def scenario(db):
        from routes import recon
        await setup(monkeypatch, db)
        calls = []
        local = []
        async def evidence(*args):
            return local
        async def web(user, dealer, purpose, payload):
            calls.append(payload)
            assert "allowances" in payload["text"]["format"]["schema"]["properties"]
            result = output()
            offered = [dict(operation=key, low=700, high=1100) for key in
                       ("rim_refinish", "brake_pads:brakes", "checks", "body_replace:bonnet")]
            result[1]["content"][0]["text"] = json.dumps({"rows": [], "allowances": offered})
            return result
        monkeypatch.setattr(recon, "evidence", evidence)
        monkeypatch.setattr(rr, "_provider", web)
        req = recon.Estimate(vehicle=dict(make="Renault", model="Duster", body_type="SUV"),
                             marks=[dict(panel="left_front_rim", states=["Kerb rash"]),
                                    dict(panel="brakes", states=["Worn pads"])])
        who = USER, "Western Cape"
        assert all(line["search_pending"] for line in (await recon.calculate(req, who))["lines"])
        await recon.calculate(req, who, request=True)
        await asyncio.gather(*rr._background)
        rim, pads = (await recon.calculate(req, who, request=True))["lines"]
        assert rim["indicative"] and rim["amount"] == 900 and rim["samples"] == 0 and rim["as_of"] is None
        assert not rim["search_pending"] and not rim.get("market") and pads["amount"] is None
        assert not (await rr.queue(Response(), 20, 0, ADMIN))["rows"]
        local.append(dict(source="dealer", operation="rim_refinish", repairer="independent",
                          low=800, high=800, as_of=TODAY.isoformat()))
        assert (await recon.calculate(req, who))["lines"][0]["amount"] == 800
        assert len(calls) == 1
    run(scenario)


@database
def test_large_batch_needs_explicit_follow_up_and_failure_cools_down(monkeypatch):
    async def scenario(db):
        await setup(monkeypatch, db)
        operations = {f"repair_{i}": f"Repair {i}" for i in range(10)}
        calls = []
        release = asyncio.Event()

        async def fetch(user, dealer, purpose, payload):
            calls.append(json.loads(payload["input"])["operations"])
            await release.wait()
            if len(calls) > 1:
                raise rr.AiUnavailable("mock")
            return output()
        monkeypatch.setattr(rr, "_provider", fetch)
        for _ in range(2):
            assert (await rr.lookup(USER, CAR, operations, request=True))["status"] == "pending"
        release.set()
        await asyncio.gather(*rr._background)
        assert (await rr.lookup(USER, CAR, operations))["status"] == "available"
        assert len(calls) == 1 and len(calls[0]) == rr.MAX_OPERATIONS
        await rr.lookup(USER, CAR, operations, request=True)
        await asyncio.gather(*rr._background)
        assert (await rr.lookup(USER, CAR, operations, request=True))["status"] == "unavailable"
        assert len(calls) == 2 and not set(calls[0]).intersection(calls[1])
    run(scenario)


@database
def test_negative_result_expires_and_rejection_does_not_auto_retry(monkeypatch):
    async def scenario(db):
        await setup(monkeypatch, db)
        calls = []
        now = rr._now()
        monkeypatch.setattr(rr, "_now", lambda: now)

        async def lookup(*args):
            calls.append(1)
            return output() if len(calls) == 1 else output(REMINDER)
        monkeypatch.setattr(rr, "_provider", lookup)
        await rr.lookup(USER, CAR, {}, request=True)
        await asyncio.gather(*rr._background)
        assert (await rr.lookup(USER, CAR, {}, request=True))["status"] == "empty"
        assert len(calls) == 1
        now += rr.NEGATIVE + timedelta(seconds=1)
        assert (await rr.lookup(USER, CAR, {}))["status"] == "available"
        assert len(calls) == 1
        await rr.lookup(USER, CAR, {}, request=True)
        await asyncio.gather(*rr._background)
        item, = (await rr.queue(Response(), 20, 0, ADMIN))["rows"]
        await rr.review(item["id"], rr.Decision(decision="reject", revision=item["revision"]), ADMIN)
        assert (await rr.lookup(USER, CAR, {}, request=True)) == {"status": "empty", "checks": [], "rows": []}
        assert len(calls) == 2
    run(scenario)


@database
def test_photo_separate_cached_no_image_in_store(monkeypatch):
    async def scenario(db):
        await setup(monkeypatch, db)
        seen = []

        async def photo(user, dealer, purpose, payload):
            seen.append(payload)
            assert purpose == "recon_photo" and "tools" not in payload
            return [{"type": "message", "role": "assistant",
                     "content": [{"type": "output_text", "text": '{"hint":"dent"}'}]}]
        monkeypatch.setattr(rr, "_provider", photo)
        raw = io.BytesIO()
        Image.new("RGB", (100, 200)).save(raw, format="JPEG")
        uri = "data:image/jpeg;base64," + base64.b64encode(raw.getvalue()).decode()
        for _ in (1, 2):
            assert await rr.photo_hint(USER, "bonnet", uri) == rr.HINTS["dent"]
        assert len(seen) == 1
        saved = await db.recon_research.find_one({"status": "photo"}, {"_id": 0})
        assert saved["hint"] == "dent" and "base64" not in json.dumps(saved, default=str)
    run(scenario)


@database
def test_request_quota_and_normalised_token_usage(monkeypatch):
    async def scenario(db):
        await setup(monkeypatch, db)
        used = []

        def post(request):
            assert str(request.url) == "https://api.openai.com/v1/responses" and not json.loads(request.content)["store"]
            return httpx.Response(200, json={
                "status": "completed", "output": output(), "usage": {"input_tokens": 19, "output_tokens": 7,
                                                                  "input_tokens_details": {"cached_tokens": 5}}})
        client = httpx.AsyncClient(transport=httpx.MockTransport(post))
        monkeypatch.setattr(httpx, "AsyncClient", lambda **kwargs: client)
        monkeypatch.setattr(rr.tokens, "observe", lambda usage, _: used.append(usage))
        monkeypatch.setattr(rr.ai_guard, "_breaker", {})
        await rr._provider("a", "d", "recon_research", rr._request(CAR, OPS))
        assert used == [{"prompt_tokens": 19, "completion_tokens": 7,
                         "prompt_tokens_details": {"cached_tokens": 5}, "web_search_calls": 1}]
        assert await db.ai_usage.count_documents({}) == 3
    run(scenario)
