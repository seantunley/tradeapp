"""Named business events (#282): the actions the business runs on are on the audit trail by name, with a plain
summary and the values worth reporting on; every name emitted in code is listed; the list feeds the admin filter."""
import ast
import asyncio
import logging
import pathlib

from test_api_core import URL, auth, pytestmark, run  # noqa: F401  (pytestmark: skip without a database)

ROOT = pathlib.Path(__file__).resolve().parent.parent


def test_every_event_emitted_in_code_is_listed():
    from core.business_events import EVENTS
    emitted = set()
    for path in [*ROOT.glob("routes/*.py"), *ROOT.glob("core/*.py")]:
        for node in ast.walk(ast.parse(path.read_text())):
            if isinstance(node, ast.Call) and ast.unparse(node.func) in ("business_events.emit", "business_events.emit_paid", "business_events.viewed", "_viewed") and node.args:
                first = node.args[0]
                names = ([first.value] if isinstance(first, ast.Constant)
                         else [n.value for n in ast.walk(first) if isinstance(n, ast.Constant) and isinstance(n.value, str)
                               and "." in n.value and " " not in n.value])
                if isinstance(first, ast.JoinedStr):  # f"cover.{moved}": the three moves
                    names = ["cover.raised", "cover.reduced", "cover.renewed"]
                emitted.update(names)
    assert emitted - set(EVENTS) == set(), "emitted but not listed in core/business_events.EVENTS"
    assert len(emitted) >= 35
    assert set(EVENTS) - emitted == set(), "listed but never emitted"
    from core.business_events import RETIRED
    assert set(RETIRED) & (emitted | set(EVENTS)) == set(), "a retired event is emitted or listed as live (#638)"


def _with_trail(scenario):
    """The API harness serves requests without the audit trail: start it for the scenario."""
    async def wrapped(api, tokens, db):
        import docstore
        import governance
        governance._handler.early.clear()
        tasks = await governance.start(db)
        try:
            return await scenario(api, tokens, db)
        finally:
            for t in tasks:
                t.cancel()
            await asyncio.gather(*tasks, return_exceptions=True)
            docstore.AUDIT_HOOK = None
            logging.getLogger().removeHandler(governance._handler)
            governance._pending.clear()
    return wrapped


def test_covers_pricing_and_user_changes_are_named(monkeypatch):
    async def scenario(api, tokens, db):
        await db.users.update_one({"id": "ua"}, {"$set": {"is_cover_agent": True}})
        a, admin = auth(tokens["a"]), auth(tokens["admin"])
        codes = []
        for price in (90000, 95000, 88000, 88000):
            codes.append((await api.post("/api/submissions/sub-b/covers", headers=a, json={"price_zar": price})).status_code)
        codes.append((await api.post("/api/admin/dealers/ub/active", headers=admin, json={"active": False})).status_code)
        codes.append((await api.post("/api/auth/logout", headers=a)).status_code)
        codes.append((await api.get("/api/admin/audit/events", headers=admin)).status_code)
        named = await db.audit_events.find({"op": "event", "event": {"$ne": "api.request"}}, {"_id": 0}).sort("at", 1).to_list(None)
        listed = (await api.get("/api/admin/audit/events", headers=admin)).json()
        return codes, named, listed

    codes, named, listed = run(monkeypatch, _with_trail(scenario))
    assert codes == [200] * 7, codes  # no TradeAPP pricing any more (#331): a car is valued when submitted
    by = {e["event"]: e for e in named}
    assert [e["event"] for e in named] == ["cover.placed", "cover.raised", "cover.reduced", "cover.renewed",
                                          "user.deactivated", "auth.logout"]
    placed, reduced = by["cover.placed"], by["cover.reduced"]
    assert placed["summary"] == "Cover of R90,000 placed on TA-9" and placed["collection"] == "cover_offers"
    assert (placed["actor_id"], placed["dealership_id"], placed["details"]["owner_dealership_id"]) == ("ua", "DA", "DB")
    assert reduced["summary"] == "Cover on TA-9 reduced: R95,000 to R88,000"
    assert (reduced["details"]["price_was"], reduced["details"]["price_now"]) == (95000, 88000)
    assert by["user.deactivated"]["entity_id"] == "ub" and by["auth.logout"]["actor_id"] == "ua"
    groups = {g["group"]: [e["event"] for e in g["events"]] for g in listed["groups"]}
    assert "cover.reduced" in groups["Covers"] and "report.ordered" in groups["Reports"]
    # retired events stay findable, after the live ones in their group (#638)
    assert groups["Covers"][-1] == "cover.expired" and groups["Submissions"][-2:] == ["submission.priced", "submission.repriced"]
    assert all(e.get("retired") for g in listed["groups"] for e in g["events"] if e["event"] in ("cover.expired", "submission.priced"))


# ----------------------------------------------------------------------------- review of #306

# Blocks that open a transaction with the audit table already open: business_events.change(), and the write guards
# that prepare the trail before theirs (tenancy.WRITE_COLLECTIONS, routes/stock._car_stock_lock) (#326).
TRANSACTION_BLOCKS = ("business_events.change", "write_guard", "_car_stock_lock")
# Helpers whose only callers run them inside one of those blocks (file, function, caller that holds the block). The
# test checks each caller; emit checks the transaction itself when it runs.
CALLED_INSIDE = {("submission_edits.py", "_save_deal"): "update_submission_deal",
                 ("submission_edits.py", "_settle_covers"): "_save_deal",
                 ("vin_match.py", "log"): None}  # None: called from other files as vin_match.log, each inside a block


def _transaction_ancestors(tree, filename=""):
    """{emit call: is it inside a transaction block} for every business_events.emit in a file."""
    parents = {child: node for node in ast.walk(tree) for child in ast.iter_child_nodes(node)}
    out = {}
    for node in ast.walk(tree):
        if isinstance(node, ast.Call) and ast.unparse(node.func) in ("business_events.emit", "business_events.emit_paid", "business_events.viewed", "_viewed") and node.args:
            inside, up = False, node
            while up in parents:
                up = parents[up]
                if isinstance(up, ast.AsyncWith) and any(b in ast.unparse(i.context_expr) for i in up.items for b in TRANSACTION_BLOCKS):
                    inside = True
                if isinstance(up, ast.AsyncFunctionDef) and (filename, up.name) in CALLED_INSIDE:
                    inside = True
            out[node] = inside
    return out


def _calls_inside_blocks(tree, name: str) -> list:
    """Each call of `name` (exactly as written, `_save_deal` or `vin_match.log`) in a file: is it inside a transaction
    block."""
    parents = {child: node for node in ast.walk(tree) for child in ast.iter_child_nodes(node)}
    out = []
    for node in ast.walk(tree):
        if isinstance(node, ast.Call) and ast.unparse(node.func) == name:
            inside, up = False, node
            while up in parents:
                up = parents[up]
                if isinstance(up, ast.AsyncWith) and any(b in ast.unparse(i.context_expr) for i in up.items for b in TRANSACTION_BLOCKS):
                    inside = True
            out.append(inside)
    return out


def test_every_event_is_written_with_its_change_or_says_why_not():
    """#326: every listed event is in SAME_TRANSACTION or in NO_CHANGE_TO_COMMIT_WITH with a reason, never both."""
    from core.business_events import EVENTS, NO_CHANGE_TO_COMMIT_WITH, SAME_TRANSACTION
    assert not SAME_TRANSACTION & set(NO_CHANGE_TO_COMMIT_WITH)
    assert set(EVENTS) == SAME_TRANSACTION | set(NO_CHANGE_TO_COMMIT_WITH)
    assert all(len(why) > 20 for why in NO_CHANGE_TO_COMMIT_WITH.values())


def test_helpers_that_emit_are_only_called_inside_a_transaction():
    """The helpers in CALLED_INSIDE emit outside a block of their own: every call of each is inside one, or inside the
    one helper allowed to call it."""
    for (filename, helper), via in CALLED_INSIDE.items():
        found = []
        for path in [*ROOT.glob("routes/*.py"), *ROOT.glob("core/*.py")]:
            tree = ast.parse(path.read_text())
            if via:  # called only from `via`, in the same file
                callers = [f.name for f in ast.walk(tree) if isinstance(f, ast.AsyncFunctionDef)
                           and any(isinstance(c, ast.Call) and ast.unparse(c.func).split(".")[-1] == helper for c in ast.walk(f))]
                if callers:
                    assert path.name == filename and callers == [via], (helper, path.name, callers)
                    found.append(True)
            else:
                found += _calls_inside_blocks(tree, f"{filename[:-3]}.{helper}")
        assert found and all(found), f"{filename}:{helper} is called outside a transaction block"
    # and the outermost caller of the outcome's helpers holds the block
    tree = ast.parse((ROOT / "routes" / "submission_edits.py").read_text())
    assert _calls_inside_blocks(tree, "_save_deal") == [True]


def test_every_change_event_is_emitted_inside_the_changes_transaction():
    from core.business_events import EVENTS, SAME_TRANSACTION
    assert SAME_TRANSACTION <= set(EVENTS)
    seen, outside = set(), []
    for path in [*ROOT.glob("routes/*.py"), *ROOT.glob("core/*.py")]:
        for call, inside in _transaction_ancestors(ast.parse(path.read_text()), path.name).items():
            names = {n.value for n in ast.walk(call.args[0]) if isinstance(n, ast.Constant) and isinstance(n.value, str)}
            for name in names & SAME_TRANSACTION:
                seen.add(name)
                if not inside:
                    outside.append(f"{path.name}:{call.lineno} {name}")
    assert outside == [], "must be emitted inside a transaction block (TRANSACTION_BLOCKS)"
    assert seen == set(SAME_TRANSACTION), "listed in SAME_TRANSACTION but not found at a call site"


def test_a_named_event_follows_its_transaction_even_before_the_audit_table_is_open(monkeypatch):
    """A process that never opened the audit table (a script, this harness), with ONE database connection: an event
    recorded inside a transaction is written after the commit, never after a rollback, never by deadlocking on a
    second connection, and through the counted, capped retry queue if its write fails."""
    import asyncio
    import uuid
    import docstore
    import governance
    from docstore import AsyncIOMotorClient
    monkeypatch.setenv("DB_POOL_SIZE", "1")
    monkeypatch.setattr(docstore, "ACQUIRE_TIMEOUT", 3)  # a deadlock fails the test instead of hanging it
    monkeypatch.setattr(governance, "PENDING_MAX", 2)

    async def go():
        client = AsyncIOMotorClient(URL)
        db = client[f"t_{uuid.uuid4().hex[:10]}"]
        governance._pending.clear()
        before = dict(governance.HEALTH)
        try:
            await docstore.prepare(db, ["things"])
            assert not db.audit_events._ready
            async with docstore.transaction(db):
                await db.things.insert_one({"id": "kept"})
                await governance.record("thing.kept", "committed", db=db)
                stored_before_commit = len(governance._pending)
            try:
                async with docstore.transaction(db):
                    await db.things.insert_one({"id": "undone"})
                    await governance.record("thing.undone", "rolled back", db=db)
                    raise RuntimeError("the change failed")
            except RuntimeError:
                pass
            db.audit_events._ready = False  # as in another fresh process
            async with docstore.transaction(db):
                await governance.record("outer.kept", "outer", db=db)
                try:
                    async with docstore.transaction(db):  # a savepoint that is rolled back takes its event with it
                        await governance.record("inner.undone", "inner", db=db)
                        raise RuntimeError("the inner step failed")
                except RuntimeError:
                    pass
                async with docstore.transaction(db):  # one that is kept hands its event to the outer transaction
                    await governance.record("inner.kept", "inner", db=db)
            events = sorted(e["event"] for e in await db.audit_events.find({}, {"_id": 0}).to_list(None))

            class Down:  # the audit table refusing writes after the commit
                _ready = False

                def __getitem__(self, name):
                    return self

                async def insert_one(self, doc):
                    raise ConnectionError("database unreachable")
            for i in range(4):
                async with docstore.transaction(db):
                    await governance.record("thing.late", f"n{i}", db=Down())
            waiting = [e["summary"] for _d, e in governance._pending]
            return stored_before_commit, events, waiting, before, dict(governance.HEALTH)
        finally:
            governance._pending.clear()
            pool = await client._pool.get()
            async with pool.acquire() as c:
                await c.execute(f'DROP SCHEMA IF EXISTS "{db._schema}" CASCADE')
            await client._pool.close()

    stored_before_commit, events, waiting, before, after = asyncio.run(go())
    assert stored_before_commit == 0  # nothing goes into the shared retry queue while the outcome is unknown
    assert events == ["inner.kept", "outer.kept", "thing.kept"]
    assert waiting == ["n2", "n3"]  # the cap holds, the oldest give way
    assert after["event_write_failures"] - before["event_write_failures"] == 4 and after["events_lost"] - before["events_lost"] == 2


def test_after_commit_runs_once_after_the_outermost_commit_and_never_after_a_rollback(monkeypatch):
    import asyncio
    from tests_docstore.test_governance import run as trail_run

    async def scenario(db, governance):
        import docstore
        ran = []

        def note(label):
            async def step():
                ran.append((label, docstore._TX_CONN.get() is None, await db.things.count_documents({})))
            return step
        async with docstore.transaction(db):
            await db.things.insert_one({"id": "a"})
            docstore.after_commit(note("outer"))
            async with docstore.transaction(db):
                docstore.after_commit(note("inner"))
            during = list(ran)
        try:
            async with docstore.transaction(db):
                docstore.after_commit(note("rolled back"))
                raise RuntimeError("no")
        except RuntimeError:
            pass
        docstore.after_commit(note("outside"))   # outside a transaction it runs now (as a task: it returns an awaitable)
        await asyncio.sleep(0.05)
        outside = "ran" if ("outside", True, 1) in ran else "did not run"
        return during, ran, outside

    during, ran, outside = trail_run(monkeypatch, scenario)
    assert during == [] and ran == [("outer", True, 1), ("inner", True, 1), ("outside", True, 1)] and outside == "ran"


def test_partner_keys_rewards_and_stock_are_named_once_and_roll_back_with_their_event(monkeypatch):
    monkeypatch.setenv("REWARDS_ENABLED", "1")  # rewards are a module switched on later (#440); these grant points
    async def scenario(api, tokens, db):
        from core import business_events
        admin, b = auth(tokens["admin"]), auth(tokens["b"])
        out = {}
        made = await api.post("/api/admin/partner-clients", headers=admin, json={"name": "Valuer Co", "rate_limit_per_min": 30})
        cid = made.json()["client_id"]
        out["codes"] = [made.status_code,
                        (await api.post(f"/api/admin/partner-clients/{cid}/rotate-key", headers=admin)).status_code,
                        (await api.patch(f"/api/admin/partner-clients/{cid}", headers=admin, json={"notes": "moved office"})).status_code,
                        (await api.post(f"/api/admin/partner-clients/{cid}/revoke", headers=admin)).status_code,
                        (await api.post(f"/api/admin/partner-clients/{cid}/revoke", headers=admin)).status_code,   # again: no change
                        (await api.post("/api/admin/partner-clients/nope/revoke", headers=admin)).status_code]
        # rewards: a grant, and a debit that is refused (nothing changes, so nothing is named)
        out["codes"] += [(await api.post("/api/admin/rewards/grant", headers=admin, json={"user_id": "ub", "points": 3, "reason": "goodwill"})).status_code,
                         (await api.post("/api/admin/rewards/grant", headers=admin, json={"user_id": "ub", "points": -50, "reason": "too many"})).status_code]
        # stock: in, in again (refused), out
        await db.users.update_one({"id": "ub"}, {"$set": {"is_manager": True, "is_pricing_agent": True}})
        await db.submissions.update_one({"id": "sub-b"}, {"$set": {"priced_at": "2026-11-02T00:00:00+00:00", "price": 80000}})
        into = await api.post("/api/submissions/sub-b/transfer-to-stock", headers=b, json={"stock_number": "S-1", "target_sell_price_zar": 99000})
        out["stock"] = [into.status_code, into.text[:200] if into.status_code != 200 else "",
                        (await api.post("/api/submissions/sub-b/transfer-to-stock", headers=b, json={"stock_number": "S-2", "target_sell_price_zar": 99000})).status_code,
                        (await api.post("/api/submissions/sub-b/untransfer-from-stock", headers=b)).status_code]
        # the change and its event are one: when the event can't be written, the key is not replaced either
        back = await api.post(f"/api/admin/partner-clients/{cid}/rotate-key", headers=admin, json={"restore": True})  # on again, with a new key (#1499)
        out["codes"].append(back.status_code)
        hash_before = (await db.partner_api_clients.find_one({"id": cid}))["api_key_hash"]
        real = business_events.emit

        async def failing(event, *a, **k):
            if event == "partner.key_rotated":
                raise ConnectionError("audit trail unreachable")
            return await real(event, *a, **k)
        monkeypatch.setattr(business_events, "emit", failing)
        out["failed_rotate"] = (await api.post(f"/api/admin/partner-clients/{cid}/rotate-key", headers=admin)).status_code
        monkeypatch.setattr(business_events, "emit", real)
        out["hash_unchanged"] = (await db.partner_api_clients.find_one({"id": cid}))["api_key_hash"] == hash_before
        out["named"] = await db.audit_events.find({"op": "event", "event": {"$ne": "api.request"}}, {"_id": 0}).sort("at", 1).to_list(None)
        return out

    out = run(monkeypatch, _with_trail(scenario))
    assert out["codes"] == [200, 200, 200, 200, 200, 404, 200, 400, 200], out["codes"]
    assert out["stock"][0] == 200, out["stock"]
    assert out["stock"][2:] == [400, 200]
    names = [e["event"] for e in out["named"]]
    assert names == ["partner.client_created", "partner.key_rotated", "partner.client_changed", "partner.client_revoked",
                     "rewards.granted", "stock.transferred", "trash.moved", "stock.returned",
                     "partner.key_rotated", "partner.client_changed"]  # each once: none for a repeat or a refusal
    by = {e["event"]: e for e in out["named"]}
    assert [e["details"]["fields"] for e in out["named"] if e["event"] == "partner.client_changed"] == [["notes"], ["active"]] and by["partner.client_created"]["actor_id"] == "adm"
    assert (by["rewards.granted"]["details"]["delta"], by["rewards.granted"]["details"]["balance"]) == (3, 3)
    assert by["stock.transferred"]["details"]["submission_id"] == "sub-b" and by["stock.transferred"]["dealership_id"] == "DB"
    assert "api_key" not in str(by["partner.key_rotated"]["details"])  # the key itself is never on the trail
    assert out["failed_rotate"] == 500 and out["hash_unchanged"]


def test_sign_out_is_named_for_a_cookie_session_an_expired_one_and_when_the_session_cannot_be_read(monkeypatch, caplog):
    async def scenario(api, tokens, db):
        import server
        from routes import auth as auth_routes
        monkeypatch.setenv("WEB_SESSION_COOKIE", "on")
        origin = server.CORS_ORIGINS[0]
        web = {"X-Session-Transport": "cookie", "Origin": origin}
        login = await api.post("/api/auth/login", json={"email": "a@example.com", "password": "Correct-Horse-1"}, headers=web)
        selected = {**web, "Cookie": login.headers["set-cookie"].split(";")[0], "X-Session-Reference": login.json()["session_ref"]}
        codes = [(await api.post("/api/auth/logout", headers=selected)).status_code]
        codes.append((await api.post("/api/auth/logout", headers=auth("not-a-session"))).status_code)
        codes.append((await api.post("/api/auth/logout")).status_code)
        real = auth_routes._session_from_token

        async def down(_token, **_kwargs):
            raise ConnectionError("database unreachable")
        monkeypatch.setattr(auth_routes, "_session_from_token", down)
        codes.append((await api.post("/api/auth/logout", headers=auth(tokens["b"]))).status_code)
        monkeypatch.setattr(auth_routes, "_session_from_token", real)
        return codes, await db.audit_events.find({"event": "auth.logout"}, {"_id": 0}).sort("at", 1).to_list(None)

    with caplog.at_level(logging.WARNING):
        codes, events = run(monkeypatch, _with_trail(scenario))
    assert codes == [200, 200, 200, 200]  # signing out always works
    assert [(e["actor_id"], e["entity_id"], e["details"]["session"]) for e in events] == [
        ("ua", "ua", "valid"),                                   # a cookie-only session is named
        (None, None, "expired or invalid"),
        (None, None, "none"),
        (None, None, "could not be read (ConnectionError)")]     # not passed off as anonymous
    assert events[3]["summary"] == "Signed out; session could not be read (ConnectionError)"
    assert any("Sign-out: the session could not be read" in r.getMessage() for r in caplog.records)


def test_giving_a_cover_takes_few_trips_and_never_waits_for_the_owners_push(monkeypatch, sent):
    """Each cover took 22 round trips, two of them a savepoint for every write, and then the push provider (#1444)."""
    import governance
    import push_direct
    from core import notify_outbox

    async def scenario(api, tokens, db):
        # The server's own work at the same time isn't the agent's wait: the outbox worker, the log writer, the clean-up.
        monkeypatch.setattr(notify_outbox, "kick", lambda: None)
        for task in governance._tasks:
            task.cancel()
        await asyncio.gather(*governance._tasks, return_exceptions=True)
        await db.users.update_one({"id": "ua"}, {"$set": {"is_cover_agent": True}})
        ann = auth(tokens["a"])

        async def provider(*_a, **_k):
            raise AssertionError("the agent waited for the push provider")
        monkeypatch.setattr(push_direct, "send", provider)

        async def give(price):
            sent.clear()
            r = await api.post("/api/submissions/sub-b/covers", headers=ann, json={"price_zar": price})
            trips = len(sent)
            assert r.status_code == 200, r.text
            stored = await db.cover_offers.find_one({"submission_id": "sub-b"}, {"_id": 0})
            assert r.json()["cover"] == stored  # answered from what was written, not read again
            return trips

        await give(100000)
        trips = await give(110000)
        assert trips <= 19, trips  # the owner's alert and push are stored with the cover
        await db.cover_declines.insert_one({"agent_user_id": "ua", "submission_id": "sub-b", "declined_at": "x"})
        swiped = await give(115000)  # only a dealer who swiped the car away pays for clearing that (#1499)
        assert trips < swiped <= trips + 2 and not await db.cover_declines.count_documents({}), (trips, swiped)
        await db.cover_offers.update_one({"submission_id": "sub-b"}, {"$set": {"status": "declined", "declined_by": "ub", "declined_at": "x"}})
        await give(120000)
        told = await db.notify_outbox.find({"channel": "push"}).sort("created_at", 1).to_list(None)
        assert [row["payload"]["title"] for row in told] == ["New Cover Offer", "Cover raised", "Cover raised",
                                                                "New price on a cover you declined"]
        assert await db.audit_events.count_documents({"event": "cover.raised"}) == 3
        counts = []
        for _ in range(2):  # the second finds the tables open
            await db.cover_declines.delete_many({})
            for _ in range(2):  # a new decline, then the same one again
                sent.clear()
                assert (await api.post("/api/cover/submissions/sub-b/decline", headers=ann)).status_code == 200
                counts.append(len(sent))
        assert counts[2] <= 10 and counts[3] <= 8, counts  # one of them the request's own audit entry, after the answer

    run(monkeypatch, _with_trail(scenario))


def test_a_cover_whose_stored_price_is_not_a_whole_number_is_still_raised_or_reduced(monkeypatch):
    """New covers are whole rand, but an older stored price may be a float: it is still a price to compare with."""
    async def scenario(api, tokens, db):
        await db.users.update_one({"id": "ua"}, {"$set": {"is_cover_agent": True}})
        a = auth(tokens["a"])
        codes = [(await api.post("/api/submissions/sub-b/covers", headers=a, json={"price_zar": 90000})).status_code]
        await db.cover_offers.update_one({"submission_id": "sub-b"}, {"$set": {"price_zar": 90000.5}})
        codes.append((await api.post("/api/submissions/sub-b/covers", headers=a, json={"price_zar": 95000})).status_code)
        await db.cover_offers.update_one({"submission_id": "sub-b"}, {"$set": {"price_zar": 95000.5}})
        codes.append((await api.post("/api/submissions/sub-b/covers", headers=a, json={"price_zar": 88000})).status_code)
        named = await db.audit_events.find({"collection": "cover_offers", "op": "event"}, {"_id": 0}).sort("at", 1).to_list(None)
        return codes, [e["event"] for e in named]

    codes, names = run(monkeypatch, _with_trail(scenario))
    assert codes == [200, 200, 200] and names == ["cover.placed", "cover.raised", "cover.reduced"]


# ----------------------------------------------------------------------------- second review of #306

def test_a_guaranteed_event_is_refused_at_run_time_wherever_it_could_not_commit_with_its_change(monkeypatch):
    """Not only read from the source: emit itself refuses. Outside a transaction, and inside one in a process that
    has not opened the audit table (where the event could only be written after the commit), it raises, and the
    change rolls back. Inside business_events.change() it is written with the change, on one connection."""
    import asyncio
    import uuid
    import docstore
    import governance
    import pytest
    from core import business_events
    from docstore import AsyncIOMotorClient
    monkeypatch.setenv("DB_POOL_SIZE", "1")
    monkeypatch.setattr(docstore, "ACQUIRE_TIMEOUT", 3)

    async def go():
        client = AsyncIOMotorClient(URL)
        db = client[f"t_{uuid.uuid4().hex[:10]}"]
        monkeypatch.setattr(business_events, "db", db)
        governance._pending.clear()
        try:
            await docstore.prepare(db, ["partner_api_clients"])
            await db.partner_api_clients.insert_one({"id": "p1", "active": True})

            async def revoke():
                await db.partner_api_clients.update_one({"id": "p1"}, {"$set": {"active": False}})
                await business_events.emit("partner.client_revoked", "Partner API client switched off", "partner_api_clients", "p1")

            with pytest.raises(RuntimeError, match="inside the transaction"):
                await business_events.emit("partner.client_revoked", "x", "partner_api_clients", "p1")   # no transaction at all
            assert not db.audit_events._ready
            with pytest.raises(RuntimeError, match="audit table is not open"):
                async with docstore.transaction(db):   # a transaction, but the event could only follow the commit
                    await revoke()
            rolled_back = (await db.partner_api_clients.find_one({"id": "p1"}))["active"]
            async with business_events.change():        # the right way, with the only connection there is
                await revoke()
            stored = await db.audit_events.find({"event": "partner.client_revoked"}, {"_id": 0}).to_list(None)
            # an event that is not on the guaranteed list still follows its transaction, best effort
            db.audit_events._ready = False
            async with docstore.transaction(db):
                await business_events.emit("auth.logout", "Signed out", "users", "u1")
            return rolled_back, (await db.partner_api_clients.find_one({"id": "p1"}))["active"], len(stored), \
                len(governance._pending), await db.audit_events.count_documents({"event": "auth.logout"})
        finally:
            governance._pending.clear()
            pool = await client._pool.get()
            async with pool.acquire() as c:
                await c.execute(f'DROP SCHEMA IF EXISTS "{db._schema}" CASCADE')
            await client._pool.close()

    assert asyncio.run(go()) == (True, False, 1, 0, 1)


def test_when_the_audit_table_refuses_the_event_the_change_is_not_made(monkeypatch):
    """An actual failed insert into the audit table, not a patched emit: the key is not replaced, the user is not
    deactivated, the points are not granted."""
    monkeypatch.setenv("REWARDS_ENABLED", "1")  # rewards are a module switched on later (#440); these grant points
    async def scenario(api, tokens, db):
        admin = auth(tokens["admin"])
        made = await api.post("/api/admin/partner-clients", headers=admin, json={"name": "Valuer Co", "rate_limit_per_min": 30})
        cid = made.json()["client_id"]
        before = (await db.partner_api_clients.find_one({"id": cid}))["api_key_hash"]
        audit = db["audit_events"]
        real = audit.insert_one

        async def refuse(doc, *a, **k):
            if doc.get("op") == "event" and doc.get("event") != "api.request":
                raise ConnectionError("audit table unreachable")
            return await real(doc, *a, **k)
        monkeypatch.setattr(audit, "insert_one", refuse)
        codes = [(await api.post(f"/api/admin/partner-clients/{cid}/rotate-key", headers=admin)).status_code,
                 (await api.post("/api/admin/dealers/ub/active", headers=admin, json={"active": False})).status_code,
                 (await api.post("/api/admin/rewards/grant", headers=admin, json={"user_id": "ub", "points": 5, "reason": "goodwill"})).status_code]
        monkeypatch.setattr(audit, "insert_one", real)
        return codes, (await db.partner_api_clients.find_one({"id": cid}))["api_key_hash"] == before, \
            (await db.users.find_one({"id": "ub"}))["active"], await db.reward_ledger.count_documents({"user_id": "ub"})

    codes, key_unchanged, still_active, ledger_rows = run(monkeypatch, _with_trail(scenario))
    assert codes == [500, 500, 500] and key_unchanged and still_active is True and ledger_rows == 0


def test_the_harness_without_a_trail_still_serves_guaranteed_changes(monkeypatch):
    """A process that never started the trail (this API harness, a script): change() opens the audit table itself, so
    the route works and its event is stored with the change."""
    async def scenario(api, tokens, db):
        code = (await api.post("/api/admin/dealers/ub/active", headers=auth(tokens["admin"]), json={"active": False})).status_code
        return code, (await db.users.find_one({"id": "ub"}))["active"], \
            await db.audit_events.count_documents({"event": "user.deactivated", "entity_id": "ub"})

    assert run(monkeypatch, scenario) == (200, False, 1)


def test_after_commit_takes_plain_and_awaitable_steps_inside_and_outside_a_transaction(monkeypatch, caplog):
    from tests_docstore.test_governance import run as trail_run

    async def scenario(db, governance):
        import asyncio
        import docstore
        ran = []

        def plain():
            ran.append("plain")

        async def awaited():
            await asyncio.sleep(0)
            ran.append("awaited")

        def broken():
            raise RuntimeError("wake-up failed")
        async with docstore.transaction(db):
            docstore.after_commit(plain)
            docstore.after_commit(awaited)   # a write that must follow the change
            docstore.after_commit(broken)    # never raised: the change is already committed
            docstore.after_commit(plain)
            during = list(ran)
        after_tx = list(ran)
        docstore.after_commit(plain)         # outside a transaction: now (the outbox's wake-up does this)
        docstore.after_commit(awaited)       # outside one, an awaitable is started as a task
        await asyncio.sleep(0.05)
        return during, after_tx, ran[len(after_tx):]

    with caplog.at_level(logging.ERROR):
        during, after_tx, outside = trail_run(monkeypatch, scenario)
    assert during == [] and after_tx == ["plain", "awaited", "plain"] and outside == ["plain", "awaited"]
    assert any("after-commit step failed" in r.getMessage() for r in caplog.records)
