"""Recon evidence and explicit image guidance (#1414). No network or provider credentials."""
import asyncio
import io
import json
from datetime import timedelta

import httpx
import pytest
from fastapi import FastAPI, HTTPException, Response
from fastapi.testclient import TestClient
from PIL import Image

from conftest import use_test_db
from core.auth import get_current_user
from core.running_costs import store as _costs  # noqa: F401  loaded here: first loaded inside setup(), it keeps that test's db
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


def test_a_page_counts_however_the_search_wrote_its_address():
    """#1568: every price was dropped unless the tag on its page was exactly utm_source=chatgpt.com."""
    for written in (SOURCE, SOURCE + "/", SOURCE + "?utm_source=openai", SOURCE + "/?utm_source=chatgpt.com",
                    SOURCE + "?utm_source=openai&utm_medium=web", SOURCE + "#:~:text=R%201%20200,per%20panel"):
        assert rr._source_url(written) == SOURCE, written
        # In the search's own list, and in the answer.
        listed = output(PRICE)
        listed[0]["action"]["sources"][0]["url"] = written
        for answer in (listed, output(dict(PRICE, url=written))):
            assert [s["url"] for s in rr._evidence(answer, OPS, TODAY)["body_spray"]] == [SOURCE], written
    # A page it opened itself is named by the action, with no list of sources.
    opened = output(PRICE)
    for kind in ("open_page", "find_in_page"):
        opened[0]["action"] = {"type": kind, "url": SOURCE + "?utm_source=openai"}
        assert rr._evidence(opened, OPS, TODAY)["body_spray"]
    opened[0]["status"] = "failed"
    assert not rr._evidence(opened, OPS, TODAY)["body_spray"]
    for other in ("?id=7", "?utm_source=openai&token=private", "?token=private&utm_source=openai", "?utm_source=a b"):
        assert rr._source_url(SOURCE + other) is None
    assert rr._vehicle({"make": "Volkswagen", "model": "Up! 1.0", "derivative": "Move Up! 5-Door"})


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
        asyncio.run(rr.photo_hint(USER, "bonnet", b""))
    assert exc.value.status_code == 503


def test_image_is_explicit_and_sanitised():
    original = io.BytesIO()
    Image.new("RGB", (40, 100)).save(original, format="JPEG", exif=b"Exif\0\0private")
    cleaned = rr._image(original.getvalue())
    assert b"private" not in cleaned and Image.open(io.BytesIO(cleaned)).size == (40, 100)
    other = io.BytesIO()
    Image.new("RGB", (2, 3)).save(other, format="PNG")
    for bad in (b"https://example.co.za/file.jpg", b"data:image/jpeg;base64,AAAA", other.getvalue(),
                original.getvalue().ljust(rr.PHOTO_MAX_BYTES + 1)):
        with pytest.raises((OSError, ValueError)):
            rr._image(bad)


def test_photo_requires_a_dealer_and_a_bounded_binary_body(monkeypatch):
    from routes import recon
    app = FastAPI()
    app.include_router(recon.router)
    app.dependency_overrides[get_current_user] = lambda: ADMIN
    path = "/recon/photo?panel=bonnet"
    jpeg = {"Content-Type": "image/jpeg"}
    monkeypatch.setattr(rr, "enabled", lambda: True)
    with TestClient(app) as client:
        assert client.post(path, headers=jpeg, content=b"").status_code == 403
        app.dependency_overrides[recon.dealer] = lambda: (USER, "Gauteng")
        assert client.post(path, json={"image": "private"}).status_code == 415
        assert client.post("/recon/photo?panel=invalid", headers=jpeg, content=b"x").status_code == 422
        assert client.post(path, headers=jpeg, content=b"invalid").status_code == 422
        chunks = iter([b"x" * rr.PHOTO_MAX_BYTES, b"x"])
        assert client.post(path, headers=jpeg, content=chunks).status_code == 413


async def setup(monkeypatch, db):
    use_test_db(monkeypatch, db)  # every module: one first loaded here would keep this database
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
        for k in ("paint", "province", "repairer"):
            assert (await rr.lookup(USER, {**CAR, k: "different"}, OPS))["rows"] == []
        corrected = dict(CAR, tyre_size="205/55 R16", parts="alternative", mileage=52000, service="expired")
        reused = await rr.lookup(USER, corrected, OPS, request=True)
        assert reused["rows"] == approved["rows"] and not reused["checks"]
        assert len(calls) == 1
    run(scenario)


def as_first_released(row):
    """Whether a stored answer has the identity it had before #1568, so what was decided then is still found."""
    where = row.get("publish_id") or rr._specification(row["vehicle"], row["operation"])
    return row["id"] == rr._digest("v3", row["dealership_id"], where, row["operation"], row["label"])


@database
@pytest.mark.parametrize("status, searches", [("rejected", 0), ("approved", 0), ("review", 0), ("pending", 0), ("empty", 1)])
def test_only_an_old_empty_result_is_looked_up_again(monkeypatch, status, searches):
    """#1568 reads results differently. What was found, decided or claimed before it stands."""
    async def scenario(db):
        await setup(monkeypatch, db)
        calls = []

        async def nothing(user, dealer, purpose, payload):
            calls.append(payload)
            return output()
        monkeypatch.setattr(rr, "_provider", nothing)

        async def research():
            for _ in range(2):
                await rr.lookup(USER, CAR, OPS, request=True)
                await asyncio.gather(*rr._background)
        await research()
        assert len(calls) == 1  # an empty answer of this version is kept
        row = await db.recon_research.find_one({"operation": "body_spray"})
        assert row["status"] == "empty" and as_first_released(row)
        stored = {k: v for k, v in row.items() if k not in ("_id", "reader")}  # as the release before stored it
        await db.recon_research.delete_many({})
        await db.recon_research.insert_one({**stored, "status": status, "prices": []})
        calls.clear()
        await research()
        assert len(calls) == searches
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
        for request in (False, True):
            assert (await recon.calculate(data, identity, request=request))["lines"][0]["amount"] == 1300
        assert len(calls) == 1
        assert as_first_released(await db.recon_research.find_one({"id": item["id"]}))

    async def local(*args):
        return [dict(source="invoice", make=CAR["make"], model=CAR["model"], panel="bonnet",
                     as_of=TODAY.isoformat(), low=1300, high=1300,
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
def test_a_withdrawn_decision_stops_being_used_at_once_and_looks_nothing_up(monkeypatch):
    """#1614: a wrong approval goes back to the queue, its shared copy goes, and no price of it is shown meanwhile. A
    wrong rejection goes back to the queue. No search is bought for either."""
    async def scenario(db):
        await setup(monkeypatch, db)
        car, peer = dict(CAR, body_type="SUV"), dict(USER, dealership_id="peer")
        ops, calls = {"body_spray:bonnet": "Respray bonnet"}, []

        async def web(*args):
            calls.append(1)
            urls = [SOURCE, "https://alternate.co.za/menu"]
            result = output(*(dict(PRICE, operation="body_spray:bonnet", url=url) for url in urls))
            result[0]["action"]["sources"] = [{"type": "url", "url": u} for u in urls]
            return result
        monkeypatch.setattr(rr, "_provider", web)
        await rr.lookup(USER, car, ops, request=True)
        await asyncio.gather(*rr._background)
        listed = await rr.queue(Response(), 20, 0, ADMIN)
        item, = listed["rows"]
        assert listed["decided"] == [] and len((await rr.lookup(USER, car, ops))["rows"]) == 2  # provisional before review
        say = {d: rr.Decision(decision=d, revision=item["revision"]) for d in ("approve", "reject")}

        async def shown(decision, **other):
            """What the Withdraw of the decision now listed sends."""
            decided = (await rr.queue(Response(), 20, 0, ADMIN))["decided"]
            return rr.Withdrawal(**{"decision": decision, "revision": item["revision"], "reviewed_at": decided[0]["reviewed_at"], **other})

        await rr.review(item["id"], say["approve"], ADMIN)
        assert (await rr.lookup(peer, car, ops))["rows"]
        listed = await rr.queue(Response(), 20, 0, ADMIN)
        assert not listed["rows"] and [(d["id"], d["status"]) for d in listed["decided"]] == [(item["id"], "approved")]
        assert not {"dealership_id", "sources", "reviewed_by"} & set(listed["decided"][0])
        for bad in (await shown("reject"), await shown("approve", revision="a" * 32)):  # not the decision that stands
            with pytest.raises(HTTPException) as exc:
                await rr.withdraw(item["id"], bad, ADMIN)
            assert exc.value.status_code == 409
        old_dialog = await shown("approve")
        assert (await rr.withdraw(item["id"], old_dialog, ADMIN)) == {"status": "review"}
        assert await db.recon_research.find_one({"kind": "published"}) is None
        assert not (await rr.lookup(peer, car, ops))["rows"]
        for request in (False, True):
            again = await rr.lookup(USER, car, ops, request=request)
            assert again["status"] == "review" and again["rows"] == []  # not even provisionally
        listed = await rr.queue(Response(), 20, 0, ADMIN)
        assert listed["decided"] == [] and listed["rows"] == [item]
        with pytest.raises(HTTPException):
            await rr.withdraw(item["id"], old_dialog, ADMIN)

        await rr.review(item["id"], say["reject"], ADMIN)
        await rr.withdraw(item["id"], await shown("reject"), ADMIN)
        assert [r["id"] for r in (await rr.queue(Response(), 20, 0, ADMIN))["rows"]] == [item["id"]]

        # Approved again: the dialog still open from the first approval can't take back the second.
        await rr.review(item["id"], say["approve"], ADMIN)
        with pytest.raises(HTTPException) as exc:
            await rr.withdraw(item["id"], old_dialog, ADMIN)
        assert exc.value.status_code == 409 and (await rr.lookup(peer, car, ops))["rows"]
        # Another dealership's approval at the very same prices has replaced the shared copy, with a later expiry: it stays.
        row = await db.recon_research.find_one({"id": item["id"]}, {"_id": 0})
        later = (rr._now() + rr.timedelta(days=60)).isoformat()
        await db.recon_research.insert_one({**row, "id": "twin", "dealership_id": "third", "status": "review", "expires_at": later})
        await rr.review("twin", say["approve"], ADMIN)
        mine = (await db.recon_research.find_one({"id": item["id"]}))["reviewed_at"]
        await rr.withdraw(item["id"], await shown("approve", reviewed_at=mine), ADMIN)
        copy = await db.recon_research.find_one({"kind": "published"})
        assert copy["prices"] == row["prices"] and copy["expires_at"] == later and (await rr.lookup(peer, car, ops))["rows"]
        # And its own withdrawal takes it away.
        await rr.withdraw("twin", await shown("approve"), ADMIN)
        assert await db.recon_research.find_one({"kind": "published"}) is None
        assert len(calls) == 1 and not rr._background
        assert await db.audit_events.count_documents({"event": "recon.research.withdrawn"}) == 4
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
        assert rim["confidence"] == "Very low"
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
        from routes import recon
        app = FastAPI()
        app.include_router(recon.router)
        app.dependency_overrides[recon.dealer] = lambda: (USER, "Gauteng")
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://local") as client:
            for _ in (1, 2):
                reply = await client.post("/recon/photo?panel=bonnet", headers={"Content-Type": "image/jpeg"},
                                          content=raw.getvalue())
                assert reply.json() == {"hint": rr.HINTS["dent"]}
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
        for row in await db.ai_usage.find({}, {"id": 1}).to_list(3):
            assert row["id"].startswith("recon_research:")
        # Exhaust a single hourly research slot without charging the photo budget.
        monkeypatch.setitem(rr.ai_guard.INSPECTION_LIMITS, "recon_research", (1, 1, 1))
        await rr.ai_guard._reserve("a", "d", 42, "recon_research")
        with pytest.raises(rr.AiUnavailable, match="hourly"):
            await rr.ai_guard._reserve("a", "d", 42, "recon_research")
        await rr.ai_guard._reserve("a", "d", 42, "inspection_api")
    run(scenario)


@database
def test_two_slow_searches_leave_live_inspection_slots_available(monkeypatch):
    async def scenario(db):
        await setup(monkeypatch, db)
        guard = rr.ai_guard
        monkeypatch.setattr(guard, "_breaker", {})
        started, release = asyncio.Event(), asyncio.Event()
        calls = []

        async def slow(request):
            calls.append(request)
            if len(calls) == 2:
                started.set()
            await release.wait()
            return httpx.Response(200, json={"status": "completed", "output": output()})

        client = httpx.AsyncClient
        monkeypatch.setattr(httpx, "AsyncClient", lambda **kwargs: client(transport=httpx.MockTransport(slow)))
        jobs = [asyncio.create_task(rr._provider("a", "d", "recon_research", {})) for _ in range(2)]
        try:
            await asyncio.wait_for(started.wait(), 3)
            with pytest.raises(rr.AiUnavailable, match="too many"):
                async with guard.admitted("recon_research", "a", "d"):
                    pytest.fail("A third search was admitted")
            # Two searches and two short requests fill the shared pool. Voice
            # uses its own reservation and must leave that pool at capacity.
            async with guard.admitted("inspection_api", "a", "d"), guard.admitted("openai_api", "a", "d"):
                async with guard.admitted("inspection_voice", "a", "d"):
                    assert guard._in_flight == guard.MAX_IN_FLIGHT
                    with pytest.raises(rr.AiUnavailable, match="too many"):
                        async with guard.admitted("openai_api", "a", "d"):
                            pytest.fail("Global cap exceeded")
        finally:
            release.set()
            await asyncio.gather(*jobs)
        assert guard._in_flight == 0
    run(scenario)


@database
def test_search_failures_only_pause_searches(monkeypatch):
    async def scenario(db):
        await setup(monkeypatch, db)
        guard = rr.ai_guard
        monkeypatch.setattr(guard, "_breaker", {})

        def post(request):
            if "tools" in json.loads(request.content):
                raise httpx.ReadTimeout("search timed out")
            return httpx.Response(200, json={"status": "completed", "output": output()})

        client = httpx.AsyncClient
        monkeypatch.setattr(httpx, "AsyncClient", lambda **kwargs: client(transport=httpx.MockTransport(post)))
        for _ in range(guard.BREAK_AFTER):
            with pytest.raises(rr.AiUnavailable, match="Request unavailable"):
                await rr._provider("a", "d", "recon_research", rr._request(CAR, OPS))
        await rr._provider("a", "d", "recon_photo", {})
        async with guard.admitted("inspection_api", "a", "d"):
            pass
        with pytest.raises(rr.AiUnavailable, match="paused"):
            await rr._provider("a", "d", "recon_research", {})
    run(scenario)


def test_only_send_and_key_attributes_used_by_the_search():
    vehicle = rr._vehicle(dict(CAR, warranty="expired", service="active", tyre_size="205/55 r16 91V"))
    assert vehicle["tyre_size"] == "205/55R1691V"
    assert rr.tyre_size("205 / 55 R16") == rr.tyre_size("205/55r16") == "205/55R16"
    for partial in ("205", "205/55", "205/55R", "205/55R1", "205/55R16 please", "private"):
        assert rr.tyre_size(partial) is None
    price = rr._specification(vehicle, "body_replace:bonnet")
    assert {"make", "model", "year", "derivative", "paint", "parts", "repairer", "province"} == set(price)
    assert set(rr._specification(vehicle, "checks")) == {"make", "model", "year", "derivative", "mileage"}
    body = json.loads(rr._request(vehicle, {"body_spray:bonnet": "Spray", "brake_discs:brakes": "Discs"})["input"])
    assert body["vehicle"] == price
    assert "paint" not in rr._specification(vehicle, "brake_discs:brakes")
    assert "tyre_size" in rr._specification(vehicle, "rim_replace:left_front_rim")


@database
def test_research_coalesces_unrelated_edits_and_reprices_only_affected_operations(monkeypatch):
    async def scenario(db):
        await setup(monkeypatch, db)
        calls = []
        release = asyncio.Event()

        async def web(user, dealer, purpose, payload):
            calls.append(json.loads(payload["input"]))
            await release.wait()
            return output()

        monkeypatch.setattr(rr, "_provider", web)
        tyre = {"tyre_replace": "Replace tyre"}
        for size in ("205", "205/55", "205/55R1"):
            assert (await rr.lookup(USER, dict(CAR, tyre_size=size), tyre, request=True))["status"] == "empty"
        assert not calls and await db.recon_research.count_documents({}) == 0

        ops = {**tyre, "brake_pads:brakes": "Pads", "body_spray:bonnet": "Spray"}
        car = dict(CAR, tyre_size="205/55 R16", repairer="approved", body_type="SUV")
        corrected = dict(car, tyre_size="205/55r16", service="active", mileage=38000)
        claim = await rr.lookup(USER, car, ops, request=True)
        try:
            ids = set(claim["pending_ids"])
            assert len(ids) == 4
            assert set((await rr.lookup(USER, corrected, ops))["pending_ids"]) == ids
            assert set((await rr.lookup(USER, corrected, ops, request=True))["pending_ids"]) == ids
            assert ids == {row["id"] async for row in db.recon_research.find({"status": "pending"})}
        finally:
            release.set()
            await asyncio.gather(*rr._background)
        assert len(calls) == 1
        assert "pending_ids" not in await rr.lookup(USER, corrected, ops, request=True)
        corrected.update(mileage=55000, maintenance="expired")
        await rr.lookup(USER, corrected, ops, request=True)
        await asyncio.gather(*rr._background)
        assert len(calls) == 1

        for change, expected in [
            ({"tyre_size": "205/55R17"}, {"tyre_replace", "checks"}),
            ({"paint": "pearl"}, {"body_spray:bonnet"}),
            ({"parts": "alternative"}, {"tyre_replace", "brake_pads:brakes"}),
        ]:
            corrected.update(change)
            result = await rr.lookup(USER, corrected, ops, request=True)
            await asyncio.gather(*rr._background)
            assert len(result["pending_ids"]) == len(expected)
            assert set(calls[-1]["operations"]) == expected
        assert len(calls) == 4
    run(scenario)
