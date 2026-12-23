"""External covers (#1478): added while the deal is open, confirmed by the outside dealer, then sold to. No paid calls."""
import re
import secrets

import pytest

from test_api_core import URL, auth, run
from test_outside_sales import BASE, GUEST, PERSON, SALE

pytestmark = pytest.mark.skipif(not URL, reason="DATABASE_URL required")

COVERS = "/api/submissions/sub-b/external-covers"
AMOUNT = 412345


async def setup(tokens, db, monkeypatch, sending=True):
    from core import notify_outbox, outside_sales as sales
    monkeypatch.setenv("OUTSIDE_CONFIRMATION_SECRET", secrets.token_hex(24))
    monkeypatch.setenv("OUTSIDE_CONFIRMATION_ORIGIN", "https://guest.example.org")
    monkeypatch.setenv("OUTSIDE_CONFIRMATION_ENABLED", "true" if sending else "false")
    monkeypatch.setattr(notify_outbox, "_nudge", lambda: None)
    monkeypatch.setattr(notify_outbox, "kick", lambda: None)
    sent = {"email": [], "sms": []}

    async def channels():
        return ("fake", "cfg") if sales.enabled() else None

    async def send(channel, to, text, **kwargs):
        assert to == (PERSON["email"] if channel == "email" else "+27821234567")
        sent[channel].append((text, kwargs))
        return "accepted"

    monkeypatch.setattr(sales, "channels", channels)
    monkeypatch.setattr(sales, "send", send)
    await db.users.update_many({"role": "dealer"}, {"$set": {
        "is_manager": True, "dealer_info": {"first_name": "Sean", "last_name": "Test"}}})
    return auth(tokens["b"]), sent


async def add(api, h, **over):
    return await api.post(COVERS, headers=h, json={"amount": AMOUNT, "send": True, "contact": PERSON, **over})


async def covers(api, h):
    r = await api.get(COVERS, headers=h)
    assert r.status_code == 200, r.text
    return r.json()


async def open_link(api, db, sent, cover_id):
    """Deliver the queued request, open its link and verify the mobile."""
    from core import outside_sales as sales
    row = await db.outside_sales.find_one({"_id": cover_id})
    job = await db.notify_outbox.find_one({"id": "outside:" + row["request_id"]})
    assert await sales.deliver(job["to"], job["payload"])
    text = sent["email"][-1][0]
    h = {"origin": "https://guest.example.org"}
    token = re.search(r"outside-guest/#(\S+)", text).group(1)
    r = await api.post(GUEST + "exchange", headers=h, json={"token": token})
    assert r.status_code == 200, r.text
    opened = r.json()
    h["x-outside-flow"] = opened["flow"]
    assert (await api.post(GUEST + "sms", headers=h, json={})).status_code == 200
    code = re.search(r"\d{6}", sent["sms"][-1][0]).group()
    r = await api.post(GUEST + "verify", headers=h, json={"code": code})
    assert r.status_code == 200, r.text
    h["x-outside-flow"] = r.json()["flow"]
    return h, opened, r.json(), text


def test_the_dealer_confirms_the_cover_then_the_car_is_sold_to_them(monkeypatch):
    async def scenario(api, tokens, db):
        from core import live_changes
        h, sent = await setup(tokens, db, monkeypatch)
        monkeypatch.setenv("APP_BASE_URL", "https://app.example.org")
        monkeypatch.setenv("OUTSIDE_REGISTRATION_ENABLED", "true")
        r = await add(api, h)
        assert r.status_code == 200, r.text
        cover_id = r.json()["id"]
        assert (await api.get(BASE, headers=h)).json()["items"][0]["name"] == PERSON["name"]  # kept in the directory
        row = await db.outside_sales.find_one({"_id": cover_id})
        assert PERSON["email"] not in str(row) and row["binding"] and not await db.cover_offers.find_one({"submission_id": "sub-b"})
        item, = (await covers(api, h))["items"]
        assert item["phase"] == "queued" and item["amount"] == AMOUNT and item["buyer"]["email"] == PERSON["email"]

        guest, opened, seen, email = await open_link(api, db, sent, cover_id)
        assert "Sean Test at" in email and str(AMOUNT) not in email and "Polo" not in email
        assert opened["cover"] is True and "amount" not in opened and "vehicle" not in opened
        assert seen["amount"] == AMOUNT and seen["by"].startswith("Sean Test at") and "Polo" in seen["vehicle"]
        assert "cover confirmation code" in sent["sms"][0][0]
        assert (await covers(api, h))["items"][0]["phase"] == "verified"
        bumped = []
        monkeypatch.setattr(live_changes, "bump", lambda scopes: bumped.append(set(scopes)))
        r = await api.post(GUEST + "answer", headers=guest, json={"price": AMOUNT, "authorised": True})
        assert r.status_code == 200 and r.json()["matched"], r.text
        assert {"d:DB"} in bumped
        push = await db.notify_outbox.find_one({"id": "outside-reply:" + row["request_id"]})
        assert push["payload"]["action_url"] == "/vehicle/sub-b" and push["payload"]["title"] == "External cover"
        item, = (await covers(api, h))["items"]
        assert item["phase"] == "matched"
        # Nothing to ask again until the amount or the car changes.
        again = {"action": "send", "revision": item["revision"]}
        assert (await api.post(f"{COVERS}/{cover_id}", headers=h, json=again)).status_code == 409

        # The option to apply starts an ordinary application with their details.
        from test_onboarding_decisions import _prepare
        await _prepare(monkeypatch, db)
        grant = r.json()["register"].split("#purchase=")[1]
        draft = await api.post("/api/access-requests/draft", json={"action": "start", "grant": grant})
        assert draft.status_code == 200 and draft.json()["data"]["email"] == PERSON["email"], draft.text

        body = {"buyer": {"kind": "outside"}, "done": True, "sold": True, "sale_price_zar": AMOUNT,
                "outside": {"contact_id": item["buyer"]["id"], "contact_version": item["buyer"]["version"],
                            "expected_version": None, "reason": "Better price", "send": False}}
        r = await api.patch(SALE, headers=h, json=body)
        assert r.status_code == 200, r.text
        after = await covers(api, h)
        assert after["open"] is False and after["items"][0]["bought"] is True
        report = (await api.get("/api/outside-sales", headers=h)).json()
        assert [i["id"] for i in report["items"]] == ["sub-b"]  # the sale once, never the cover too
        profile = (await api.get("/api/outside-sales?contact_id=" + item["buyer"]["id"], headers=h)).json()
        assert [i["id"] for i in profile["items"]] == ["sub-b"]
        assert (await add(api, h, contact={**PERSON, "email": "two@example.com"})).status_code == 409  # deal done

        from core.deal_log import deal_log
        import governance
        if governance._db is not None:
            log = await deal_log({"id": "sub-b"})
            assert PERSON["name"] not in str(log) and PERSON["email"] not in str(log)
    run(monkeypatch, scenario)


@pytest.mark.parametrize("reason", ["price", "denied", "wrong_vehicle", "unauthorised"])
def test_a_problem_is_reported_and_a_new_amount_asks_again(monkeypatch, reason):
    async def scenario(api, tokens, db):
        h, sent = await setup(tokens, db, monkeypatch)
        cover_id = (await add(api, h)).json()["id"]
        guest, *_ = await open_link(api, db, sent, cover_id)
        r = await api.post(GUEST + "answer", headers=guest, json={"reason": reason})
        assert r.json() == {"matched": False, "register": None}
        item, = (await covers(api, h))["items"]
        assert item["phase"] == "review" and item["reason"] == reason
        change = {"action": "amount", "revision": item["revision"], "amount": 400000, "send": True}
        assert (await api.post(f"{COVERS}/{cover_id}", headers=h, json={**change, "amount": AMOUNT})).status_code == 409
        assert (await api.post(f"{COVERS}/{cover_id}", headers=h, json=change)).status_code == 200
        assert (await api.post(f"{COVERS}/{cover_id}", headers=h, json=change)).status_code == 409  # a stale screen
        item, = (await covers(api, h))["items"]
        assert item["phase"] == "queued" and item["amount"] == 400000 and item["reason"] is None
        _, _, seen, _ = await open_link(api, db, sent, cover_id)
        assert seen["amount"] == 400000
        row = await db.outside_sales.find_one({"_id": cover_id})
        assert row["history"][0]["amount"] == AMOUNT and row["history"][0]["state"] == "review"
    run(monkeypatch, scenario)


@pytest.mark.parametrize("case", ["car_changed", "deal_done", "removed", "withdrawn_car", "contact_edited"])
def test_a_link_stops_working_when_the_cover_no_longer_stands(monkeypatch, case):
    async def scenario(api, tokens, db):
        h, sent = await setup(tokens, db, monkeypatch)
        cover_id = (await add(api, h)).json()["id"]
        guest, *_ = await open_link(api, db, sent, cover_id)
        item, = (await covers(api, h))["items"]
        if case == "car_changed":
            await db.submissions.update_one({"id": "sub-b"}, {"$set": {"cover_revision": 1}})
            assert (await covers(api, h))["items"][0]["phase"] == "changed"
        elif case == "deal_done":
            r = await api.patch(SALE, headers=h, json={"done": False, "no_deal_reason": "Other"})
            assert r.status_code == 200, r.text
        elif case == "withdrawn_car":
            await db.submissions.update_one({"id": "sub-b"}, {"$set": {"retracted": True}})
        elif case == "contact_edited":
            b = item["buyer"]
            r = await api.put(f"{BASE}/{b['id']}", headers=h, json={**PERSON, "person": "New Buyer", "version": b["version"]})
            assert r.status_code == 200
        else:
            r = await api.post(f"{COVERS}/{cover_id}", headers=h, json={"action": "remove", "revision": item["revision"]})
            assert r.status_code == 200 and (await covers(api, h))["items"] == []
        r = await api.post(GUEST + "answer", headers=guest, json={"price": AMOUNT, "authorised": True})
        assert r.status_code == 410
        assert (await db.outside_sales.find_one({"_id": cover_id}))["state"] != "matched"
        if case == "car_changed":  # asking again is about the car as it is now
            item, = (await covers(api, h))["items"]
            r = await api.post(f"{COVERS}/{cover_id}", headers=h, json={"action": "send", "revision": item["revision"]})
            assert r.status_code == 200 and (await covers(api, h))["items"][0]["phase"] == "queued"
    run(monkeypatch, scenario)


def test_who_may_add_and_what_is_refused(monkeypatch):
    async def scenario(api, tokens, db):
        h, sent = await setup(tokens, db, monkeypatch, sending=False)
        other = auth(tokens["a"])
        assert (await api.get(COVERS, headers=other)).status_code == 404
        assert (await add(api, other, send=False)).status_code == 404
        assert (await add(api, h)).status_code == 503  # can't send: nothing is half saved
        assert not await db.outside_sales.find_one({}) and not await db.outside_contacts.find_one({})
        for bad in ({"amount": 0}, {"amount": "5"}, {"contact": None}, {"contact_id": "x", "contact_version": "x"}):
            assert (await add(api, h, **{"send": False, **bad})).status_code in (400, 422), bad
        r = await add(api, h, send=False)
        assert r.status_code == 200
        view = await covers(api, h)
        item = view["items"][0]
        assert item["phase"] == "unrequested" and view["enabled"] is False and view["open"] is True
        saved = {"contact": None, "contact_id": item["buyer"]["id"], "contact_version": item["buyer"]["version"]}
        assert (await add(api, h, send=False, **saved)).status_code == 409  # one cover a dealer on a car
        r = await api.post(f"{COVERS}/{r.json()['id']}", headers=other, json={"action": "remove", "revision": item["revision"]})
        assert r.status_code == 409 and len((await covers(api, h))["items"]) == 1
        await db.users.update_one({"id": "ub"}, {"$set": {"is_manager": False, "is_pricing_agent": False}})
        assert (await api.get(COVERS, headers=h)).status_code == 403
        assert (await add(api, h, send=False)).status_code == 403
    run(monkeypatch, scenario)


def test_the_deal_log_names_the_step_and_never_the_dealer():
    from core.deal_log import _Names, _translate
    names = _Names({}, {}, {}, {}, frozenset({"c1"}))
    base = {"collection": "outside_sales", "entity_id": "c1", "event": "outside_sales.update", "op": "update"}
    assert _translate({**base, "op": "insert", "document": {"kind": "cover", "amount": 412000}}, names) == \
        [("Added an external cover", "R 412 000", "covers")]
    assert _translate({**base, "changes": {"amount": [412000, 400000], "state": ["review", "pending"]}}, names) == \
        [("Changed an external cover", "R 412 000 → R 400 000", "covers"),
         ("Asked an outside dealer to confirm their cover", None, "covers")]
    assert _translate({**base, "changes": {"state": ["pending", "matched"]}}, names)[0][0] == "An outside dealer confirmed their cover"
    assert _translate({**base, "changes": {"active": [True, False], "state": ["matched", "withdrawn"]}}, names) == \
        [("Removed an external cover", None, "covers")]
    assert _translate({**base, "entity_id": "sub", "changes": {"state": ["pending", "matched"]}}, names) == \
        [("Buyer confirmed purchase and price", None, "deal")]
