"""Offline admission tests. Keep capacity for other routes during local market reads."""
import asyncio
import json

import httpx
import pytest
from fastapi import FastAPI
from starlette.requests import Request

from core import request_admission
from core.request_admission import admit
from services.live_listings import local_wait_limit

MARKET = "/api/live-listings"


def request(path, method="GET", query=b""):
    return Request({"type": "http", "method": method, "path": path, "query_string": query, "headers": []})


@pytest.mark.parametrize("duplicate", [False, True])
def test_200_market_requests_leave_room_for_sign_in_and_cover(duplicate):
    async def burst():
        gates = {}
        entered = 0
        release = asyncio.Event()

        async def slow_market(req):
            nonlocal entered
            entered += 1
            await release.wait()
            return 200

        async def fast(req):
            return 200

        tasks = []
        for i in range(200):
            query = b"model=same" if duplicate else f"model={i}".encode()
            req = request(MARKET if i % 2 else MARKET + "/", query=query)
            tasks.append(asyncio.create_task(admit(req, slow_market, gates, 200, 5)))
        await asyncio.sleep(0)  # all 200 have tried admission and the first wave is held open
        try:
            assert entered == local_wait_limit(200) == 50
            for path, method in (("/api/auth/login", "POST"), ("/api/cover/submissions", "GET"),
                                 ("/api/cover", "POST")):
                assert await admit(request(path, method), fast, gates, 200, 0.1) == 200
            assert entered == 50
        finally:
            release.set()
            results = await asyncio.gather(*tasks)
        assert results == [200] * 200  # short waits can still finish normally

    asyncio.run(burst())


def test_200_quick_http_responses_drain_while_login_runs():
    async def burst():
        app = FastAPI()
        gates = {}
        started = asyncio.Event()
        active = peak = completed = 0

        @app.middleware("http")
        async def admission(req, call_next):
            return await admit(req, call_next, gates, 200, 5)

        @app.get(MARKET)
        @app.get(MARKET + "/")
        async def market():
            nonlocal active, peak, completed
            active += 1
            peak = max(peak, active)
            started.set()
            await asyncio.sleep(0)  # quick cache hit or handoff to a worker
            active -= 1
            completed += 1
            return {"ok": True}

        @app.post("/api/auth/login")
        async def login():
            return {"completed": completed}

        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as api:
            tasks = [asyncio.create_task(api.get(MARKET if i % 2 else MARKET + "/")) for i in range(200)]
            await asyncio.wait_for(started.wait(), 2)
            response = await api.post("/api/auth/login")
            results = await asyncio.gather(*tasks)
        assert response.status_code == 200 and response.json()["completed"] < 200
        assert completed == 200 and all(result.status_code == 200 for result in results)
        assert 0 < peak <= 50

    asyncio.run(burst())


def test_full_api_timeout_and_cancellation_return_the_market_slot():
    async def scenario():
        gates = {}
        release = asyncio.Event()

        async def slow(req):
            await release.wait()
            return 200

        async def fast(req):
            return 200

        # Four other requests hold all API slots. A local search acquires its own
        # slot first, then times out on API admission before any handler can run.
        held = [asyncio.create_task(admit(request("/api/history"), slow, gates, 4, 1)) for _ in range(4)]
        await asyncio.sleep(0)
        try:
            refused = await admit(request(MARKET), fast, gates, 4, 0.01)
            assert refused.status_code == 503 and refused.headers["Retry-After"] == "5"
            assert json.loads(refused.body)["code"] == "NOT_ADMITTED"
            for path in ("/api/operations/live", "/api/operations/ready"):
                assert await admit(request(path), fast, gates, 4, 0.01) == 200
            waiting = asyncio.create_task(admit(request(MARKET), fast, gates, 4, 1))
            await asyncio.sleep(0)
            waiting.cancel()
            with pytest.raises(asyncio.CancelledError):
                await waiting
        finally:
            release.set()
            await asyncio.gather(*held)
        assert await admit(request(MARKET), fast, gates, 4, 0.1) == 200

    asyncio.run(scenario())


def test_only_admission_timeouts_are_safe_to_replay():
    async def scenario():
        gates = {}

        async def failed(req):
            raise TimeoutError("handler ran")

        # A handler timeout must propagate, and neither gate may leak its slot.
        for _ in range(2):
            with pytest.raises(TimeoutError, match="handler ran"):
                await admit(request(MARKET), failed, gates, 1, 0.1)

    asyncio.run(scenario())


def test_the_hostings_own_checks_are_not_the_first_real_request(monkeypatch):
    """#1499: the server being replaced gets requests until this one does, and the readiness checks come before that."""
    async def scenario():
        async def answer(_request):
            return "answered"
        gates = {}
        for path in ("/api/operations/ready", "/api/operations/live", "/"):
            await admit(request(path), answer, gates, 5, 1)
        assert request_admission.first_request_at is None
        await admit(request("/api/auth/me"), answer, gates, 5, 1)
        first = request_admission.first_request_at
        await admit(request("/api/submissions", "POST"), answer, gates, 5, 1)
        assert first is not None and request_admission.first_request_at == first
    monkeypatch.setattr(request_admission, "first_request_at", None)
    asyncio.run(scenario())
