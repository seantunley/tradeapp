"""End-to-end manager and isolated guest flow against the real docstore. No paid calls."""
import asyncio
import re
import secrets

import pytest

from test_api_core import URL, auth, run

pytestmark = pytest.mark.skipif(not URL, reason="DATABASE_URL required")

BASE = "/api/external-dealers"
CAR = "/api/submissions/sub-b"
SALE = CAR + "/deal"
STATUS = CAR + "/outside-confirmation"
GUEST = "https://guest.example.org/api/outside-guest/"
PERSON = dict(name="Bayview Auto", person="Test Buyer", email="buyer@example.com", mobile="0821234567", permission=True)


async def setup(api, tokens, db, monkeypatch):
    from core import notify_outbox
    from routes import outside_guest
    for name in ("RESEND_API_KEY", "EMAIL_FROM_ADDRESS", "BULKSMS_TOKEN_ID", "BULKSMS_TOKEN_SECRET",
                 "OUTSIDE_CONFIRMATION_SECRET"):
        monkeypatch.setenv(name, secrets.token_hex(24))
    monkeypatch.setenv("OUTSIDE_CONFIRMATION_ORIGIN", "https://guest.example.org")
    monkeypatch.setenv("OUTSIDE_CONFIRMATION_ENABLED", "true")
    monkeypatch.setattr(notify_outbox, "_nudge", lambda: None)
    monkeypatch.setattr(notify_outbox, "kick", lambda: None)
    messages = []

    async def sms(phone, body):
        assert phone == "+27821234567"
        messages.append(re.search(r"\d{6}", body).group())
        return True

    monkeypatch.setattr(outside_guest, "_sms", sms)
    h = auth(tokens["b"])
    assert (await api.get(BASE, headers=h)).status_code == 403
    await db.users.update_many({"role": "dealer"}, {"$set": {"is_manager": True}})
    r = await api.post(BASE, headers=h, json=PERSON)
    assert r.status_code == 200, r.text
    person = r.json()
    assert (await api.post(BASE, headers=h, json=PERSON)).status_code == 409
    assert (await api.get(BASE + "?q=bay", headers=h)).json()["items"] == [person]
    assert (await api.get(BASE, headers=auth(tokens["a"]))).json()["items"] == []
    assert (await api.put(BASE + "/" + person["id"], headers=auth(tokens["a"]),
                          json={**PERSON, "version": person["version"]})).status_code == 409
    doc = await db.outside_contacts.find_one({})
    assert PERSON["email"] not in str(doc)
    body = {"buyer": {"kind": "outside"}, "done": True, "sold": True, "sale_price_zar": 485000,
            "outside": {"contact_id": person["id"], "contact_version": person["version"],
                        "expected_version": None, "send": True}}
    await db.cover_offers.insert_one({"submission_id": "sub-b", "id": "offer", "status": "active", "price_zar": 480000})
    r = await api.patch(SALE, headers=h, json=body)
    assert r.status_code == 200, r.text
    assert PERSON["email"] not in r.text
    assert (await db.cover_offers.find_one({"id": "offer"}))["status"] == "closed"
    assert (await api.patch(SALE, headers=h, json=body)).status_code == 409
    assert (await api.get(STATUS, headers=auth(tokens["a"]))).status_code == 404
    return h, person, messages


async def invite(api, db, monkeypatch):
    from core import outside_sales as sales
    emails = []

    async def send(**kwargs):
        emails.append(kwargs["html"])
        return True

    monkeypatch.setattr(sales.email_direct, "send_via_resend", send)
    job = await db.notify_outbox.find_one({"channel": sales.CHANNEL})
    assert PERSON["email"] not in str(job)
    assert await sales.deliver(job["to"], job["payload"])
    assert await sales.deliver(job["to"], job["payload"])
    assert len(emails) == 1 and "485000" not in emails[0]
    token = emails[0].split("#")[1].split('"')[0]
    assert token not in str(await db.outside_sales.find_one({}))
    landing = await api.get(GUEST)
    assert landing.status_code == 200 and "no-store" in landing.headers["cache-control"]
    h = {"origin": "https://guest.example.org"}
    assert (await api.post(GUEST + "exchange", json={"token": token})).status_code == 403
    r = await api.post(GUEST + "exchange", headers=h, json={"token": token})
    assert r.status_code == 200, r.text
    assert "485000" not in r.text and "Polo" not in r.text
    h["x-outside-flow"] = r.json()["flow"]
    return h, token


@pytest.mark.parametrize("match", [True, False])
def test_independent_price_and_single_use(monkeypatch, match):
    async def scenario(api, tokens, db):
        seller, person, messages = await setup(api, tokens, db, monkeypatch)
        h, token = await invite(api, db, monkeypatch)
        assert not messages
        assert (await api.post(GUEST + "sms", headers=h, json={})).status_code == 200
        assert (await api.post(GUEST + "sms", headers=h, json={})).status_code == 429
        assert (await api.post(GUEST + "answer", headers=h, json={"price": 485000, "authorised": True})).status_code == 410
        r = await api.post(GUEST + "verify", headers=h, json={"code": messages[0]})
        assert r.status_code == 200 and "Polo" in r.text and "485000" not in r.text, r.text
        h["x-outside-flow"] = r.json()["flow"]
        assert (await api.post(GUEST + "exchange", headers=h, json={"token": token})).status_code == 410
        payload = {"price": 485000 if match else 477723, "authorised": True}
        replies = await asyncio.gather(*(api.post(GUEST + "answer", headers=h, json=payload) for _ in range(2)))
        assert sorted(r.status_code for r in replies) == [200, 410]
        row = await db.outside_sales.find_one({})
        assert row["state"] == ("matched" if match else "review")
        assert "477723" not in str(row)
        stats = (await api.get("/api/outside-sales", headers=seller)).json()["items"]
        assert len(stats) == 1 and stats[0]["amount"] == 485000 and stats[0]["best"] == 480000
        assert (await api.patch(SALE, headers=seller, json={"sale_price_zar": 475000})).status_code == 200
        assert (await api.get(STATUS, headers=seller)).json()["state"] == "unrequested"
    run(monkeypatch, scenario)


def test_archive_revokes_and_restoring_cannot_reactivate(monkeypatch):
    async def scenario(api, tokens, db):
        seller, person, messages = await setup(api, tokens, db, monkeypatch)
        h, token = await invite(api, db, monkeypatch)
        for active in [False, True]:
            r = await api.put(BASE + "/" + person["id"], headers=seller,
                              json={**PERSON, "version": person["version"], "active": active})
            assert r.status_code == 200
            person = r.json()
            assert (await api.post(GUEST + "sms", headers=h, json={})).status_code == 410
        assert not messages
    run(monkeypatch, scenario)


@pytest.mark.parametrize("case", ["locked", "expired", "replace", "opt_out", "disabled", "price_change"])
def test_guest_stale_links(monkeypatch, case):
    async def scenario(api, tokens, db):
        seller, person, messages = await setup(api, tokens, db, monkeypatch)
        h, token = await invite(api, db, monkeypatch)
        if case == "locked":
            assert (await api.post(GUEST + "sms", headers=h, json={})).status_code == 200
            code = "123456" if messages[0] != "123456" else "654321"
            for i in range(5):
                assert (await api.post(GUEST + "verify", headers=h, json={"code": code})).status_code == 400
            assert (await api.post(GUEST + "verify", headers=h, json={"code": messages[0]})).status_code == 410
        elif case == "expired":
            await db.outside_sales.update_one({"id": "sub-b"}, {"$set": {"expires": "2000-01-01T00:00:00+00:00"}})
            assert (await api.get(STATUS, headers=seller)).json()["state"] == "expired"
        elif case == "replace":
            row = (await api.get(STATUS, headers=seller)).json()
            act = dict(action="send", revision=row["revision"], request_id=row["request_id"])
            assert (await api.post(STATUS, headers=seller, json=act)).status_code == 200
            assert (await api.post(STATUS, headers=seller, json=act)).status_code == 409
        elif case == "opt_out":
            assert (await api.post(GUEST + "stop", headers=h, json={})).status_code == 200
            assert await db.outside_blocks.find_one({})
        elif case == "disabled":
            monkeypatch.delenv("OUTSIDE_CONFIRMATION_ENABLED")
        elif case == "price_change":
            assert (await api.patch(SALE, headers=seller, json={"sale_price_zar": 450000})).status_code == 200
        assert (await api.post(GUEST + "exchange", headers=h, json={"token": token})).status_code in (403, 410)
        assert (await api.post(GUEST + "sms", headers=h, json={})).status_code in (403, 410)
        assert (await db.submissions.find_one({"id": "sub-b"}))["deal"]["done"] is True
    run(monkeypatch, scenario)


def test_directory_without_messaging_and_stale_buyer(monkeypatch):
    async def scenario(api, tokens, db):
        monkeypatch.delenv("OUTSIDE_CONFIRMATION_ENABLED", raising=False)
        h = auth(tokens["b"])
        await db.users.update_one({"id": "ub"}, {"$set": {"is_manager": True}})
        person = (await api.post(BASE, headers=h, json=PERSON)).json()
        body = {"buyer": {"kind": "outside"}, "done": True, "sold": True, "sale_price_zar": 485000,
                "outside": {"contact_id": person["id"], "contact_version": person["version"],
                            "expected_version": None, "send": True}}
        assert (await api.patch(SALE, headers=h, json=body)).status_code == 503
        assert not (await db.submissions.find_one({"id": "sub-b"})).get("deal")
        body["outside"]["send"] = False
        edited = await api.put(BASE + "/" + person["id"], headers=h, json={**PERSON, "version": person["version"]})
        assert (await api.patch(SALE, headers=h, json=body)).status_code == 409
        body["outside"]["contact_version"] = edited.json()["version"]
        assert (await api.patch(SALE, headers=h, json=body)).status_code == 200
        assert (await api.get(STATUS, headers=h)).json()["state"] == "unrequested"
        assert not await db.notify_outbox.find_one({"channel": "outside_purchase"})
    run(monkeypatch, scenario)


@pytest.mark.parametrize("reason", ["wrong_vehicle", "denied", "unauthorised"])
def test_problem_response_never_changes_the_sale(monkeypatch, reason):
    async def scenario(api, tokens, db):
        seller, person, messages = await setup(api, tokens, db, monkeypatch)
        h, token = await invite(api, db, monkeypatch)
        await api.post(GUEST + "sms", headers=h, json={})
        verified = await api.post(GUEST + "verify", headers=h, json={"code": messages[0]})
        h["x-outside-flow"] = verified.json()["flow"]
        assert (await api.post(GUEST + "answer", headers=h, json={"price": 485000})).status_code == 400
        response = await api.post(GUEST + "answer", headers=h, json={"reason": reason})
        assert response.json() == {"matched": False, "register": None}
        status = (await api.get(STATUS, headers=seller)).json()
        assert status["state"] == "review" and status["reason"] == reason
        assert (await db.submissions.find_one({"id": "sub-b"}))["deal"]["sale_price_zar"] == 485000
    run(monkeypatch, scenario)


def test_manual_withdraw_reopen_and_private_font(monkeypatch):
    async def scenario(api, tokens, db):
        seller, person, messages = await setup(api, tokens, db, monkeypatch)
        h, token = await invite(api, db, monkeypatch)
        font = await api.get(GUEST + "fonts/antonio-latin.woff2")
        assert font.status_code == 200 and font.content.startswith(b"wOF2")
        r = (await api.get(STATUS, headers=seller)).json()
        change = {"action": "withdraw", "request_id": r["request_id"], "revision": r["revision"]}
        assert (await api.post(STATUS, headers=auth(tokens["a"]), json=change)).status_code == 409
        assert (await api.post(STATUS, headers=seller, json=change)).status_code == 200
        assert (await api.post(GUEST + "sms", headers=h, json={})).status_code == 410
        assert (await api.patch(SALE, headers=seller, json={"done": None})).status_code == 200
        assert (await api.get("/api/outside-sales", headers=seller)).json()["items"] == []
        assert (await db.cover_offers.find_one({"id": "offer"}))["status"] == "active"
    run(monkeypatch, scenario)
