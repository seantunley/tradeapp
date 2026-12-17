"""Kredo sign-in goes to the same host as the data calls, as Kredo's integration documents specify. A token from the
old separate identity host was refused by every product with 403 "explicit deny" (CarTrust, TU values, VIN history)."""
import asyncio
import json

import httpx

from services.kredo_client import KredoClient


def test_sign_in_and_data_calls_use_the_same_host(monkeypatch):
    monkeypatch.setenv("KREDO_IDENTITY_BASE_URL", "https://api.identity.kredo.co.za")   # a stale setting is ignored
    seen = []

    def handler(req: httpx.Request) -> httpx.Response:
        seen.append((req.url.host, req.url.path, req.headers.get("authorizationToken")))
        if req.url.path == "/private/client/user/auth":
            assert json.loads(req.content) == {"username": "u", "password": "p"}
            return httpx.Response(200, json={"status": "success", "authorizationToken": "tok-1", "clientId": 1})
        return httpx.Response(200, json={"status": 200, "data": ["TOYOTA"]})

    async def go():
        k = KredoClient(base_url="https://api.kredo.co.za", api_key="k", username="u", password="p")
        await k._http.aclose()
        k._http = httpx.AsyncClient(base_url=k.base_url, transport=httpx.MockTransport(handler))
        try:
            return await k.makes()
        finally:
            await k.aclose()

    assert asyncio.run(go())["data"] == ["TOYOTA"]
    assert seen == [("api.kredo.co.za", "/private/client/user/auth", None),
                    ("api.kredo.co.za", "/public/vehicle_value/valuation/makes", "tok-1")]


def test_catalogue_shares_only_identical_unfinished_reads():
    async def go():
        client = KredoClient(base_url="https://example.invalid", api_key="k", username="u", password="p")
        calls = []
        started, finish = asyncio.Event(), asyncio.Event()

        async def post(path, body):
            calls.append((path, body["vehicle"]["make"]))
            started.set()
            await finish.wait()
            return {"data": [body["vehicle"]["make"]]}

        client._post = post
        try:
            first = asyncio.create_task(client.models("A"))
            await asyncio.wait_for(started.wait(), 1)
            same = asyncio.create_task(client.models("A"))
            other = asyncio.create_task(client.models("B"))
            await asyncio.sleep(0)
            first.cancel()
            await asyncio.gather(first, return_exceptions=True)
            finish.set()
            assert await same == {"data": ["A"]}
            assert await other == {"data": ["B"]}
            assert not client._catalogue_reads
            assert await client.models("A") == {"data": ["A"]}
            assert [make for _, make in calls] == ["A", "B", "A"]
        finally:
            finish.set()
            await client.aclose()

    asyncio.run(go())
