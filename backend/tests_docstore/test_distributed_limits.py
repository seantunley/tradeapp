"""Shared admissions, revocation, publication and rollback boundaries (#1304)."""
import asyncio
import contextlib
import json
import os
import unittest
import uuid
from types import SimpleNamespace
from unittest.mock import AsyncMock, patch

from fastapi import HTTPException

import docstore
from core import live_changes, read_budget, scale_store, shared_limits


def _dealer(uid, office="branch"):
    return {"id": uid, "role": "dealer", "dealership_id": office}


class Boundaries(unittest.IsolatedAsyncioTestCase):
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
        find = AsyncMock(return_value={"user_id": "u", "deadline": now + 300, "revoked_at": now})
        fake = SimpleNamespace(session_families=SimpleNamespace(find_one=find))
        with patch.object(families, "db", fake), patch.object(scale_store, "enabled", return_value=True), \
                patch.dict(families._live, {"f": (now, "u", now + 300)}):
            with self.assertRaises(HTTPException) as err:
                await families.check_live("f", "u", "signed out")
            self.assertEqual(err.exception.status_code, 401)
            find.assert_awaited_once()


@unittest.skipUnless(os.getenv("TEST_SCALE_REDIS_URL"), "requires isolated test store")
class SharedLimits(unittest.IsolatedAsyncioTestCase):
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
        self.assertTrue(await shared_limits.blocked("u"))
        self.assertFalse(await shared_limits.blocked("v"))
        self.assertTrue(await shared_limits.first_decoy("u", 60))
        self.assertFalse(await shared_limits.first_decoy("u", 60))

    async def test_scoped_publication_survives_client_replacement(self):
        user = {**_dealer("a"), "is_cover_agent": True, "dealership_ids": ["other", "branch"]}
        first = await live_changes.read_poll(user)
        self.assertIsNotNone(first["version"])
        await live_changes.bump({"queue", "d:hidden"})
        await scale_store.close()
        second = await live_changes.read_poll(user)
        self.assertNotEqual(first["version"], second["version"])
        # Read stored tokens directly to avoid a flaky comparison at a staggered minute boundary.
        private = live_changes._key("d:branch")
        token = await scale_store.redis_client().get(private)
        self.assertTrue(token)
        await live_changes.bump({"d:other", "all"})
        self.assertEqual(token, await scale_store.redis_client().get(private))
        self.assertNotEqual(second["dealer_version"], (await live_changes.read_poll(user))["dealer_version"])
