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
