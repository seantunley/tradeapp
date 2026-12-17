"""#1302. Exercise the real family check with controllable storage and clocks."""
import asyncio
from types import SimpleNamespace
from unittest import IsolatedAsyncioTestCase
from unittest.mock import AsyncMock, patch

from fastapi import HTTPException


class TestConcurrentSessionReads(IsolatedAsyncioTestCase):
    def setUp(self):
        from core import session_family

        self.family = session_family
        self.now = 100.0
        self.row = {"user_id": "u", "deadline": 999, "revoked_at": None}
        self.calls = 0

        async def lookup(*args):
            self.calls += 1
            await asyncio.sleep(0)
            return dict(self.row)

        self.table = SimpleNamespace(find_one=lookup)
        changes = patch.multiple(session_family, db=SimpleNamespace(session_families=self.table),
                                 _live={}, _now=lambda: self.now)
        changes.start()
        self.addCleanup(changes.stop)

    async def check(self, fresh=False, user="u"):
        await self.family.check_live("f", user, "expired", fresh=fresh)

    async def test_cold_burst_then_expiry_and_independent_writes(self):
        await asyncio.gather(*(self.check() for _ in range(12)))
        self.assertEqual(self.calls, 1)
        self.now += self.family.LIVE_CACHE_S
        await asyncio.gather(*(self.check() for _ in range(4)))
        self.assertEqual(self.calls, 2)
        await asyncio.gather(self.check(True), self.check(True))
        self.assertEqual(self.calls, 4)
        with self.assertRaises(HTTPException):
            await self.check(user="different")
        self.assertEqual(self.calls, 5)

    async def test_transaction_rechecks_and_idle_deadline_are_independent_of_cached_reads(self):
        await self.check()
        token = self.family.docstore._TX_CONN.set(object())
        try:
            await self.check()
            self.assertEqual(self.calls, 2)
        finally:
            self.family.docstore._TX_CONN.reset(token)
        self.row["deadline"] = self.now + 1
        await self.check(True)
        self.now += 2
        with self.assertRaises(HTTPException):
            await self.check()

    async def test_local_invalidation_during_read_cannot_repopulate_cache(self):
        started, release = asyncio.Event(), asyncio.Event()

        async def delayed(*args):
            first = dict(self.row)
            started.set()
            await release.wait()
            return first

        self.table.find_one = delayed
        prior = asyncio.create_task(self.check())
        await started.wait()
        following = asyncio.create_task(self.check())
        self.row["revoked_at"] = self.now
        self.family._forget("f")
        release.set()
        await prior
        with self.assertRaises(HTTPException):
            await following
        self.assertNotIn("f", self.family._live)

    async def test_cancelled_request_releases_waiting_reader(self):
        started = asyncio.Event()
        normal = self.table.find_one

        async def blocked(*args):
            started.set()
            await asyncio.Event().wait()

        self.table.find_one = blocked
        pending = asyncio.create_task(self.check())
        await started.wait()
        next_read = asyncio.create_task(self.check())
        self.table.find_one = normal
        pending.cancel()
        with self.assertRaises(asyncio.CancelledError):
            await pending
        await asyncio.wait_for(next_read, 2)
        self.assertEqual(self.calls, 1)


class TestPictureReads(IsolatedAsyncioTestCase):
    async def test_only_missing_or_damaged_pictures_read_original_bytes(self):
        from core import user_photos

        profile = "https://example.test/photo"
        manifest = {"profile_pic": {"original": {}}, "cover_photo": {"original": {}}}
        images = AsyncMock(return_value={"cover_photo": "stored"})
        with patch.object(user_photos, "_manifest", AsyncMock(return_value=manifest)), \
                patch.object(user_photos, "_rebuild", images):
            user = {"id": "u", "profile_pic": profile, "cover_photo": "broken"}
            result = await user_photos.with_originals(user)
            self.assertEqual(result, {**user, "cover_photo": "stored"})
            images.assert_awaited_once_with(manifest, ("cover_photo",))
            user["cover_photo"] = profile
            self.assertEqual(await user_photos.with_originals(user), user)
            images.assert_awaited_once()
