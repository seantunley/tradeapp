"""#326 review: once an ownership order may have reached the supplier, nothing that fails afterwards may make it
orderable (and payable) again, and its named event is written exactly once.

- The claim records `dispatched_at` before the supplier is called; a claim with it is never released by the 5-minute
  expiry, and an order whose outcome is unknown is kept for staff to reconcile.
- A failed event write keeps the answer and owes the event durably, through the outbox, written once.
- A failed order write after acceptance keeps the order as pending with a `reconcile` mark, which the 24-hour re-order
  never passes; a repeat of that recovery (a lost commit answer) writes nothing more.

The supplier is a fake that counts calls: no paid or live call is made."""
import contextlib
from datetime import datetime, timedelta, timezone

import billing.suspension  # noqa: F401  (imported first, so use_test_db points it at each test's database too)
from test_api_core import auth, pytestmark, run  # noqa: F401  (pytestmark: skip without a database)
from test_business_events import _with_trail

RECENT = datetime.now(timezone.utc).isoformat()
VIN = "WVWZZZ6RZEY000321"


def _ago(**kw) -> str:
    return (datetime.now(timezone.utc) - timedelta(**kw)).isoformat()


def _supplier(monkeypatch, calls: list, fail=None):
    """`fail(n)` may raise on the n-th call (counted from 1) instead of accepting it."""
    from routes import cartrust

    class Supplier:
        async def order_cartrust_pdf(self, **kw):
            calls.append(kw["vin"])
            if fail:
                fail(len(calls))
            return {"client_guid": f"guid-{len(calls)}"}

    monkeypatch.setattr(cartrust, "get_kredo_client", Supplier)


async def _car(db, sub_id: str):
    await db.submissions.insert_one({"id": sub_id, "dealership_id": "DA", "dealer_id": "ua", "status": "priced",
                                     "vin": VIN, "make_name": "Toyota", "license_plate": "CA123456", "created_at": RECENT})


async def _report(db, sub_id: str) -> dict:
    return ((await db.submissions.find_one({"id": sub_id}, {"_id": 0, "reports": 1}) or {}).get("reports") or {}).get("kredo_cartrust") or {}


async def _events(db, sub_id: str) -> list:
    return await db.audit_events.find({"event": "report.ordered", "entity_id": sub_id}, {"_id": 0}).to_list(None)


def _order(api, a, sub_id):
    return api.post("/api/kredo/cartrust/order", headers=a, json={"submission_id": sub_id})


def test_a_failed_event_keeps_the_order_and_owes_its_event_durably_written_once(monkeypatch):
    calls: list = []
    _supplier(monkeypatch, calls)

    async def scenario(api, tokens, db):
        import governance
        from core import business_events, notify_outbox
        a = auth(tokens["a"])
        await _car(db, "ct-event")
        audit = db["audit_events"]
        real = audit.insert_one

        async def refuse(doc, *args, **kw):
            if doc.get("op") == "event" and doc.get("event") == "report.ordered":
                raise ConnectionError("audit table unreachable")
            return await real(doc, *args, **kw)
        monkeypatch.setattr(audit, "insert_one", refuse)
        first = await _order(api, a, "ct-event")
        again = await _order(api, a, "ct-event")
        owed = await db.notify_outbox.find({"channel": business_events.OWED_CHANNEL}, {"_id": 0}).to_list(None)
        undelivered = await notify_outbox.drain()  # the trail still refuses: it stays owed, nothing is lost
        # A restart: whatever this process kept in memory is gone. The owed event is on the outbox row.
        governance._pending.clear()
        monkeypatch.setattr(audit, "insert_one", real)
        await db.notify_outbox.update_many({"channel": business_events.OWED_CHANNEL},
                                           {"$set": {"next_at": _ago(minutes=1), "lease_until": None}})
        delivered = await notify_outbox.drain()  # the fresh worker's outbox pass
        # A delivery whose "sent" mark was lost runs again: the entry's unique id makes it a no-op.
        await business_events._write_owed(None, owed[0]["payload"])
        return (first.status_code, first.json().get("status"), again.status_code, await _report(db, "ct-event"),
                owed, undelivered, delivered, await _events(db, "ct-event"))

    first, status, again, kept, owed, undelivered, delivered, written = run(monkeypatch, _with_trail(scenario))
    assert (first, status, again) == (200, "pending", 200)
    assert calls == [VIN]  # one supplier call, never a second
    assert kept["status"] == "pending" and kept["ack"]["client_guid"] == "guid-1" and "reconcile" not in kept
    assert len(owed) == 1 and owed[0]["payload"]["entry"]["details"]["written_after_commit"] is True
    assert (undelivered, delivered) == (0, 1)
    assert len(written) == 1 and written[0]["details"]["written_after_commit"] is True


def test_a_failed_order_write_after_acceptance_is_kept_to_reconcile_and_never_sent_again(monkeypatch):
    calls: list = []
    _supplier(monkeypatch, calls)

    async def scenario(api, tokens, db):
        a = auth(tokens["a"])
        await _car(db, "ct-write")
        subs = db.submissions
        real = subs.update_one
        failed = []

        async def refuse_first_store(query, update, *args, **kw):
            stored = (update.get("$set") or {}).get("reports.kredo_cartrust")
            if isinstance(stored, dict) and stored.get("status") == "pending" and "reconcile" not in stored and not failed:
                failed.append(1)
                raise ConnectionError("database connection lost")
            return await real(query, update, *args, **kw)
        monkeypatch.setattr(subs, "update_one", refuse_first_store)
        first = await _order(api, a, "ct-write")
        monkeypatch.setattr(subs, "update_one", real)
        kept = await _report(db, "ct-write")
        # A day later, past its check deadline too (#1449), the supplier still hasn't called back: an ordinary pending
        # order may be re-ordered, this one not.
        await subs.update_one({"id": "ct-write"}, {"$set": {"reports.kredo_cartrust.ordered_at": _ago(hours=25),
                                                            "reports.kredo_cartrust.hold.deadline_at": _ago(hours=24)}})
        later = await _order(api, a, "ct-write")
        paid_before_control = list(calls)
        events = await _events(db, "ct-write")
        # The control: the same aged pending order without the mark is ordered again (Kredo never called back).
        await subs.update_one({"id": "ct-write"}, {"$unset": {"reports.kredo_cartrust.reconcile": ""}})
        control = await _order(api, a, "ct-write")
        return failed, first.status_code, first.json(), kept, later.status_code, paid_before_control, events, control.status_code

    failed, code, body, kept, later, paid_before_control, events, control = run(monkeypatch, _with_trail(scenario))
    assert failed == [1] and code == 200 and body["status"] == "pending"
    assert "reconcile" not in body["report"]  # the dealer's view stays the allowlisted one
    assert kept["status"] == "pending" and kept["ack"]["client_guid"] == "guid-1"
    assert kept["reconcile"]["error"] == "ConnectionError"
    assert later == 200 and paid_before_control == [VIN]  # the retry pays nothing
    assert len(events) == 1 and events[0]["details"]["reconcile"] is True
    assert control == 200 and len(calls) == 2


def test_a_lost_commit_answer_writes_nothing_more_and_one_event(monkeypatch):
    """The first store commits, then its answer is lost (the connection drops after COMMIT). Recovery finds this
    order's acknowledgement already stored and writes nothing: one event, no reconcile mark."""
    calls: list = []
    _supplier(monkeypatch, calls)

    async def scenario(api, tokens, db):
        from core import business_events
        a = auth(tokens["a"])
        await _car(db, "ct-lost")
        real = business_events.change
        lost = []

        @contextlib.asynccontextmanager
        async def commit_then_lose_the_answer(*cols):
            async with real(*cols):
                yield
            if not lost:
                lost.append(1)
                raise ConnectionError("connection lost after COMMIT")
        monkeypatch.setattr(business_events, "change", commit_then_lose_the_answer)
        first = await _order(api, a, "ct-lost")
        monkeypatch.setattr(business_events, "change", real)
        return lost, first.status_code, first.json(), await _report(db, "ct-lost"), await _events(db, "ct-lost")

    lost, code, body, kept, events = run(monkeypatch, _with_trail(scenario))
    assert lost == [1] and code == 200 and body["status"] == "pending" and calls == [VIN]
    assert kept["status"] == "pending" and kept["ack"]["client_guid"] == "guid-1" and "reconcile" not in kept
    assert len(events) == 1 and "reconcile" not in events[0]["details"]


def test_a_sent_order_is_never_released_even_when_every_later_write_fails(monkeypatch):
    """The supplier accepts, then the first store and all three reconciliation writes fail. The claim keeps its
    `dispatched_at`, written before the call, so a fresh request six minutes later sends nothing."""
    calls: list = []
    _supplier(monkeypatch, calls)

    async def scenario(api, tokens, db):
        a = auth(tokens["a"])
        await _car(db, "ct-all")
        subs = db.submissions
        real = subs.update_one
        refused = []

        async def refuse_every_store(query, update, *args, **kw):
            stored = (update.get("$set") or {}).get("reports.kredo_cartrust")
            if isinstance(stored, dict) and stored.get("status") == "pending":
                refused.append(1)
                raise ConnectionError("database connection lost")
            return await real(query, update, *args, **kw)
        monkeypatch.setattr(subs, "update_one", refuse_every_store)
        first = await _order(api, a, "ct-all")
        monkeypatch.setattr(subs, "update_one", real)
        left = await _report(db, "ct-all")
        await subs.update_one({"id": "ct-all"}, {"$set": {"reports.kredo_cartrust.ordered_at": _ago(minutes=6)}})
        later = await _order(api, a, "ct-all")
        return len(refused), first.status_code, left, later.status_code, later.json(), await _events(db, "ct-all")

    refused, code, left, later, body, events = run(monkeypatch, _with_trail(scenario))
    assert refused == 4 and code == 200
    assert left["status"] == "ordering" and left.get("dispatched_at")
    assert later == 200 and body["status"] == "ordering" and calls == [VIN]  # supplier call one only
    assert events == []  # nothing was stored, so nothing is named; the error log tells staff


def test_an_unknown_outcome_is_kept_and_a_refusal_is_released(monkeypatch):
    """After the call goes out: a timeout or a supplier error may have been accepted, so the order is kept for staff
    and never sent again; a refusal (4xx) provably wasn't, so the order may be placed again."""
    from services.kredo_client import KredoAPIError
    calls: list = []

    def fail(n):
        if n == 1:
            raise KredoAPIError("timed out", upstream_status=0)
        if n == 2:
            raise KredoAPIError("bad request", upstream_status=422)
    _supplier(monkeypatch, calls, fail)

    async def scenario(api, tokens, db):
        a = auth(tokens["a"])
        await _car(db, "ct-unknown")
        await _car(db, "ct-refused")
        unknown = await _order(api, a, "ct-unknown")
        kept = await _report(db, "ct-unknown")
        await db.submissions.update_one({"id": "ct-unknown"}, {"$set": {"reports.kredo_cartrust.ordered_at": _ago(minutes=6)}})
        unknown_later = await _order(api, a, "ct-unknown")
        refused = await _order(api, a, "ct-refused")
        released = await _report(db, "ct-refused")
        refused_again = await _order(api, a, "ct-refused")
        return unknown.status_code, kept, unknown_later.status_code, refused.status_code, released, refused_again.status_code

    unknown, kept, unknown_later, refused, released, refused_again = run(monkeypatch, _with_trail(scenario))
    assert unknown == 502 and kept["status"] == "ordering" and kept.get("dispatched_at")
    assert kept["reconcile"]["reason"] == "sent, outcome unknown"
    assert unknown_later == 200  # answered with the report as it is, nothing sent
    assert refused == 502 and released == {} and refused_again == 200
    assert calls == [VIN, VIN, VIN]  # the unknown one once; the refused one, then its retry


def _watch_cold_opens_in_transactions(monkeypatch) -> list:
    """Every table opened for the first time while a transaction holds a connection: each needs a second pooled
    connection, which a busy pool may not have (docstore.prepare's contract, #326 review 3)."""
    import docstore
    seen: list = []
    real = docstore.Collection._conn_pool

    async def watched(self):
        if not self._ready and docstore._TX_CONN.get() is not None:
            seen.append(self.name)
        return await real(self)
    monkeypatch.setattr(docstore.Collection, "_conn_pool", watched)
    return seen


def test_paid_reports_open_every_table_before_their_transaction_with_billing_on(monkeypatch):
    """Billing on, every table the stored answer, its charge and its (owed) event touch cold, and the event made to
    fail so the outbox is used: no table is first opened inside the transaction, on any paid report route."""
    from routes import kredo_vin_history, vin_reports
    for k, v in {"BILLING_ENABLED": "true", "LAGO_API_URL": "https://lago.test", "LAGO_API_KEY": "test-api-key"}.items():
        monkeypatch.setenv(k, v)
    calls: list = []

    class Supplier:
        async def vin_history(self, vin):
            calls.append(vin)
            return {"claim-history": {"result": {"claim": [{}]}}}  # one claim: a report with something in it

    for module in (kredo_vin_history, vin_reports):
        monkeypatch.setattr(module, "get_kredo_client", Supplier)

    async def scenario(api, tokens, db):
        from billing import capture as billing_capture
        a = auth(tokens["a"])
        await _car(db, "ct-hist")
        audit = db["audit_events"]
        real = audit.insert_one

        async def refuse(doc, *args, **kw):
            if doc.get("op") == "event" and doc.get("event") == "report.ordered":
                raise ConnectionError("audit table unreachable")
            return await real(doc, *args, **kw)
        monkeypatch.setattr(audit, "insert_one", refuse)
        cold = ("notify_outbox", "report_orders", "vin_report_orders", *billing_capture.tables())
        assert billing_capture.tables()  # billing is on: its tables are part of the write
        seen = _watch_cold_opens_in_transactions(monkeypatch)
        codes = []
        for call in (lambda: api.post("/api/vin-reports/order", headers=a, json={
                         "make": "VW", "vin": VIN, "report_type": "vin_history", "request_id": "cold-order-1"}),
                     lambda: api.post("/api/kredo/vin-history", headers=a, json={"vin": VIN, "submission_id": "ct-hist"})):
            for name in cold:
                db[name]._ready = False  # as in a process that has not used them yet
            codes.append((await call()).status_code)
        monkeypatch.setattr(audit, "insert_one", real)
        owed = await db.notify_outbox.count_documents({"channel": "audit_event"})
        return codes, list(seen), owed

    codes, seen, owed = run(monkeypatch, _with_trail(scenario))
    assert codes == [200, 200] and len(calls) == 2
    assert seen == []  # nothing opened inside a transaction
    assert owed == 2   # both events owed through the (cold) outbox


def test_the_watch_sees_a_cold_open_inside_a_transaction(monkeypatch):
    """The check above can fail: a table first used inside a transaction is seen."""
    async def scenario(api, tokens, db):
        import docstore
        seen = _watch_cold_opens_in_transactions(monkeypatch)
        db["billing_state"]._ready = False
        async with docstore.transaction(db):
            await db["billing_state"].find_one({"id": "nothing"})
        return seen

    assert run(monkeypatch, scenario) == ["billing_state"]


# ---- #1499: an order that was never sent is released, and one that was never answered loses nothing ----

def _real_client(monkeypatch, answer):
    """The real supplier client over a pretend network: `answer(request)` answers or raises."""
    import httpx
    from routes import cartrust
    from services.kredo_client import KredoClient
    client = KredoClient(base_url="https://example.invalid", api_key="k", username="u", password="p")
    client._http = httpx.AsyncClient(base_url="https://example.invalid", transport=httpx.MockTransport(answer))
    monkeypatch.setattr(cartrust, "get_kredo_client", lambda: client)


def test_an_order_whose_sign_in_or_connection_failed_was_never_sent_and_is_released(monkeypatch):
    import httpx
    down, orders = {"at": "/auth"}, []

    def answer(request):
        path = request.url.path
        if down["at"] and path.endswith(down["at"]):
            raise httpx.ConnectError("no route", request=request)
        if path.endswith("/auth"):
            return httpx.Response(200, json={"authorizationToken": "t"})
        orders.append(path)
        return httpx.Response(200, json={"client_guid": "g-1"})
    _real_client(monkeypatch, answer)

    async def scenario(api, tokens, db):
        a = auth(tokens["a"])
        await _car(db, "ct-auth")
        out = []
        for where in ("/auth", "/cartrust_pdf", None):
            down["at"] = where
            r = await _order(api, a, "ct-auth")
            out.append((r.status_code, (await _report(db, "ct-auth")).get("status")))
        return out, await db.audit_findings.count_documents({"rule": "ownership_order_unknown"})

    out, findings = run(monkeypatch, _with_trail(scenario))
    assert out == [(502, None), (502, None), (200, "pending")]
    assert len(orders) == 1 and findings == 0


def test_an_unanswered_order_is_told_as_it_is_and_its_report_still_finds_the_car_charged_once(monkeypatch):
    """The supplier accepts, but its answer is lost. Our reference was stored first, so the dealer reads that it isn't
    confirmed (never that it was ordered or failed), nothing is sent again, staff are told, and the report completes the
    car when it arrives."""
    import httpx
    import json as _json
    sent: list = []

    def answer(request):
        if request.url.path.endswith("/auth"):
            return httpx.Response(200, json={"authorizationToken": "t"})
        sent.append(_json.loads(request.content)["client_guid"])
        raise httpx.ReadTimeout("no answer", request=request)
    _real_client(monkeypatch, answer)
    charged: list = []

    async def scenario(api, tokens, db):
        from routes import cartrust

        async def charge(*args, **_k):
            charged.append(args[:2])

        async def pdf(_ref, _url):
            return {"pdf_b64": "JVBERi0=", "size_bytes": 5}
        monkeypatch.setattr(cartrust.billing_capture, "report", charge)
        monkeypatch.setattr(cartrust, "_fetch_and_host_cartrust_pdf", pdf)
        monkeypatch.setattr(cartrust, "_verify_cartrust_signature", lambda *a, **k: True)
        monkeypatch.setenv("KREDO_API_KEY", "test-key")
        a = auth(tokens["a"])
        await _car(db, "ct-lostanswer")
        first = await _order(api, a, "ct-lostanswer")
        again = await _order(api, a, "ct-lostanswer")
        status = (await api.get("/api/kredo/cartrust/status/ct-lostanswer", headers=a)).json()
        told = (await db.audit_findings.count_documents({"rule": "ownership_order_unknown"}),
                await db.notify_outbox.count_documents({"channel": "email"}))
        done = []
        for ts in ("2000", "2001"):
            done.append((await api.post("/api/kredo/cartrust/callback", headers={
                cartrust.CARTRUST_HMAC_HEADER: "s", cartrust.CARTRUST_TIMESTAMP_HEADER: ts}, json={
                "vin": VIN, "client_guid": sent[0], "download_url": "https://k/r.pdf", "status": "completed"})).json())
        after = (await api.get("/api/kredo/cartrust/status/ct-lostanswer", headers=a)).json()
        return first, again.json(), status, told, done, await _report(db, "ct-lostanswer"), after

    first, again, status, told, done, report, after = run(monkeypatch, _with_trail(scenario))
    assert first.status_code == 502 and "isn't confirmed" in first.json()["detail"]
    assert len(sent) == 1
    assert again["ownership_unconfirmed"] is True and status["ownership_unconfirmed"] is True
    assert "client_guid" not in str(again) + str(status) and "reconcile" not in str(again) + str(status)
    assert told == (1, 1)
    assert [d["status"] for d in done] == ["completed", "completed"]
    assert report["status"] == "completed" and report["ack"]["client_guid"] == sent[0]
    assert "ownership_unconfirmed" not in after and after["status"] == "completed"
    assert charged == [("kredo_cartrust", sent[0])]


def test_a_report_that_arrives_before_the_suppliers_answer_is_never_written_over(monkeypatch):
    from routes import cartrust
    monkeypatch.setenv("KREDO_API_KEY", "test-key")

    async def scenario(api, tokens, db):
        async def pdf(_ref, _url):
            return {"pdf_b64": "JVBERi0=", "size_bytes": 5}
        monkeypatch.setattr(cartrust, "_fetch_and_host_cartrust_pdf", pdf)
        monkeypatch.setattr(cartrust, "_verify_cartrust_signature", lambda *a, **k: True)

        class Quick:
            async def order_cartrust_pdf(self, **kw):
                r = await api.post("/api/kredo/cartrust/callback", headers={
                    cartrust.CARTRUST_HMAC_HEADER: "s", cartrust.CARTRUST_TIMESTAMP_HEADER: "2000"}, json={
                    "vin": VIN, "client_guid": kw["client_guid"], "download_url": "https://k/r.pdf"})
                assert r.json()["status"] == "completed", r.text
                return {"client_guid": kw["client_guid"]}
        monkeypatch.setattr(cartrust, "get_kredo_client", Quick)
        await _car(db, "ct-quick")
        r = await _order(api, auth(tokens["a"]), "ct-quick")
        return r.json(), await _report(db, "ct-quick"), await _events(db, "ct-quick")

    body, report, events = run(monkeypatch, _with_trail(scenario))
    assert body["status"] == "completed" and report["status"] == "completed" and report["pdf_b64"]
    assert len(events) == 1


async def _aged(db, sub_id: str, **by) -> str:
    """The car's stored accident history as if the supplier had answered that long ago; its new `cached_at`."""
    at = _ago(**by)
    await db.submissions.update_one({"id": sub_id}, {"$set": {"reports.kredo_vin_history.fetched_at": at}})
    return at


def test_an_admin_never_reaches_the_supplier_for_an_accident_history(monkeypatch):
    """#1519 review: only a request with a car stopped at the stored answer, so an admin's without one paid."""
    from routes import kredo_vin_history as kv
    calls: list = []

    class Supplier:
        async def vin_history(self, vin):
            calls.append(vin)
            return {"claim-history": {"result": {"claim": [{"@id": "1"}]}}}
    monkeypatch.setattr(kv, "get_kredo_client", Supplier)

    async def scenario(api, tokens, db):
        a, admin = auth(tokens["a"]), auth(tokens["admin"])
        await _car(db, "h1")
        ask = lambda who, **body: api.post("/api/kredo/vin-history", headers=who, json={"vin": VIN, **body})  # noqa: E731
        no_car = [(await ask(who, **more)).status_code for who in (admin, a)
                  for more in ({}, {"cache_only": True}, {"cache_only": False, "refresh": True, "seen": "x"}, {"submission_id": ""})]
        missed = [(await ask(admin, submission_id="h1", **more)).json() for more in ({}, {"cache_only": False}, {"refresh": True})]
        missed.append((await ask(a, submission_id="h1", cache_only=True)).json())
        assert calls == [] and await db.report_orders.count_documents({}) == 0
        assert (await ask(a, submission_id="h1")).json()["source"] == "kredo" and calls == [VIN]
        seen = await _aged(db, "h1", days=2)
        held = [(await ask(admin, submission_id="h1", refresh=True, seen=seen)).json(),
                (await ask(a, submission_id="h1", cache_only=True, refresh=False)).json()]
        return no_car, missed, held, seen

    no_car, missed, held, seen = run(monkeypatch, scenario)
    assert no_car == [400] * 8
    assert [(r["result"], r["source"]) for r in missed] == [(None, "cache")] * 4
    assert [(r["result"]["claim_count"], r["source"], r["cached_at"]) for r in held] == [(1, "cache", seen)] * 2
    assert calls == [VIN]


def test_accident_history_is_paid_for_once_and_only_ever_for_the_cars_own_vin(monkeypatch):
    """M2 and M3 (#1499): the app asked for a refresh on every order, so a repeat after a lost reply paid and was charged
    again; and the VIN came from the request, so another car's history could be stored on this one."""
    import asyncio
    from routes import kredo_vin_history as kv
    calls: list = []

    class Supplier:
        async def vin_history(self, vin):
            calls.append(vin)
            await asyncio.sleep(0.2)
            return {"claim-history": {"result": {"claim": [{"@id": "1"}]}}}
    monkeypatch.setattr(kv, "get_kredo_client", Supplier)

    async def scenario(api, tokens, db):
        a = auth(tokens["a"])
        await _car(db, "h1")
        ask = lambda **more: api.post("/api/kredo/vin-history", headers=a, json={  # noqa: E731
            "submission_id": "h1", "refresh": True, **more})
        other = [(await ask(vin="WAUZZZ8V7GA012345", **more)).status_code for more in ({}, {"cache_only": True})]
        assert other == [400, 400] and calls == []  # another car's VIN never reaches the supplier (#1509)
        both = await asyncio.gather(ask(), ask())
        retry = await ask()
        same_day = [await ask(seen=retry.json()["cached_at"]), await ask(seen=await _aged(db, "h1", hours=23, minutes=59))]
        assert [r.json()["source"] for r in same_day] == ["cache", "cache"] and calls == [VIN], calls
        first = await _aged(db, "h1", days=1)
        renewed = await asyncio.gather(ask(seen=first), ask(seen=first))
        repeat = await ask(seen=first)
        await db.submissions.insert_one({"id": "h2", "dealership_id": "DA", "dealer_id": "ua", "vin": "TBC", "created_at": RECENT})
        no_vin = await ask(submission_id="h2")
        return (both, retry.json(), renewed, repeat.json(), no_vin.status_code,
                await db.report_orders.find({}, {"_id": 0, "vin": 1, "submission_id": 1}).to_list(None))

    both, retry, renewed, repeat, no_vin, rows = run(monkeypatch, scenario)
    assert sorted(r.status_code for r in both) == [200, 409] and retry["source"] == "cache" and retry["vin"] == VIN
    assert sorted(r.status_code for r in renewed) == [200, 409] and repeat["source"] == "cache"
    assert calls == [VIN, VIN], calls  # the order, and the one refresh asked for a day later (#1509)
    assert no_vin == 400 and rows == [{"vin": VIN, "submission_id": "h1"}]


def test_a_factory_options_order_that_was_interrupted_can_be_finished(monkeypatch):
    """M4 (#1499): an order cut off mid-call, or whose answer couldn't be saved, stayed "processing" and refused every
    later order. The answer already paid for is used; only an order that was cut off is sent again; charged once."""
    from billing import capture
    from services import outvin_client
    calls, charged = [], []

    async def fetch(vin):
        calls.append(vin)
        return {"status": "ok", "make": "VW", "options": [{"code": "A1", "description": "Tow bar"}]}

    async def record(key, *args, **kw):
        charged.append(key)
        return True
    monkeypatch.setattr(outvin_client, "configured", lambda: True)
    monkeypatch.setattr(outvin_client, "fetch_outvin_spec", fetch)

    async def scenario(api, tokens, db):
        a = auth(tokens["a"])
        await _car(db, "f1")
        await _car(db, "f2")
        order = lambda sub: api.post(f"/api/submissions/{sub}/reports", headers=a, json={"type": "outvin_spec"})  # noqa: E731
        shown = lambda sub: api.get(f"/api/submissions/{sub}/reports", headers=a)  # noqa: E731
        coll = db.report_orders
        real = coll.update_one

        async def refuse(q, u, *args, **kw):
            if (u.get("$set") or {}).get("status") == "delivered":
                raise ConnectionError("database hiccup")
            return await real(q, u, *args, **kw)
        monkeypatch.setattr(coll, "update_one", refuse)
        failed = await order("f1")
        monkeypatch.setattr(coll, "update_one", real)
        assert failed.status_code == 503 and "order it again" in failed.text and "hiccup" not in failed.text
        car = await db.submissions.find_one({"id": "f1"}, {"_id": 0})
        assert "outvin_spec" not in car  # not delivered, so not shown for nothing either
        assert (await shown("f1")).json()["reports"] == []
        states = {s["code"]: s["state"] for s in (await api.get("/api/submissions/f1/trust-report/sections", headers=a)).json()["sections"]}
        assert states["spec"] == "available"
        monkeypatch.setattr(capture, "report", record)
        again = await order("f1")
        assert again.status_code == 200 and calls == [VIN], (again.text, calls)
        assert (await order("f1")).status_code == 409
        assert (await db.submissions.find_one({"id": "f1"}))["outvin_spec"]["options"][0]["code"] == "A1"
        rows = await db.report_orders.find({"submission_id": "f1"}, {"_id": 0}).to_list(None)
        assert len(rows) == 1 and rows[0]["status"] == "delivered" and "answer" not in rows[0]

        # Cut off mid-call: refused while the call may still be running, taken over by one request afterwards.
        row = {"id": "o-cut", "submission_id": "f2", "type": "outvin_spec", "status": "processing", "ordered_at": _ago(minutes=2)}
        await db.report_orders.insert_one(row)
        assert (await order("f2")).status_code == 409 and len((await shown("f2")).json()["reports"]) == 1
        await db.report_orders.update_one({"id": "o-cut"}, {"$set": {"ordered_at": _ago(minutes=11)}})
        assert (await shown("f2")).json()["reports"] == []
        import asyncio
        two = await asyncio.gather(order("f2"), order("f2"))
        assert sorted(r.status_code for r in two) == [200, 409] and calls == [VIN, VIN]
        assert charged == ["outvin_spec", "outvin_spec"]
        assert [o["status"] for o in (await shown("f2")).json()["reports"]] == ["delivered"]
    run(monkeypatch, scenario)


def test_an_unanswered_order_from_the_vin_reports_page_is_kept_and_never_paid_for_twice(monkeypatch):
    """M6 (#1499): a lost answer, or a failed save after the supplier accepted, was marked failed. The dealer ordered
    again at once, and the first report matched nothing."""
    import httpx
    from routes import cartrust, vin_reports
    monkeypatch.setenv("KREDO_API_KEY", "test-key")
    sent: list = []
    how = {"lost": True}

    class Supplier:
        async def order_cartrust_pdf(self, **kw):
            sent.append(kw["client_guid"])
            if how["lost"]:
                raise cartrust.KredoAPIError("no answer") from httpx.ReadTimeout("no answer")
            return {"client_guid": kw["client_guid"]}
    monkeypatch.setattr(vin_reports, "get_kredo_client", Supplier)
    monkeypatch.setattr(cartrust, "_verify_cartrust_signature", lambda *a, **k: True)

    async def scenario(api, tokens, db):
        async def pdf(_ref, _url):
            return {"pdf_b64": "JVBERi0=", "size_bytes": 5}
        monkeypatch.setattr(cartrust, "_fetch_and_host_cartrust_pdf", pdf)
        a = {**auth(tokens["a"]), "Accept": "application/json; view=summary"}

        def order(vin, press):
            return api.post("/api/vin-reports/order", headers=a, json={
                "make": "Volkswagen", "vin": vin, "report_type": "kredo_cartrust", "registration_number": "CA123456",
                "mileage": 90000, "request_id": press})

        async def arrive(guid, vin, ts):
            return (await api.post("/api/kredo/cartrust/callback", headers={
                cartrust.CARTRUST_HMAC_HEADER: "s", cartrust.CARTRUST_TIMESTAMP_HEADER: ts}, json={
                "vin": vin, "client_guid": guid, "download_url": "https://k/r.pdf", "status": "completed"})).json()
        first = await order(VIN, "press-0001")
        # Long after the usual wait, while nobody has released it, the VIN still can't be ordered again.
        await db.vin_report_orders.update_one({"vin": VIN}, {"$set": {"ordered_at": _ago(days=2), "ownership_starts_at": _ago(days=2)}})
        again = await order(VIN, "press-0002")
        listed = (await api.get("/api/vin-reports/mine", headers=a)).json()["orders"]
        staff = (await api.get("/api/operations/ownership/unresolved", headers=auth(tokens["admin"]))).json()
        told = await db.audit_findings.count_documents({"rule": "ownership_order_unknown"})
        arrived = await arrive(sent[0], VIN, "2000")
        done = (await api.get("/api/vin-reports/mine", headers=a)).json()["orders"]

        # The supplier accepts, and storing its answer fails.
        how["lost"] = False
        other = VIN[:-1] + "2"
        orders = db["vin_report_orders"]
        real = orders.update_one

        async def refuse(match, change, *args, **kw):
            if "kredo_ack" in (change.get("$set") or {}):
                raise ConnectionError("database unreachable")
            return await real(match, change, *args, **kw)
        monkeypatch.setattr(orders, "update_one", refuse)
        unsaved = await order(other, "press-0003")
        monkeypatch.setattr(orders, "update_one", real)
        late = await arrive(sent[-1], other, "2001")
        return first, again.status_code, listed, staff, told, arrived, done, unsaved.json(), late

    first, again, listed, staff, told, arrived, done, unsaved, late = run(monkeypatch, _with_trail(scenario))
    assert first.status_code == 200 and first.json()["order"]["status"] == "pending"
    assert first.json()["order"]["ownership_unconfirmed"] is True and "reconcile" not in str(first.json())
    assert again == 409 and len(sent) == 2
    assert [(o["status"], o["ownership_unconfirmed"]) for o in listed] == [("pending", True)]
    assert [(o["kind"], o["client_guid"]) for o in staff["orders"]] == [("vin", sent[0])] and told == 1
    assert arrived["status"] == "completed" and [o["status"] for o in done] == ["completed"]
    assert "ownership_unconfirmed" not in done[0]
    assert unsaved["order"]["ownership_unconfirmed"] is True and late["status"] == "completed"


def _refuse_once_ready(monkeypatch, coll, field: str, value):
    """The write that would deliver a report fails, as when the database goes away; the others go through."""
    real = coll.update_one

    async def refuse(match, change, *args, **kw):
        if (change.get("$set") or {}).get(field) == value:
            raise ConnectionError("database hiccup")
        return await real(match, change, *args, **kw)
    monkeypatch.setattr(coll, "update_one", refuse)
    return lambda: monkeypatch.setattr(coll, "update_one", real)


def test_a_vin_report_that_couldnt_be_saved_is_delivered_by_the_next_order_and_charged_once(monkeypatch):
    """#1499: the supplier was paid, storing the answer failed, and the order stayed "Processing" for good on the VIN
    Reports page. Ordering again paid again. M4's fault, on the other page."""
    from billing import capture
    from routes import vin_reports
    calls: list = []
    charged: list = []
    answers = {
        "vin_history": {"claim-history": {"result": {"claim": [{"@id": "1", "vehicle": {"mileage": 91000}}]}}},
        "kredo_service_history": {"reports": {"history": {"title": "Service history", "sections": [
            {"title": "Services", "rows": [{"label": "Service at", "value": "45 000 km"}]}]}}},
        "outvin": {"status": "ok", "make": "BMW", "model": "330i", "options": [{"code": "A1", "description": "Tow bar"}]}}

    class Supplier:
        async def vin_history(self, vin):
            calls.append("vin_history")
            return answers["vin_history"]

        async def service_history(self, vin, **kw):
            calls.append("kredo_service_history")
            return answers["kredo_service_history"]

    async def spec(vin):
        calls.append("outvin")
        return answers["outvin"]

    async def charge(kind, order_id, *args):
        charged.append((kind, order_id))
        return True
    monkeypatch.setattr(vin_reports, "get_kredo_client", Supplier)
    monkeypatch.setattr(vin_reports, "outvin_configured", lambda: True)
    monkeypatch.setattr(vin_reports, "fetch_outvin_spec", spec)
    monkeypatch.setattr(capture, "report", charge)

    async def scenario(api, tokens, db):
        a, admin = auth(tokens["a"]), auth(tokens["admin"])
        short = {**a, "Accept": "application/json; view=summary"}

        def order(kind, press, headers=short):
            return api.post("/api/vin-reports/order", headers=headers, json={
                "make": "BMW", "vin": VIN, "report_type": kind, "request_id": press})
        for kind in answers:
            calls.clear()
            charged.clear()
            restore = _refuse_once_ready(monkeypatch, db.vin_report_orders, "status", "completed")
            lost = await order(kind, f"{kind[:5].replace('_', '-')}-press-1")
            restore()
            assert lost.status_code == 503 and "order it again" in lost.text and "hiccup" not in lost.text, lost.text
            assert charged == []

            # Read by anyone, in the list, on its own and by its press, it failed and says why. Never "Processing".
            row = await db.vin_report_orders.find_one({"report_type": kind}, {"_id": 0})
            seen = [next(o for o in (await api.get("/api/vin-reports/mine", headers=h)).json()["orders"] if o["id"] == row["id"])
                    for h in (short, a, admin)]
            seen += [(await api.get(f"/api/vin-reports/{row['id']}", headers=h)).json()["order"] for h in (a, admin)]
            seen.append((await api.get(f"/api/vin-reports/request/{kind[:5].replace('_', '-')}-press-1", headers=short)).json()["order"])
            for o in seen:
                assert o["status"] == "failed" and "couldn't be saved" in o["error"] and "won't be charged twice" in o["error"], o
                assert "answer" not in o and not o.get("result_data"), o
            assert (await api.get(f"/api/vin-reports/{row['id']}/pdf", headers=a)).status_code == 400

            # Someone else's order for that VIN is their own: never this answer.
            theirs = await order(kind, f"{kind[:5].replace('_', '-')}-press-1", auth(tokens["b"]))
            assert theirs.status_code == 200 and theirs.json()["order"]["id"] != row["id"] and calls == [kind, kind]

            again = await order(kind, f"{kind[:5].replace('_', '-')}-press-2")
            assert again.status_code == 200 and calls == [kind, kind], (again.text, calls)
            assert again.json()["order"]["id"] == row["id"] and again.json()["order"]["status"] == "completed"
            assert charged == [(kind, theirs.json()["order"]["id"]), (kind, row["id"])]
            rows = await db.vin_report_orders.find({"user_id": "ua", "report_type": kind}, {"_id": 0}).to_list(None)
            assert len(rows) == 1 and rows[0]["result_data"] and "answer" not in rows[0]

            # Both presses are that order for good: asked again once the day is over, neither buys another (#1519 review).
            await db.vin_report_orders.update_one({"id": row["id"]}, {"$set": {"ordered_at": _ago(hours=24, minutes=1)}})
            for n in (1, 2):
                press = f"{kind[:5].replace('_', '-')}-press-{n}"
                looked = (await api.get(f"/api/vin-reports/request/{press}", headers=short)).json()["order"]
                sent = (await order(kind, press)).json()
                assert looked["id"] == sent["order"]["id"] == row["id"] and sent["replayed"] is True
            assert calls == [kind, kind] and len(charged) == 2
            assert (await api.get(f"/api/vin-reports/{row['id']}", headers=a)).json()["order"]["result_data"]
    run(monkeypatch, scenario)


def test_trying_the_same_press_again_delivers_the_vin_report_that_couldnt_be_saved(monkeypatch):
    """#1499: "Try again" sends the same press. Its order is finished with the answer it has, not only read back."""
    from routes import vin_reports
    calls: list = []

    class Supplier:
        async def vin_history(self, vin):
            calls.append(vin)
            return {"claim-history": {"result": {"claim": [{"@id": "1"}]}}}
    monkeypatch.setattr(vin_reports, "get_kredo_client", Supplier)

    async def scenario(api, tokens, db):
        order = lambda vin=VIN: api.post("/api/vin-reports/order", headers=auth(tokens["a"]), json={  # noqa: E731
            "make": "BMW", "vin": vin, "report_type": "vin_history", "request_id": "press-0001"})
        restore = _refuse_once_ready(monkeypatch, db.vin_report_orders, "status", "completed")
        lost = await order()
        restore()
        other = await order(VIN[:-1] + "2")
        done = await order()
        repeat = await order()
        return lost.status_code, other.status_code, done.json(), repeat.json()

    lost, other, done, repeat = run(monkeypatch, scenario)
    assert lost == 503 and other == 409  # the press still belongs to its own VIN
    assert done["order"]["status"] == "completed" and "replayed" not in done
    assert repeat["replayed"] is True and repeat["order"]["id"] == done["order"]["id"]
    assert calls == [VIN]


def test_a_vin_report_cut_off_mid_call_stops_processing_and_can_be_ordered_again(monkeypatch):
    """#1499: the server stopped while the supplier was answering. The order isn't "Processing" for ever, and one
    request takes it over. An ownership order waits for its report as before."""
    import asyncio
    from routes import vin_reports
    calls: list = []

    class Supplier:
        async def vin_history(self, vin):
            calls.append(vin)
            await asyncio.sleep(0.1)
            return {"claim-history": {"result": {"claim": [{"@id": "1"}]}}}
    monkeypatch.setattr(vin_reports, "get_kredo_client", Supplier)

    async def scenario(api, tokens, db):
        short = {**auth(tokens["a"]), "Accept": "application/json; view=summary"}
        base = {"user_id": "ua", "dealership_id": "DA", "make": "BMW", "vin": VIN, "status": "pending", "result_data": None}
        await db.vin_report_orders.insert_many([
            {**base, "id": "cut", "report_type": "vin_history", "report_label": "Accident & Claim History", "ordered_at": _ago(minutes=2)},
            {**base, "id": "owners", "report_type": "kredo_cartrust", "report_label": "Ownership", "ordered_at": _ago(minutes=20)}])

        async def listed():
            rows = (await api.get("/api/vin-reports/mine", headers=short)).json()["orders"]
            return {o["id"]: (o["status"], o.get("error")) for o in rows}
        during = await listed()
        await db.vin_report_orders.update_one({"id": "cut"}, {"$set": {"ordered_at": _ago(minutes=11)}})
        after = await listed()
        two = await asyncio.gather(*(api.post("/api/vin-reports/order", headers=short, json={
            "make": "BMW", "vin": VIN, "report_type": "vin_history", "request_id": f"press-000{n}"}) for n in (1, 2)))
        return during, after, two, await listed()

    during, after, two, done = run(monkeypatch, scenario)
    assert during["cut"] == ("pending", None)
    assert after["cut"][0] == "failed" and after["cut"][1].startswith("Accident & Claim History was cut off")
    assert "Nothing was charged" in after["cut"][1] and after["owners"][0] == "pending"
    assert [r.status_code for r in two] == [200, 200] and calls == [VIN]  # the second is told of the first's order
    assert {r.json()["order"]["id"] for r in two} == {"cut"} and sum("replayed" in r.json() for r in two) == 1
    assert set(done) == {"cut", "owners"} and done["cut"][0] == "completed"


def test_two_presses_at_once_buy_one_vin_report_and_one_charge(monkeypatch):
    """#1519 review: a second press, under its own key, bought the same report again while the first was on its way, and
    again after it finished. A supplier that couldn't answer is still asked again."""
    import asyncio
    from billing import capture
    from routes import vin_reports
    from services.kredo_client import KredoAPIError
    calls, charged, down = [], [], []

    class Supplier:
        async def vin_history(self, vin):
            calls.append(vin)
            await asyncio.sleep(0.2)
            if down:
                raise KredoAPIError("down")
            return {"claim-history": {"result": {"claim": [{"@id": "1"}]}}}

    async def charge(kind, order_id, *args):
        charged.append(order_id)
        return True
    monkeypatch.setattr(vin_reports, "get_kredo_client", Supplier)
    monkeypatch.setattr(capture, "report", charge)

    async def scenario(api, tokens, db):
        a = {**auth(tokens["a"]), "Accept": "application/json; view=summary"}
        press = lambda n, vin=VIN: api.post("/api/vin-reports/order", headers=a, json={  # noqa: E731
            "make": "BMW", "vin": vin, "report_type": "vin_history", "request_id": f"press-000{n}"})
        together = await asyncio.gather(press(1), press(2))
        later = await press(3)
        assert [r.status_code for r in (*together, later)] == [200] * 3
        assert len({r.json()["order"]["id"] for r in (*together, later)}) == 1 and calls == [VIN]
        assert charged == [later.json()["order"]["id"]] and later.json()["order"]["status"] == "completed"
        down.append(True)
        other = VIN[:-1] + "2"
        failed = await press(4, other)
        down.clear()
        again = await press(5, other)
        assert failed.status_code == 502 and again.status_code == 200 and calls == [VIN, other, other]
        assert await db.vin_report_orders.count_documents({}) == 3 and len(charged) == 2
    run(monkeypatch, scenario)


def _accident_supplier(monkeypatch, calls: list, charged: list) -> dict:
    """The accident lookup, answered; its charge, the last part of the save, fails while `out["fails"]` is set."""
    from billing import capture
    from routes import kredo_vin_history as kv
    out = {"fails": True}

    class Supplier:
        async def vin_history(self, vin):
            calls.append(vin)
            return {"claim-history": {"result": {"claim": [{"@id": str(len(calls)), "vehicle": {"mileage": 1000 * len(calls)}}]}}}

    async def charge(kind, key, *args):
        if out["fails"]:
            raise ConnectionError("database hiccup")
        charged.append(key)
        return True
    monkeypatch.setattr(kv, "get_kredo_client", Supplier)
    monkeypatch.setattr(capture, "report", charge)
    return out


def test_an_accident_report_that_couldnt_be_saved_is_used_by_the_next_order_and_charged_once(monkeypatch):
    """#1499: the supplier was paid, saving the answer failed, and the answer was gone: the next order paid again."""
    calls, charged = [], []
    saving = _accident_supplier(monkeypatch, calls, charged)

    async def scenario(api, tokens, db):
        a, admin, cover = auth(tokens["a"]), auth(tokens["admin"]), auth(tokens["b"])
        await db.users.update_one({"id": "ub"}, {"$set": {"is_cover_agent": True}})
        await _car(db, "h1")
        ask = lambda sub="h1", **more: api.post("/api/kredo/vin-history", headers=a, json={"submission_id": sub, **more})  # noqa: E731

        async def shown():
            """The car's reports, as its owner's list and page and a covering dealer's page carry them."""
            out = [(await api.get("/api/submissions/h1/reports", headers=a)).json()["reports"],
                   (await api.get("/api/submissions/h1", headers=a)).json()["submission"]["report_orders"]]
            page = await api.get("/api/cover/submissions/h1", headers=cover)
            assert page.status_code == 200, page.text
            return [*out, page.json()["report_orders"]]

        lost = await ask()
        assert lost.status_code == 503 and "won't be charged twice" in lost.text and "hiccup" not in lost.text, lost.text
        car = await db.submissions.find_one({"id": "h1"}, {"_id": 0})
        assert not car.get("reports") and charged == [] and await shown() == [[], [], []]
        states = {s["code"]: s["state"] for s in (await api.get("/api/submissions/h1/trust-report/sections", headers=a)).json()["sections"]}
        assert states["accident"] == "available"
        assert (await api.post("/api/kredo/vin-history", headers=admin, json={"submission_id": "h1"})).json()["result"] is None

        picked = await api.post("/api/submissions/h1/trust-report/sections", headers=a, json={"sections": ["accident"]})
        assert "order it again" in str(picked.json()) and calls == [VIN], picked.text  # not "isn't available right now"
        saving["fails"] = False
        done = await ask()
        assert done.status_code == 200 and calls == [VIN] and done.json()["result"]["claims"][0]["mileage_at_claim"] == 1000
        rows = await db.report_orders.find({"submission_id": "h1"}, {"_id": 0}).to_list(None)
        assert len(rows) == 1 and rows[0]["status"] == "delivered" and "answer" not in rows[0], rows
        assert charged == [rows[0]["id"]] and rows[0]["result_data"]["claim_count"] == 1
        assert [len(r) for r in await shown()] == [1, 1, 1]
        assert (await ask()).json()["source"] == "cache"

        # A refresh whose answer couldn't be saved: the report the car has stays, and the refresh finishes it.
        seen = await _aged(db, "h1", days=1)
        saving["fails"] = True
        assert (await ask(refresh=True, seen=seen)).status_code == 503
        assert [[(o["status"], "answer" in o) for o in r] for r in await shown()] == [[("delivered", False)]] * 3
        assert (await ask()).json()["cached_at"] == seen
        saving["fails"] = False
        renewed = (await ask(refresh=True, seen=seen)).json()
        assert calls == [VIN, VIN] and renewed["result"]["claims"][0]["mileage_at_claim"] == 2000
        assert charged == [rows[0]["id"], f"{rows[0]['id']}:{renewed['cached_at']}"]
        assert "answer" not in await db.report_orders.find_one({"submission_id": "h1"})

        # An answer for another VIN is never this car's.
        await _car(db, "h2")
        await db.report_orders.insert_one({"id": "o-h2", "submission_id": "h2", "type": "kredo_vin_history", "status": "interrupted",
                                           "answer": {"vin": "WVWZZZ6RZEY000999", "result_data": {"claims": []}, "fetched_at": RECENT}})
        assert (await ask("h2")).status_code == 200 and calls == [VIN] * 3
        assert (await db.report_orders.find_one({"id": "o-h2"}))["result_data"]["claim_count"] == 1
    run(monkeypatch, scenario)


def test_an_accident_report_that_was_saved_after_all_is_not_kept_as_a_second_one(monkeypatch):
    """The save commits and only its reply is lost: the car has its report, so nothing is kept for a later refresh."""
    from core import business_events
    calls, charged = [], []
    _accident_supplier(monkeypatch, calls, charged)["fails"] = False
    real = business_events.change

    @contextlib.asynccontextmanager
    async def commit_then_lose_the_answer(*cols):
        async with real(*cols):
            yield
        raise ConnectionError("connection lost after COMMIT")

    async def scenario(api, tokens, db):
        await _car(db, "h1")
        ask = lambda **more: api.post("/api/kredo/vin-history", headers=auth(tokens["a"]), json={"submission_id": "h1", **more})  # noqa: E731
        monkeypatch.setattr(business_events, "change", commit_then_lose_the_answer)
        lost = await ask()
        monkeypatch.setattr(business_events, "change", real)
        row = await db.report_orders.find_one({"submission_id": "h1"}, {"_id": 0})
        again = (await ask()).json()
        paid = list(calls)
        renewed = (await ask(refresh=True, seen=await _aged(db, "h1", days=1))).json()
        return lost.status_code, row, again, paid, renewed

    lost, row, again, paid, renewed = run(monkeypatch, scenario)
    assert lost == 503 and row["status"] == "delivered" and "answer" not in row
    assert again["source"] == "cache" and paid == [VIN] and charged[0] == row["id"]
    assert calls == [VIN, VIN] and renewed["result"]["claims"][0]["mileage_at_claim"] == 2000
