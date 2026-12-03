"""#211 step 7 / #238: Get cover's scan link. One disc per link (atomic waiting -> scanned, owner, dealership and
expiry in the predicate), bound to the dealership it was asked for, consumed after the desktop reads it, deleted at
expiry, redacted from the audit trail; SMS rate-limited, and a failed SMS never turns into a 500."""
import asyncio
from datetime import datetime, timedelta, timezone

import httpx
import pytest

from test_api_core import URL, auth, run

pytestmark = pytest.mark.skipif(not URL, reason="DATABASE_URL not set (run via `npm run test:backend`)")
VIN = "AHTKB3CD702614573"


def _past(**kw) -> str:
    return (datetime.now(timezone.utc) - timedelta(**kw)).isoformat()


async def _phone(db):
    await db.users.update_one({"id": "ua"}, {"$set": {"dealer_info": {"first_name": "A", "last_name": "B", "phone": "082 555 0142"}}})


def test_scan_link_flow_and_consume(monkeypatch):
    monkeypatch.delenv("BULKSMS_TOKEN_ID", raising=False)
    monkeypatch.delenv("APP_BASE_URL", raising=False)

    async def scenario(api, tokens, db):
        await _phone(db)
        a = auth(tokens["a"])
        made = (await api.post("/api/scan-links", headers=a)).json()
        url = f"/api/scan-links/{made['id']}"
        before = (await api.get(url, headers=a)).json()
        other = [(await api.get(url, headers=auth(tokens["b"]))).status_code,
                 (await api.post(url + "/disc", headers=auth(tokens["b"]), json={"vin": VIN})).status_code,
                 (await api.delete(url, headers=auth(tokens["b"]))).status_code]
        empty = (await api.post(url + "/disc", headers=a, json={"make": "VW"})).status_code
        posted = (await api.post(url + "/disc", headers=a, json={"vin": VIN, "license_number": "CA 482-913", "evil": "x"})).status_code
        after = (await api.get(url, headers=a)).json()
        consumed = (await api.delete(url, headers=a)).status_code
        gone = (await api.get(url, headers=a)).json()
        again = (await api.post(url + "/disc", headers=a, json={"vin": VIN})).status_code
        row = await db.scan_links.find_one({"id": made["id"]}, {"_id": 0})
        return made, before, other, empty, posted, after, consumed, gone, again, row

    made, before, other, empty, posted, after, consumed, gone, again, row = run(monkeypatch, scenario)
    assert made["sent"] is False and made["to"] == "082 ••• 0142" and made["url"] == f"/scan?link={made['id']}"
    assert before == {"status": "waiting", "disc": None}
    assert other == [404, 404, 404]
    assert empty == 422  # no VIN and no registration: nothing usable, the phone scans again
    assert posted == 200
    assert after == {"status": "scanned", "disc": {"vin": VIN, "license_number": "CA 482-913"}}
    assert consumed == 200 and gone == {"status": "consumed", "disc": None} and row["disc"] is None
    assert again == 410  # single use: a consumed link takes no further disc


def test_parallel_posts_one_wins_and_expiry(monkeypatch):
    monkeypatch.delenv("BULKSMS_TOKEN_ID", raising=False)

    async def scenario(api, tokens, db):
        a = auth(tokens["a"])
        lid = (await api.post("/api/scan-links", headers=a)).json()["id"]
        codes = [r.status_code for r in await asyncio.gather(*[
            api.post(f"/api/scan-links/{lid}/disc", headers=a, json={"vin": f"VIN{i:014d}"}) for i in range(6)])]
        kept = (await api.get(f"/api/scan-links/{lid}", headers=a)).json()["disc"]["vin"]
        # A second link (after the cooldown) left to expire: refused on read and on post, and purged by the TTL.
        await db.scan_links.update_many({}, {"$set": {"created_at": _past(minutes=5)}})
        old = (await api.post("/api/scan-links", headers=a)).json()["id"]
        await db.scan_links.update_one({"id": old}, {"$set": {"expires_at": _past(seconds=1)}})
        expired = [(await api.get(f"/api/scan-links/{old}", headers=a)).status_code,
                   (await api.post(f"/api/scan-links/{old}/disc", headers=a, json={"vin": VIN})).status_code]
        return codes, kept, expired

    codes, kept, expired = run(monkeypatch, scenario)
    assert sorted(codes) == [200] + [410] * 5
    assert kept.startswith("VIN")
    assert expired == [410, 410]


def test_cooldown_and_quota(monkeypatch):
    monkeypatch.delenv("BULKSMS_TOKEN_ID", raising=False)
    from routes import scan_links as sl

    async def scenario(api, tokens, db):
        a = auth(tokens["a"])
        burst = sorted([r.status_code for r in await asyncio.gather(*[api.post("/api/scan-links", headers=a) for _ in range(4)])])
        live = (datetime.now(timezone.utc) + timedelta(minutes=20)).isoformat()
        await db.scan_links.insert_many([{"id": f"q{i}", "user_id": "ua", "dealership_id": "DA", "status": "waiting",
                                          "created_at": _past(minutes=5), "expires_at": live} for i in range(sl.USER_QUOTA)])
        await db.scan_links.update_many({}, {"$set": {"created_at": _past(minutes=5)}})
        user_quota = (await api.post("/api/scan-links", headers=a)).status_code
        await db.scan_links.delete_many({})
        await db.scan_links.insert_many([{"id": f"d{i}", "user_id": f"other{i}", "dealership_id": "DA", "status": "waiting",
                                          "created_at": _past(minutes=5), "expires_at": live} for i in range(sl.DEALERSHIP_QUOTA)])
        dealership_quota = (await api.post("/api/scan-links", headers=a)).status_code
        other_dealership = (await api.post("/api/scan-links", headers=auth(tokens["b"]))).status_code
        return burst, user_quota, dealership_quota, other_dealership

    burst, user_quota, dealership_quota, other_dealership = run(monkeypatch, scenario)
    assert burst == [200, 429, 429, 429]  # parallel requests: one link, the rest wait out the cooldown
    assert user_quota == dealership_quota == 429
    assert other_dealership == 200


def test_sms_failure_and_base_url(monkeypatch):
    monkeypatch.setenv("BULKSMS_TOKEN_ID", "id")
    monkeypatch.setenv("BULKSMS_TOKEN_SECRET", "secret")
    calls = []

    async def no_network(self, request):
        calls.append(str(request.url))
        raise httpx.ConnectTimeout("BulkSMS unreachable")
    monkeypatch.setattr(httpx.AsyncHTTPTransport, "handle_async_request", no_network)

    async def scenario(api, tokens, db):
        await _phone(db)
        out = []
        for base in ("tradeapp.co.za", "https://app.tradeapp.co.za/"):
            monkeypatch.setenv("APP_BASE_URL", base)
            await db.scan_links.delete_many({})
            r = await api.post("/api/scan-links", headers=auth(tokens["a"]))
            out.append((r.status_code, r.json()))
        return out, await db.scan_links.count_documents({})

    (bad, good), rows = run(monkeypatch, scenario)
    assert bad[0] == 200 and bad[1]["sent"] is False and bad[1]["url"].startswith("/scan?link=")  # not absolute: no SMS
    assert good[0] == 200 and good[1]["sent"] is False  # SMS timed out: the link is shown instead, no 500
    assert good[1]["url"] == f"https://app.tradeapp.co.za/scan?link={good[1]['id']}"
    assert calls == ["https://api.bulksms.com/v1/messages"] and rows == 1


def test_group_manager_link_bound_to_dealership(monkeypatch):
    monkeypatch.delenv("BULKSMS_TOKEN_ID", raising=False)

    async def scenario(api, tokens, db):
        await db.dealerships.insert_one({"id": "DC", "name": "C Motors"})
        await db.dealer_groups.insert_one({"id": "G", "name": "Group", "dealership_ids": ["DA", "DC"]})
        await db.users.update_one({"id": "ua"}, {"$set": {"dealer_group_id": "G"}})
        a, at_c = auth(tokens["a"]), {**auth(tokens["a"]), "X-Dealership-Id": "DC"}
        all_view = (await api.post("/api/scan-links", headers={**a, "X-Dealership-Id": "all"})).status_code
        lid = (await api.post("/api/scan-links", headers=at_c)).json()["id"]
        bound = (await db.scan_links.find_one({"id": lid}))["dealership_id"]
        reads = [(await api.get(f"/api/scan-links/{lid}", headers=a)).status_code,
                 (await api.get(f"/api/scan-links/{lid}", headers=at_c)).status_code]
        await db.dealer_groups.update_one({"id": "G"}, {"$set": {"dealership_ids": ["DA"]}})
        removed = (await api.post(f"/api/scan-links/{lid}/disc", headers=a, json={"vin": VIN})).status_code
        return all_view, bound, reads, removed

    all_view, bound, reads, removed = run(monkeypatch, scenario)
    assert all_view == 400  # "all dealerships" is for viewing: a link is always for one dealership
    assert bound == "DC" and reads == [404, 200]
    assert removed == 404  # no longer one of the manager's dealerships: the phone can't post to it


def test_disc_redacted_from_audit():
    import governance
    assert governance.sanitize({"disc": {"vin": VIN}, "discount": 5}) == {"disc": "[REDACTED]", "discount": 5}
