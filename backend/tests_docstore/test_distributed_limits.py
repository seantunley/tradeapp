"""Shared admissions, revocation, publication and rollback boundaries (#1304)."""
import asyncio
import contextlib
import json
import os
import time
import unittest
import uuid
from types import SimpleNamespace
from unittest.mock import AsyncMock, patch

from fastapi import HTTPException

import docstore
from core import live_changes, read_budget, scale_store, shared_limits


def _long_ago(unshared):
    """Makes the blocks waiting to be handed over a minute older. A block's age is worked out before the call that hands
    it over, so one released right after it was made counts as newer when that call is slow, as on a busy CI runner (#1588)."""
    for key in unshared:
        unshared[key] -= 60


def _dealer(uid, office="branch"):
    return {"id": uid, "role": "dealer", "dealership_id": office}


class Boundaries(unittest.IsolatedAsyncioTestCase):
    async def test_only_overlapping_checks_for_the_same_token_share_the_database_read(self):
        from routes import changes
        hub = live_changes._Streams()
        gate = asyncio.Event()

        async def audience(claims):
            await gate.wait()
            return claims["sub"]

        with patch.object(scale_store, "enabled", return_value=True), patch.object(
                changes, "_read_change", AsyncMock(side_effect=audience)) as read:
            tabs = [asyncio.create_task(changes._recheck(hub, token, {"sub": token}))
                    for token in ("one", "one", "two")]
            await asyncio.sleep(0)
            tabs[0].cancel()
            hub.notify()
            tabs.append(asyncio.create_task(changes._recheck(hub, "one", {"sub": "one"})))
            await asyncio.sleep(0)
            gate.set()
            self.assertEqual((await asyncio.gather(*tabs, return_exceptions=True))[1:], ["one", "two", "one"])
            self.assertEqual(read.await_count, 3)
            self.assertFalse(hub.checks)
            await changes._recheck(hub, "one", {"sub": "one"})
            self.assertEqual(read.await_count, 4)

    async def test_stream_only_signals_current_scopes_and_stops_on_revocation(self):
        from routes import changes
        from fastapi import Response

        claims = {"sub": "owner", "sv": 1, "exp": int(time.time()) + 120}
        user = {**_dealer("owner"), "is_cover_agent": True}
        with patch.object(scale_store, "enabled", return_value=False), patch.object(
                changes.jwt_keys, "decode", return_value=claims), patch.object(
                live_changes, "_profiles", {}), patch.object(live_changes, "_counts", {}):
            live_changes.remember(user, 1, live_changes.fence())
            result = await changes.changes(Response(), "Bearer session", "text/event-stream", False, True)
            stream = result.body_iterator
            first = await anext(stream)
            hub = live_changes._streams.get()
            event, = hub.listeners
            live_changes.bump({"activity", "d:hidden", "queue", "u:owner"})
            self.assertFalse(event.is_set())
            live_changes.bump({"d:branch"})
            live_changes.bump({"d:branch"})
            second = await asyncio.wait_for(anext(stream), 1)
            self.assertNotEqual(first, second)
            self.assertNotIn("branch", second)
            self.assertFalse(event.is_set())
            self.assertEqual(json.loads(second[6:]), await changes.changes(Response(), "Bearer session"))
            live_changes.forget(["owner"])
            live_changes.bump({"d:branch"})
            self.assertEqual(json.loads((await anext(stream))[6:]), {"version": None})
            await stream.aclose()
            self.assertIsNone(live_changes._streams.get())

    async def test_post_commit_only_after_release_and_not_on_rollback(self):
        events = []

        @contextlib.asynccontextmanager
        async def transaction():
            yield
            events.append("committed")

        @contextlib.asynccontextmanager
        async def acquire(pool):
            try:
                yield SimpleNamespace(transaction=transaction)
            finally:
                events.append("released")

        collection = SimpleNamespace(_conn_pool=AsyncMock())
        with patch.object(docstore, "_acquire", acquire):
            async with docstore.Collection._write_scope(collection, False):
                docstore.after_commit(lambda: events.append("published"))
                self.assertEqual(events, [])
            self.assertEqual(events, ["committed", "released", "published"])
            pending = []
            token = docstore._AFTER_COMMIT.set(pending)
            try:
                with self.assertRaises(ValueError):
                    async with docstore.Collection._write_scope(collection, False):
                        docstore.after_commit(lambda: events.append("wrong"))
                        raise ValueError
                async with docstore.Collection._write_scope(collection, False):
                    docstore.after_commit(lambda: events.append("outer"))
                self.assertNotIn("outer", events)
            finally:
                docstore._AFTER_COMMIT.reset(token)
            await docstore._run_committed(pending)
            self.assertEqual(events[-1], "outer")
            self.assertNotIn("wrong", events)

    async def test_unavailable_never_uses_local_allowance_or_version(self):
        meter = read_budget.RequestBudgets("observe", "")
        with patch.object(scale_store, "enabled", return_value=True), patch.object(
                scale_store, "redis_client", side_effect=TimeoutError):
            with self.assertRaises(HTTPException) as err:
                await meter.admit(_dealer("a"), "GET", "/api/history", 0, count_reads=True)
            self.assertEqual(err.exception.status_code, 503)
            self.assertFalse(meter.counts)
            self.assertIsNone(await live_changes.read_version(_dealer("a")))
            self.assertIsNone(await live_changes.read_activity())
            self.assertIsNone(await live_changes.read_history("a"))
            with self.assertRaises(HTTPException):
                await shared_limits.login(100)

    @unittest.skipUnless(os.getenv("DATABASE_URL"), "needs test configuration")
    async def test_shared_mode_rechecks_even_warm_families(self):
        from core import session_family as families
        now = families._now()
        find = AsyncMock(return_value={"user_id": "u", "deadline": now + 300, "revoked_at": None})
        fake = SimpleNamespace(session_families=SimpleNamespace(find_one=find))
        with patch.object(families, "db", fake), patch.object(scale_store, "enabled", return_value=True):
            await families.check_live("f", "u", "signed out")
            find.return_value["revoked_at"] = now
            with self.assertRaises(HTTPException) as err:
                await families.check_live("f", "u", "signed out")
            self.assertEqual(err.exception.status_code, 401)
            self.assertEqual(find.await_count, 2)


@unittest.skipUnless(os.getenv("TEST_SCALE_REDIS_URL"), "requires isolated test store")
class SharedLimits(unittest.IsolatedAsyncioTestCase):
    async def test_redis_stream_shares_one_listener_and_closes_after_last_tab(self):
        with live_changes.subscribe({"d:branch"}) as (owner, hub):
            with live_changes.subscribe({"d:other"}) as (other, second):
                self.assertIs(hub, second)
                await asyncio.wait_for(hub.ready.wait(), 2)
                self.assertFalse(hub.failed)
                await live_changes.bump({"d:branch"})
                await asyncio.wait_for(owner.wait(), 2)
                self.assertFalse(other.is_set())
                owner.clear()
                await live_changes.bump({live_changes._RECOVERY})
                await asyncio.wait_for(other.wait(), 2)
                self.assertTrue(owner.is_set())
            self.assertFalse(hub.task.done())
        await asyncio.gather(hub.task, return_exceptions=True)
        self.assertTrue(hub.task.cancelled())
        self.assertIsNone(live_changes._streams.get())

    async def asyncSetUp(self):
        settings = patch.dict(os.environ, TRADEAPP_SCALE_REDIS_URL=os.environ["TEST_SCALE_REDIS_URL"],
                              TRADEAPP_SCALE_NAMESPACE="it-" + uuid.uuid4().hex)
        settings.start()
        self.addCleanup(settings.stop)
        self.addAsyncCleanup(scale_store.close)

    async def test_minute_refusals_debit_neither_side(self):
        policy = json.dumps({kind: [1, 2] for kind in read_budget.WORK})
        left, right = [read_budget.RequestBudgets("enforce", policy) for _ in range(2)]
        # Avoid depending on wall-clock alignment at a fixed-minute rollover.
        if (await scale_store.redis_client().time())[0] % 60 >= 58:
            await asyncio.sleep(2.1)

        async def request(meter, uid, office="branch"):
            return (await meter.admit(_dealer(uid, office), "POST", "/api/kredo/value", 0, count_reads=False))[0]

        self.assertFalse(await request(left, "a"))
        self.assertTrue(await request(right, "a", "other"))
        self.assertFalse(await request(right, "b"))
        self.assertTrue(await request(left, "c"))
        self.assertFalse(await request(left, "c", "other"))
        self.assertEqual(right.peaks["lookup"], [1, 2])
        self.assertFalse(await request(right, "d", "other"))

    async def test_hour_and_login_admission_are_atomic(self):
        left, right = [read_budget.RequestBudgets("off", "") for _ in range(2)]
        with patch.dict(read_budget.BUDGETS, lists=4), patch.object(read_budget, "MODE", "enforce"):
            outcomes = await asyncio.gather(*(meter.admit(_dealer("a"), "GET", "/api/history", 0, count_reads=True)
                                              for meter in [left, right] * 10))
        self.assertEqual(sum(hour > 0 for _, hour, _ in outcomes), 16)
        self.assertEqual(sum(finding == "lists" for _, _, finding in outcomes), 1)
        self.assertEqual(sum(await asyncio.gather(*(shared_limits.login(5) for _ in range(20)))), 5)

    async def test_shared_throttle_signal_and_distinct_records(self):
        async def request(record, agent=False):
            return await shared_limits.signals("u", False, record, agent, False,
                                               {"rate": 9, "probing": 2, "breadth": 2}, 60)
        self.assertEqual(await request("same", True), (["automation"], True))
        self.assertEqual(await request("same"), ([], True))
        self.assertEqual(await request("other"), (["breadth"], True))
        self.assertEqual(await request("third"), ([], True))
        await shared_limits.block("u", 12)
        self.assertEqual(await shared_limits.blocks_left(["v", "u"]), {"v": 0, "u": 12})
        await shared_limits.unblock("u")
        self.assertEqual(await shared_limits.blocks_left(["u"]), {"u": 0})
        self.assertEqual(await shared_limits.blocks_left([]), {})
        self.assertTrue(await shared_limits.first_decoy("u", 60))
        self.assertFalse(await shared_limits.first_decoy("u", 60))

    async def test_a_block_the_list_missed_is_handed_over_unless_it_was_released_since(self):
        """#1521 review: the server whose write failed went on refusing an address that another server had released."""
        from core import threat
        first, second = [{"_blocked": {}, "_unshared": {}} for _ in range(2)]

        async def on(server, call, *args, down=False):
            lost = patch.object(shared_limits, "_eval", AsyncMock(side_effect=HTTPException(503)))
            with patch.multiple(threat, **server), lost if down else contextlib.nullcontext():
                return await call(*args)

        async def both(*keys):
            return [await on(server, threat.refused, time.time(), *keys) for server in (first, second)]

        for key in ("ip:41.0.0.7", "ip:41.0.0.8", "ip:41.0.0.9"):
            with self.assertRaises(HTTPException):
                await on(first, threat.refuse, key, 3600, time.time(), down=True)
        _long_ago(first["_unshared"])
        await on(second, threat.refuse, "ip:41.0.0.7", 3600, time.time())  # tried again, on the other server
        await on(second, threat.release, "ip:41.0.0.7")  # and released there
        await on(second, threat.release, "ip:41.0.0.9")
        # The list takes only what was not released. The second server refuses that too, for the time it had left.
        self.assertEqual(await both("ip:41.0.0.7", "ip:41.0.0.8", "ip:41.0.0.9"), [[False, True, False]] * 2)
        self.assertEqual((first["_unshared"], list(first["_blocked"])), ({}, ["ip:41.0.0.8"]))
        self.assertAlmostEqual((await shared_limits.blocks_left(["ip:41.0.0.8"]))["ip:41.0.0.8"], 3600, delta=2)
        # Blocked again after its release, and missed by the list again: newer than the release, so it counts.
        await asyncio.sleep(0.02)  # a slower hand-over only makes it newer
        with self.assertRaises(HTTPException):
            await on(first, threat.refuse, "ip:41.0.0.7", 60, time.time(), down=True)
        with patch.object(shared_limits, "take_over", AsyncMock(side_effect=HTTPException(503))):
            self.assertEqual(await both("ip:41.0.0.7"), [[True], [False]])  # not taken yet: enforced where it was made
        self.assertEqual(await both("ip:41.0.0.7"), [[True]] * 2)
        self.assertEqual(await shared_limits.take_over({}), {})

    async def test_the_first_request_after_an_outage_is_right_however_many_blocks_wait(self):
        """#1521 review: a released person outside the first batch handed over was refused until their turn came."""
        from core import threat
        for total in (threat.HAND_OVER + 1, 2 * threat.HAND_OVER + 1):
            people = [f"{total}-{n}" for n in range(total)]
            blocked, freed = people[-2:]
            with self.subTest(total), patch.multiple(threat, _blocked={}, _unshared={}):
                with patch.object(shared_limits, "_eval", AsyncMock(side_effect=HTTPException(503))):
                    for who in people:
                        with contextlib.suppress(HTTPException):
                            await threat.refuse(who, 3600, time.time())
                self.assertEqual(len(threat._unshared), total)
                _long_ago(threat._unshared)
                await shared_limits.unblock(freed)  # by another server
                with patch.object(shared_limits, "take_over", AsyncMock(wraps=shared_limits.take_over)) as calls:
                    self.assertEqual(await threat.refused(time.time(), freed, blocked), [False, True])
                self.assertEqual([len(c.args[0]) for c in calls.await_args_list], [threat.HAND_OVER])  # one bounded call
                self.assertEqual(await shared_limits.blocks_left([freed]), {freed: 0})
                while threat._unshared:
                    self.assertEqual(await threat.refused(time.time(), "somebody else"), [False])
                left = await shared_limits.blocks_left(people)
                self.assertEqual([who for who in people if not left[who]], [freed])  # the rest all arrived

    async def test_a_slow_hand_over_keeps_an_earlier_block_released(self):
        from core import threat
        ask = shared_limits._eval

        async def slow(*args):
            await asyncio.sleep(0.6)
            return await ask(*args)

        with patch.multiple(threat, _blocked={}, _unshared={}):
            with patch.object(shared_limits, "_eval", AsyncMock(side_effect=HTTPException(503))):
                for who in ("blocked", "freed"):
                    with contextlib.suppress(HTTPException):
                        await threat.refuse(who, 3600, time.time())
            _long_ago(threat._unshared)
            await shared_limits.unblock("freed")
            with patch.object(shared_limits, "_eval", slow):
                left = await threat._hand_over(time.time())
            self.assertGreater(left["blocked"], 0)
            self.assertEqual(left["freed"], 0)

    async def test_a_block_handed_over_while_another_request_asks_still_counts_there(self):
        from core import threat
        ask = shared_limits.blocks_left

        async def overtaken(keys):
            left = await ask(keys)
            await threat._hand_over(time.time())  # by a second request, after the list answered this one
            return left

        with patch.multiple(threat, _blocked={}, _unshared={}):
            with patch.object(shared_limits, "_eval", AsyncMock(side_effect=HTTPException(503))):
                for who in ("blocked", "freed"):
                    with contextlib.suppress(HTTPException):
                        await threat.refuse(who, 3600, time.time())
            _long_ago(threat._unshared)
            await shared_limits.unblock("freed")
            with patch.object(shared_limits, "blocks_left", overtaken):
                self.assertEqual(await threat.refused(time.time(), "blocked", "freed"), [True, False])

    async def test_scoped_publication_survives_client_replacement(self):
        user = {**_dealer("a"), "is_cover_agent": True, "dealership_ids": ["other", "branch"]}
        first = await live_changes.read_poll(user)
        self.assertIsNotNone(first["version"])
        await scale_store.close()
        self.assertEqual(first, await live_changes.read_poll(user))
        await live_changes.bump({"d:hidden", "u:another"})
        self.assertEqual(first, await live_changes.read_poll(user))
        await live_changes.bump({"queue"})
        second = await live_changes.read_poll(user)
        self.assertNotEqual(first["version"], second["version"])
        self.assertEqual(first["dealer_version"], second["dealer_version"])
        self.assertEqual(first["activity_version"], second["activity_version"])
        await live_changes.bump({"d:other", "all"})
        self.assertNotEqual(second["dealer_version"], (await live_changes.read_poll(user))["dealer_version"])

    async def test_unchanged_minute_boundary_uses_one_read_per_warm_poll(self):
        client = scale_store.redis_client()
        user = {**_dealer("a"), "is_cover_agent": True}
        with patch.object(docstore, "AUDIT_HOOK", object()):
            first = await live_changes.read_poll(user)
            home = await live_changes.rollup_version()
            self.assertIsNotNone(first["version"])
            self.assertIsNotNone(home)
            with patch.object(client, "mget", wraps=client.mget) as reads, \
                    patch.object(client, "pipeline", side_effect=AssertionError("warm poll issued a transaction")):
                for stamp in (59, 60, 121, 3599, 3600):
                    with patch.object(live_changes, "time", SimpleNamespace(time=lambda: stamp)), \
                            patch.object(client, "time", AsyncMock(return_value=(stamp, 0))):
                        self.assertEqual(await live_changes.read_poll(user), first)
                        self.assertEqual(await live_changes.rollup_version(), home)
                self.assertEqual(reads.call_count, 10)
        await client.delete(live_changes._key("d:branch"))
        recovered = await live_changes.read_poll(user)
        self.assertNotEqual(first["dealer_version"], recovered["dealer_version"])
        self.assertEqual(first["activity_version"], recovered["activity_version"])

    async def test_retry_without_more_writes_and_failure_during_retry(self):
        affected, other = _dealer("a"), _dealer("b", "other")
        first = await live_changes.read_poll(affected)
        unrelated = await live_changes.read_poll(other)
        real_write = live_changes._write_scopes
        delays = []
        attempts = []

        async def pause(delay):
            delays.append(delay)

        async def write(scopes):
            attempts.append(set(scopes))
            if len(attempts) <= 2:
                raise TimeoutError
            await real_write(scopes)
            if len(attempts) == 3:
                # A new commit for this same scope misses its publish while
                # the previous retry is awaiting its acknowledgement.
                with patch.object(live_changes, "_write_scopes", AsyncMock(side_effect=TimeoutError)):
                    await live_changes.bump({"d:branch", "activity"})

        schedule = SimpleNamespace(create_task=asyncio.create_task, sleep=pause, CancelledError=asyncio.CancelledError)
        with patch.object(live_changes, "_write_scopes", write), patch.object(live_changes, "asyncio", schedule):
            await live_changes.bump({"d:branch"})
            self.assertEqual(await live_changes.read_poll(affected), {"version": None})
            await live_changes._retries.get().task
        self.assertEqual(delays, [1, 2, 1])
        self.assertEqual(attempts[-1], {"d:branch", "activity"})
        await scale_store.close()
        updated = await live_changes.read_poll(affected)
        self.assertIsNotNone(updated["version"])
        self.assertNotEqual(first["version"], updated["version"])
        self.assertNotEqual(first["activity_version"], updated["activity_version"])
        self.assertEqual(unrelated["version"], (await live_changes.read_poll(other))["version"])
        self.assertEqual(updated, await live_changes.read_poll(affected))

    async def test_excess_pending_scopes_coalesce_to_one_refresh(self):
        user = _dealer("a")
        first = await live_changes.read_poll(user)
        with patch.object(live_changes, "_RETRY_LIMIT", 2), \
                patch.object(scale_store, "redis_client", side_effect=TimeoutError):
            await live_changes.bump({"d:other", "d:branch"})
            retries = live_changes._retries.get()
            await live_changes.bump({"d:branch"})
            self.assertEqual(len(retries.pending), 2)
            await live_changes.bump({"d:third"})
            self.assertEqual(len(retries.pending), 1)
        await retries.task
        recovered = await live_changes.read_poll(user)
        self.assertIsNotNone(recovered["version"])
        self.assertNotEqual(first["version"], recovered["version"])
        self.assertEqual(recovered, await live_changes.read_poll(user))
