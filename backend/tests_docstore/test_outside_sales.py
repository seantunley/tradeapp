"""End-to-end manager and isolated guest flow against the real docstore. No paid calls."""
import asyncio
import re
import secrets
from datetime import timedelta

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
    from core import outside_sales as sales
    monkeypatch.setenv("OUTSIDE_CONFIRMATION_SECRET", secrets.token_hex(24))
    monkeypatch.setenv("OUTSIDE_CONFIRMATION_ORIGIN", "https://guest.example.org")
    monkeypatch.setenv("OUTSIDE_CONFIRMATION_ENABLED", "true")
    monkeypatch.setattr(notify_outbox, "_nudge", lambda: None)
    monkeypatch.setattr(notify_outbox, "kick", lambda: None)
    messages = []

    async def channels():  # both channels set up in Notifications; the real read is tested on its own
        return ("fake", "cfg") if sales.enabled() else None

    async def sms(channel, to, text, **kwargs):
        assert channel == "sms" and to == "+27821234567"
        messages.append(re.search(r"\d{6}", text).group())
        return "accepted"

    monkeypatch.setattr(sales, "channels", channels)
    monkeypatch.setattr(sales, "send", sms)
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
                        "expected_version": None, "reason": "Better price", "send": True}}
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
    sms = sales.send

    async def send(channel, to, text, **kwargs):
        if channel == "sms":
            return await sms(channel, to, text, **kwargs)
        assert to == PERSON["email"] and kwargs["ref"] and kwargs["html_body"].count("/api/outside-guest/#") == 1
        assert "The TradeApp Team" in text and "The TradeApp Team" in kwargs["html_body"]
        emails.append(kwargs["html_body"])
        return "accepted"

    monkeypatch.setattr(sales, "send", send)
    job = await db.notify_outbox.find_one({"channel": sales.CHANNEL})
    assert PERSON["email"] not in str(job)
    assert await sales.deliver(job["to"], job["payload"])
    assert await sales.deliver(job["to"], job["payload"])
    assert len(emails) == 1 and "485000" not in emails[0]
    token = emails[0].split("/api/outside-guest/#")[1].split('"')[0]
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


def test_group_manager_outside_sale_in_all_dealerships(monkeypatch):
    async def scenario(api, tokens, db):
        _, buyer, _ = await setup(api, tokens, db, monkeypatch)
        await db.dealer_groups.insert_one({"id": "group", "name": "Group", "dealership_ids": ["DA", "DB"]})
        await db.users.update_one({"id": "ua"}, {"$set": {"dealer_group_id": "group"}})
        group = {**auth(tokens["a"]), "X-Dealership-Id": "all"}
        car = {**group, "X-Dealership-Id": "DB"}
        for url in (BASE, STATUS):
            assert (await api.get(url, headers=group)).status_code == 400
        assert (await api.get(BASE, headers=car)).json()["items"] == [buyer]
        status = (await api.get(STATUS, headers=car)).json()
        assert status["buyer"]["email"] == buyer["email"]
        change = {"done": None, "expected_outside_revision": status["revision"]}
        assert (await api.patch(SALE, headers=car, json=change)).status_code == 200
        await db.dealer_groups.update_one({"id": "group"}, {"$set": {"dealership_ids": ["DA"]}})
        for url in (BASE, STATUS):
            assert (await api.get(url, headers=car)).status_code == 403
    run(monkeypatch, scenario)


def test_daily_retention_preserves_active_quotas(monkeypatch):
    async def scenario(api, tokens, db):
        from core import outside_sales as sales
        from routes.access_requests import purge_expired
        stamp = sales.now()
        old = (stamp - timedelta(hours=25)).isoformat()
        recent = (stamp - timedelta(hours=23)).isoformat()
        await db.outside_limits.insert_many([{"_id": "old", "times": [old]},
                                             {"_id": "active", "times": [old, recent]}])
        await db.outside_blocks.insert_one({"_id": "blocked", "since": old})
        await purge_expired()
        assert not await db.outside_limits.find_one({"_id": "old"})
        assert (await db.outside_limits.find_one({"_id": "active"}))["times"] == [old, recent]
        assert await db.outside_blocks.find_one({"_id": "blocked"})
    run(monkeypatch, scenario)


def test_failed_sms_shows_remaining_attempts(monkeypatch):
    async def scenario(api, tokens, db):
        from core import outside_sales as sales
        await setup(api, tokens, db, monkeypatch)
        h, _ = await invite(api, db, monkeypatch)
        calls = []

        async def refuse(channel, to, text, **kwargs):
            calls.append(channel)
            return "retry" if len(calls) % 2 else "refused"

        stamp = sales.now()
        monkeypatch.setattr(sales, "now", lambda: stamp)
        monkeypatch.setattr(sales, "send", refuse)
        for message in ("2 attempts left", "1 attempt left", "No attempts left"):
            r = await api.post(GUEST + "sms", headers=h, json={})
            assert r.status_code == 503 and message in r.text, r.text
            assert (await api.post(GUEST + "sms", headers=h, json={})).status_code == 429
            stamp += timedelta(seconds=61)
        r = await api.post(GUEST + "sms", headers=h, json={})
        assert r.status_code == 429 and "new link" in r.text
        assert calls == ["sms"] * 3
        assert (await db.outside_sales.find_one({}))["access"]["count"] == 3
    run(monkeypatch, scenario)


def test_send_uses_the_notification_providers(monkeypatch):
    """send() goes through the admin's provider for the channel and keeps the dispatcher's failure rules."""
    import notifications
    from core import outside_sales as sales
    from notifications import dispatch, settings
    from notifications.channels.base import ConfigError, NotSubmitted, Refused, Uncertain
    sent, alerts, state = [], [], {"ready": False, "fail": None, "paused": False, "suspended": False}

    class Adapter:
        @staticmethod
        async def send(cfg, message):
            sent.append((cfg, message))
            if state["fail"]:
                raise state["fail"]

    async def load():  # one settings read; the provider's own settings stay valid throughout ("cfg")
        on = {"enabled": state["ready"]}
        return {"channels": {"email": on, "sms": on}, "dispatch_paused": state["paused"],
                "health": {"fake": {"state": "needs_attention"}} if state["suspended"] else {}}

    async def health(provider, status, code=None):
        return True

    async def alert(provider, code):
        alerts.append((provider, code))

    monkeypatch.setattr(notifications, "enabled", lambda: True)
    monkeypatch.setattr(settings, "load", load)
    monkeypatch.setattr(settings, "provider_for", lambda channel, doc: "fake")
    monkeypatch.setattr(settings, "active", lambda provider, doc: ("cfg", ""))
    monkeypatch.setattr(settings, "record_health", health)
    monkeypatch.setattr(dispatch, "alert", alert)
    monkeypatch.setitem(dispatch.ADAPTERS, "fake", Adapter)
    monkeypatch.setenv("OUTSIDE_CONFIRMATION_SECRET", "k" * 32)
    monkeypatch.setenv("OUTSIDE_CONFIRMATION_ORIGIN", "https://guest.example.org")
    monkeypatch.setenv("OUTSIDE_CONFIRMATION_ENABLED", "true")

    async def scenario():
        assert not await sales.ready() and await sales.send("sms", "+27821234567", "code") == "retry" and not sent
        state["ready"] = True
        assert await sales.ready()
        assert await sales.send("email", "b@example.com", "t", subject="s", html_body="<p>t</p>", ref="r") == "accepted"
        assert sent[0][0] == "cfg" and sent[0][1].to == "b@example.com" and sent[0][1].html == "<p>t</p>"
        outcomes = {}
        for failure in (NotSubmitted("x"), ConfigError("bad_key"), Refused("x"), Uncertain("x"), RuntimeError()):
            state["fail"] = failure
            outcomes[type(failure).__name__] = await sales.send("sms", "+27821234567", "code")
        assert outcomes == {"NotSubmitted": "retry", "ConfigError": "retry", "Refused": "refused",
                            "Uncertain": "uncertain", "RuntimeError": "uncertain"}
        assert alerts == [("fake", "bad_key")]
        # #1277 review: paused or suspended with valid settings: not ready, and nothing reaches the provider.
        state["fail"], before = None, len(sent)
        for flag in ("paused", "suspended"):
            state[flag] = True
            assert not await sales.ready()
            assert await sales.send("email", "b@example.com", "t", ref="r") == "retry"
            state[flag] = False
        assert len(sent) == before and await sales.ready()
        monkeypatch.setenv("OUTSIDE_CONFIRMATION_ENABLED", "false")
        assert not await sales.ready()

    asyncio.run(scenario())


def test_an_interrupted_invitation_is_never_sent_twice(monkeypatch):
    """#1277 review: the provider took the email, then the status write failed. The next try finds the claim and
    counts the email as sent: one provider call. A send the provider proved it never took is tried again."""
    async def scenario(api, tokens, db):
        from core import outside_sales as sales
        await setup(api, tokens, db, monkeypatch)
        calls, outcomes, fail = [], ["accepted"], {"on": True}

        async def send(channel, to, text, **kwargs):
            calls.append(channel)
            return outcomes.pop(0)

        real = sales.db

        class Sales:
            def __getattr__(self, name):
                return getattr(real.outside_sales, name)

            async def update_one(self, query, change, **kw):
                if fail["on"] and "delivery" in change.get("$set", {}):
                    fail["on"] = False
                    raise RuntimeError("the database went away")
                return await real.outside_sales.update_one(query, change, **kw)

        class Db:
            outside_sales = Sales()

            def __getattr__(self, name):
                return getattr(real, name)

        monkeypatch.setattr(sales, "send", send)
        monkeypatch.setattr(sales, "db", Db())
        job = await db.notify_outbox.find_one({"channel": sales.CHANNEL})
        with pytest.raises(RuntimeError):
            await sales.deliver(job["to"], job["payload"])
        assert await sales.deliver(job["to"], job["payload"])  # the outbox's next try
        assert calls == ["email"] and (await db.outside_sales.find_one({}))["delivery"] == "accepted"

        # Proven not submitted: the claim is released, so the next try sends.
        row = await db.outside_sales.find_one({})
        await db.outside_sales.update_one({"_id": row["_id"]}, {"$set": {"delivery": "queued", "sending_at": None}})
        outcomes[:] = ["retry", "accepted"]
        assert not await sales.deliver(job["to"], job["payload"])
        row = await db.outside_sales.find_one({})
        assert row["delivery"] == "retrying" and row.get("sending_at") is None
        assert await sales.deliver(job["to"], job["payload"])
        assert calls == ["email"] * 3 and (await db.outside_sales.find_one({}))["delivery"] == "accepted"
    run(monkeypatch, scenario)


def test_a_refusal_stays_failed_and_nothing_is_claimed_before_it_can_send(monkeypatch):
    """#1277 review. A refused invitation stays Failed when the outbox runs it again. A settings read that fails, or
    SMS switched off after the request was made, takes no claim and sends nothing; once both work it sends once."""
    async def scenario(api, tokens, db):
        import notifications
        from core import outside_sales as sales
        from notifications import settings
        real_channels = sales.channels
        await setup(api, tokens, db, monkeypatch)
        calls, outcomes, state = [], [], {"fail": 0, "sms": True}

        async def send(channel, to, text, **kwargs):
            calls.append(kwargs.get("use"))
            return outcomes.pop(0)

        async def load():
            if state["fail"]:
                state["fail"] -= 1
                raise RuntimeError("settings unreadable for a moment")
            return {"channels": {"email": {"enabled": True}, "sms": {"enabled": state["sms"]}}}

        monkeypatch.setattr(sales, "send", send)
        monkeypatch.setattr(sales, "channels", real_channels)  # the real single read, over fake settings
        monkeypatch.setattr(notifications, "enabled", lambda: True)
        monkeypatch.setattr(settings, "load", load)
        monkeypatch.setattr(settings, "provider_for", lambda channel, doc: "fake")
        monkeypatch.setattr(settings, "active", lambda provider, doc: ("cfg", ""))
        job = await db.notify_outbox.find_one({"channel": sales.CHANNEL})
        to, payload = job["to"], job["payload"]
        sale = lambda: db.outside_sales.find_one({}, {"_id": 0, "delivery": 1, "sending_at": 1})  # noqa: E731

        state["fail"] = 1  # the settings read fails: no claim, nothing sent
        with pytest.raises(RuntimeError):
            await sales.deliver(to, payload)
        unread = await sale()
        state["sms"] = False  # SMS switched off after the request was made: held, nothing sent
        assert not await sales.deliver(to, payload)
        held = await sale()
        state["sms"], outcomes[:] = True, ["refused"]
        assert await sales.deliver(to, payload)  # both work again: one send, refused
        assert await sales.deliver(to, payload)  # the outbox runs it again before its acknowledgement
        return calls, unread, held, await sale()

    calls, unread, held, final = run(monkeypatch, scenario)
    assert unread.get("sending_at") is None and held.get("sending_at") is None and held["delivery"] == "retrying"
    assert calls == [("fake", "cfg")]  # one provider call, with the settings resolved before the claim
    assert final["delivery"] == "failed"  # never turned into Sent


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
        assert (await api.patch(SALE, headers=seller, json={"sale_price_zar": 475000, "expected_outside_revision": row["revision"]})).status_code == 200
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
            assert (await api.patch(SALE, headers=seller, json={"sale_price_zar": 450000, "expected_outside_revision": (await api.get(STATUS, headers=seller)).json()["revision"]})).status_code == 200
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
                            "expected_version": None, "reason": "Better price", "send": True}}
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


def test_a_linked_buyer_is_removed_only_when_nothing_waits_or_was_answered(monkeypatch):
    async def scenario(api, tokens, db):
        seller, person, _ = await setup(api, tokens, db, monkeypatch)
        read = lambda: api.get(STATUS, headers=seller)

        async def act(action, who=seller):
            r = (await read()).json()
            return await api.post(STATUS, headers=who, json={"action": action, "request_id": r["request_id"], "revision": r["revision"]})
        waiting = await act("remove")
        assert waiting.status_code == 409 and "Withdraw" in waiting.json()["detail"]
        for answer in ("matched", "review"):
            await db.outside_sales.update_one({"_id": "sub-b"}, {"$set": {"state": answer}})
            replied = await act("remove")
            assert replied.status_code == 409 and "Change outcome" in replied.json()["detail"]
        await db.outside_sales.update_one({"_id": "sub-b"}, {"$set": {"state": "pending"}})
        assert (await act("withdraw")).status_code == 200
        stale = (await read()).json()
        assert (await act("remove", auth(tokens["a"]))).status_code == 409  # another dealership
        assert (await act("remove")).status_code == 200
        body = {"action": "remove", "request_id": stale["request_id"], "revision": stale["revision"]}
        assert (await api.post(STATUS, headers=seller, json=body)).status_code == 409
        now = (await read()).json()
        assert now["buyer"] is None and now["state"] == "unrequested" and now["sale_reason"] == "Better price"
        row = await db.outside_sales.find_one({"_id": "sub-b"})
        assert row["buyer_enc"] is None and row["history"][-1]["contact_id"] == person["id"] and row["amount"] == 485000
        sold = (await api.get("/api/outside-sales", headers=seller)).json()["items"]
        assert sold[0]["buyer"] is None and sold[0]["amount"] == 485000
        assert (await api.get("/api/outside-sales?contact_id=" + person["id"], headers=seller)).json()["items"] == []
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
        assert (await api.patch(SALE, headers=seller, json={"done": None, "expected_outside_revision": (await api.get(STATUS, headers=seller)).json()["revision"]})).status_code == 200
        assert (await api.get("/api/outside-sales", headers=seller)).json()["items"] == []
        assert (await db.cover_offers.find_one({"id": "offer"}))["status"] == "active"
    run(monkeypatch, scenario)


async def verify(api, h, messages):
    assert (await api.post(GUEST + "sms", headers=h, json={})).status_code == 200
    verified = await api.post(GUEST + "verify", headers=h, json={"code": messages[-1]})
    assert verified.status_code == 200
    h["x-outside-flow"] = verified.json()["flow"]


def test_expired_session_rechecks_mobile_and_stale_seller_cannot_replace_reply(monkeypatch):
    async def scenario(api, tokens, db):
        from core import outside_sales as sales
        from datetime import timedelta
        seller, buyer, messages = await setup(api, tokens, db, monkeypatch)
        h, token = await invite(api, db, monkeypatch)
        before = (await api.get(STATUS, headers=seller)).json()
        assert before["phase"] == "opened"
        await verify(api, h, messages)
        assert (await api.get(STATUS, headers=seller)).json()["phase"] == "verified"
        later = sales.now() + timedelta(minutes=11)
        monkeypatch.setattr(sales, "now", lambda: later)
        answer = {"price": 485000, "authorised": True}
        assert (await api.post(GUEST + "answer", headers=h, json=answer)).status_code == 410
        again = await api.post(GUEST + "exchange", headers=h, json={"token": token})
        assert again.status_code == 200
        h["x-outside-flow"] = again.json()["flow"]
        await verify(api, h, messages)
        assert (await db.outside_sales.find_one({}))["access"]["count"] == 2
        assert (await api.post(GUEST + "answer", headers=h, json=answer)).status_code == 200
        deal = (await db.submissions.find_one({"id": "sub-b"}))["deal"]
        details = {"contact_id": buyer["id"], "contact_version": buyer["version"], "send": False,
                   "reason": "Existing relationship", "expected_version": deal["updated_at"],
                   "expected_revision": before["revision"]}
        correction = {"outside": details, "sale_price_zar": 490000}
        assert (await api.patch(SALE, headers=seller, json=correction)).status_code == 409
        assert (await api.patch(SALE, headers=seller, json={"done": None})).status_code == 409
        after = (await api.get(STATUS, headers=seller)).json()
        assert after["state"] == "matched" and after["revision"] != before["revision"]
        details["expected_revision"] = after["revision"]
        assert (await api.patch(SALE, headers=seller, json=correction)).status_code == 200
        row = await db.outside_sales.find_one({})
        assert row["amount"] == 490000 and row["best"] == 480000
        previous, = row["history"]
        assert previous["state"] == "matched" and previous["amount"] == 485000 and previous["answered"]
        assert PERSON["email"] not in str(previous) and "access" not in previous
    run(monkeypatch, scenario)


def test_failed_job_and_private_buyer_history(monkeypatch):
    async def scenario(api, tokens, db):
        seller, buyer, _ = await setup(api, tokens, db, monkeypatch)
        await db.notify_outbox.update_one({"channel": "outside_purchase"}, {"$set": {"status": "dead"}})
        assert (await api.get(STATUS, headers=seller)).json()["delivery"] == "failed"
        path = "/api/outside-sales?contact_id=" + buyer["id"]
        assert (await api.get(path, headers=auth(tokens["a"]))).status_code == 404
        profile = (await api.get(path, headers=seller)).json()
        assert profile["items"][0]["phase"] == "failed" and PERSON["email"] not in str(profile)
        assert profile["items"][0]["sale_reason"] == "Better price"
        stamp = profile["items"][0]["date"]
        for kind in ("cover", "stock"):
            await db.submissions.insert_one({"id": kind, "dealership_id": "DB", "deal": {"done": True,
                "sold": True, "sold_at": stamp, "buyer": {"kind": kind}}})
        stats = (await api.get("/api/outside-sales", headers=seller)).json()
        assert stats["dealer_sales"] == 2 and len(stats["items"]) == 1
        assert stats["items"][0]["phase"] == "failed"
    run(monkeypatch, scenario)


def test_single_use_consent_handoff_counts_only_accepted_applications(monkeypatch):
    async def scenario(api, tokens, db):
        from test_onboarding_decisions import _prepare
        await _prepare(monkeypatch, db)
        seller, buyer, messages = await setup(api, tokens, db, monkeypatch)
        monkeypatch.setenv("APP_BASE_URL", "https://app.example.org")
        monkeypatch.setenv("OUTSIDE_REGISTRATION_ENABLED", "true")
        h, token = await invite(api, db, monkeypatch)
        await verify(api, h, messages)
        result = await api.post(GUEST + "answer", headers=h, json={"price": 485000, "authorised": True})
        url = result.json()["register"]
        assert url.startswith("https://app.example.org/onboarding#purchase=") and PERSON["email"] not in url
        grant = url.split("=")[1]
        assert grant not in str(await db.outside_sales.find_one({}))
        path = "/api/access-requests/draft"
        command = {"action": "start", "grant": grant}
        draft = await api.post(path, json=command)
        assert draft.status_code == 200, draft.text
        assert draft.json()["data"]["email"] == PERSON["email"] and not draft.json()["verified_email"]
        assert (await api.post(path, json=command)).status_code == 410
        payload = {"first_name": "Test", "surname": "Buyer", "dealership": buyer["name"], "email": buyer["email"],
                   "mobile": buyer["mobile"], "province": "Western Cape", "role": "Dealer principal",
                   "draft_token": draft.json()["token"], "draft_revision": 0,
                   "onboarding": {"registered_name": "Bayview Auto Pty Ltd", "entity_type": "company",
                                  "company_reg_no": "2020/123456/07", "vat_registered": "no", "tax_no": "1234567890",
                                  "address": "1 Test Road", "regions": ["Western Cape"], "notifications": "email",
                                  "privacy_acknowledged": True, "application_declaration": True}}
        assert (await api.post("/api/access-requests", json=payload)).status_code == 201
        assert (await api.get("/api/outside-sales", headers=seller)).json()["conversions"] == 0
        ref = (await db.outside_sales.find_one({}))["application_id"]
        accepted = await api.post(f"/api/admin/onboarding/{ref}/accept", headers=auth(tokens["admin"]), json={})
        assert accepted.status_code == 200, accepted.status_code
        assert (await api.get("/api/outside-sales", headers=seller)).json()["conversions"] == 1
    run(monkeypatch, scenario)


def test_no_contact_keeps_the_reason_and_never_sends(monkeypatch):
    async def scenario(api, tokens, db):
        await db.users.update_one({"id": "ub"}, {"$set": {"is_manager": True}})
        h = auth(tokens["b"])
        body = {"buyer": {"kind": "outside"}, "done": True, "sold": True, "sale_price_zar": 390000,
                "outside": {"expected_version": None, "send": False}}
        assert (await api.patch(SALE, headers=h, json=body)).status_code == 400
        body["outside"]["reason"] = "No suitable cover"
        assert (await api.patch(SALE, headers=h, json=body)).status_code == 200
        status = (await api.get(STATUS, headers=h)).json()
        assert not status["buyer"] and status["sale_reason"] == "No suitable cover"
        assert not await db.notify_outbox.find_one({"channel": "outside_purchase"})
        assert (await api.patch(SALE, headers=h, json={"done": None, "expected_outside_revision": status["revision"]})).status_code == 200
    run(monkeypatch, scenario)
