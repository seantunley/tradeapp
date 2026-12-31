"""#211 step 7 / #238: Get cover's scan link. One disc per link (atomic waiting -> scanned, owner, dealership and
expiry in the predicate), bound to the dealership it was asked for, handed to exactly one taker (polling sees the
status only), physically deleted once expired, redacted from the audit trail; SMS rate-limited, and a failed SMS never turns into a 500."""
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
                 (await api.post(url + "/take", headers=auth(tokens["b"]))).status_code]
        early = (await api.post(url + "/take", headers=a)).status_code
        empty = (await api.post(url + "/disc", headers=a, json={"make": "VW"})).status_code
        posted = (await api.post(url + "/disc", headers=a, json={"vin": VIN, "license_number": "CA 482-913", "evil": "x"})).status_code
        polled = (await api.get(url, headers=a)).json()
        took = (await api.post(url + "/take", headers=a)).json()
        twice = (await api.post(url + "/take", headers=a))
        gone = (await api.get(url, headers=a)).json()
        again = (await api.post(url + "/disc", headers=a, json={"vin": VIN})).status_code
        row = await db.scan_links.find_one({"id": made["id"]}, {"_id": 0})
        return made, before, other, early, empty, posted, polled, took, twice, gone, again, row

    made, before, other, early, empty, posted, polled, took, twice, gone, again, row = run(monkeypatch, scenario)
    assert made["sent"] is False and made["to"] == "082 ••• 0142" and made["url"] == f"/scan?link={made['id']}"
    assert before["status"] == "waiting" and "disc" not in before  # polling: status only, never the disc
    assert other == [404, 404, 404]
    assert early == 409  # nothing scanned yet
    assert empty == 422  # no VIN and no registration: nothing usable, the phone scans again
    assert posted == 200
    assert polled["status"] == "scanned" and "disc" not in polled
    assert took == {"disc": {"vin": VIN, "license_number": "CA 482-913"}, "dealership_id": "DA"}
    assert twice.status_code == 410 and "already taken" in twice.json()["detail"]
    assert gone["status"] == "consumed" and row["disc"] is None
    assert again == 410  # single use: a consumed link takes no further disc


def test_two_tabs_racing_to_take_get_one_disc(monkeypatch):
    monkeypatch.delenv("BULKSMS_TOKEN_ID", raising=False)

    async def scenario(api, tokens, db):
        a = auth(tokens["a"])
        lid = (await api.post("/api/scan-links", headers=a)).json()["id"]
        await api.post(f"/api/scan-links/{lid}/disc", headers=a, json={"vin": VIN})
        rs = await asyncio.gather(*[api.post(f"/api/scan-links/{lid}/take", headers=a) for _ in range(5)])
        return [(r.status_code, r.json()) for r in rs]

    out = run(monkeypatch, scenario)
    won = [body for code, body in out if code == 200]
    assert len(won) == 1 and won[0]["disc"] == {"vin": VIN}
    assert sorted(code for code, _ in out) == [200, 410, 410, 410, 410]
    assert all("disc" not in body for code, body in out if code != 200)


def test_expired_links_are_deleted_with_their_disc(monkeypatch):
    """Not only refused: gone from the table, by the periodic purge and by the TTL alike, whatever the traffic."""
    monkeypatch.delenv("BULKSMS_TOKEN_ID", raising=False)
    from routes import scan_links as sl

    async def scenario(api, tokens, db):
        a = auth(tokens["a"])

        async def scanned_then_expired():
            await db.scan_links.update_many({}, {"$set": {"created_at": _past(minutes=5)}})  # past the cooldown
            lid = (await api.post("/api/scan-links", headers=a)).json()["id"]
            await api.post(f"/api/scan-links/{lid}/disc", headers=a, json={"vin": VIN})
            then = datetime.now(timezone.utc) - timedelta(seconds=1)
            await db.scan_links.update_one({"id": lid}, {"$set": {"expires_at": then.isoformat(), "purge_at": then}})
            return lid

        live = (await api.post("/api/scan-links", headers=auth(tokens["b"]))).json()["id"]  # not expired: kept
        first = await scanned_then_expired()
        purged = await sl.purge()
        after_purge = await db.scan_links.find_one({"id": first})
        second = await scanned_then_expired()
        db.scan_links._last_purge = float("-inf")  # the TTL sweep's once-a-minute timer, as on a fresh process
        after_ttl = await db.scan_links.find_one({"id": second})
        kept = await db.scan_links.find_one({"id": live})
        stored = (await db.scan_links.find_one({"id": live}))["purge_at"]
        return purged, after_purge, after_ttl, kept, stored

    purged, after_purge, after_ttl, kept, stored = run(monkeypatch, scenario)
    assert purged == 1 and after_purge is None
    assert after_ttl is None
    assert kept is not None and isinstance(stored, datetime)  # a real date, which is what the TTL reads


def test_purge_backfills_legacy_rows_without_purge_at(monkeypatch):
    """Dev rows written before purge_at existed: an expired one is deleted by its expires_at, a live one is kept."""
    from routes import scan_links as sl
    soon = (datetime.now(timezone.utc) + timedelta(minutes=20)).isoformat()

    async def scenario(api, tokens, db):
        await db.scan_links.insert_many([
            {"id": "old", "user_id": "ua", "dealership_id": "DA", "status": "scanned", "disc": {"vin": VIN},
             "created_at": _past(hours=2), "expires_at": _past(hours=1)},
            {"id": "live", "user_id": "ua", "dealership_id": "DA", "status": "waiting", "disc": None,
             "created_at": _past(minutes=5), "expires_at": soon}])
        purged = await sl.purge()
        return purged, sorted(r["id"] for r in await db.scan_links.find({}, {"_id": 0, "id": 1}).to_list(None))

    purged, left = run(monkeypatch, scenario)
    assert purged == 1 and left == ["live"]


def test_parallel_posts_one_wins_and_expiry(monkeypatch):
    monkeypatch.delenv("BULKSMS_TOKEN_ID", raising=False)

    async def scenario(api, tokens, db):
        a = auth(tokens["a"])
        lid = (await api.post("/api/scan-links", headers=a)).json()["id"]
        codes = [r.status_code for r in await asyncio.gather(*[
            api.post(f"/api/scan-links/{lid}/disc", headers=a, json={"vin": f"VIN{i:014d}"}) for i in range(6)])]
        kept = (await api.post(f"/api/scan-links/{lid}/take", headers=a)).json()["disc"]["vin"]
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


def test_sms_goes_through_the_provider_set_up_in_the_cockpit(monkeypatch):
    """Sent only with an absolute address, SMS switched on and sending not paused; a timeout shows the link (#1610)."""
    monkeypatch.setenv("NOTIFICATIONS_ENABLED", "true")
    monkeypatch.setenv("BULKSMS_TOKEN_ID", "token-id")
    monkeypatch.setenv("BULKSMS_TOKEN_SECRET", "secret")
    calls, answer = [], {"up": True}

    async def network(self, request):
        calls.append((str(request.url), request.content.decode()))
        if not answer["up"]:
            raise httpx.ConnectTimeout("BulkSMS unreachable")
        return httpx.Response(201, json=[{"id": "m1"}])
    monkeypatch.setattr(httpx.AsyncHTTPTransport, "handle_async_request", network)

    async def scenario(api, tokens, db):
        await _phone(db)

        async def ask(base="https://app.tradeapp.co.za/", up=True, on=True, paused=False):
            monkeypatch.setenv("APP_BASE_URL", base)
            answer["up"] = up
            await db.scan_links.delete_many({})
            await db.notification_settings.delete_many({})
            await db.notification_settings.insert_one({"_id": "s", "id": settings.ID, "revision": 1, "dispatch_paused": paused,
                                                       "channels": {"sms": {"enabled": on}}, "providers": {}, "health": {}})
            sent = len(calls)
            r = await api.post("/api/scan-links", headers=auth(tokens["a"]))
            return r.status_code, r.json(), len(calls) - sent
        return [await ask(), await ask(base="tradeapp.co.za"), await ask(up=False), await ask(on=False), await ask(paused=True)]

    from notifications import settings
    good, no_address, down, off, paused = run(monkeypatch, scenario)
    assert [r[0] for r in (good, no_address, down, off, paused)] == [200] * 5  # never a 500: the screen shows the link
    assert good[1]["sent"] is True and good[2] == 1
    assert good[1]["url"] == f"https://app.tradeapp.co.za/scan?link={good[1]['id']}" and good[1]["url"] in calls[0][1]
    assert calls[0][0] == "https://api.bulksms.com/v1/messages" and "+27825550142" in calls[0][1]
    assert no_address[1]["sent"] is False and no_address[1]["url"].startswith("/scan?link=") and no_address[2] == 0
    assert down[1]["sent"] is False and down[2] == 1
    assert off[1]["sent"] is False and paused[1]["sent"] is False and off[2] == paused[2] == 0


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
