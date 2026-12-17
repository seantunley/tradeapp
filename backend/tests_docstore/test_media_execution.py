"""The CPU queues remain separate and bounded even when callers disconnect."""
import asyncio
import contextvars
import threading
import unittest

from fastapi import HTTPException

from core import media_execution as media


class MediaExecutionTests(unittest.IsolatedAsyncioTestCase):
    async def test_disconnected_callers_still_count_until_the_worker_finishes(self):
        pool = media.BoundedPool("test-images", 1, 1)
        entered = threading.Event()
        release = threading.Event()

        def busy():
            entered.set()
            release.wait(5)

        running = asyncio.create_task(pool.run(busy))
        try:
            self.assertTrue(await asyncio.to_thread(entered.wait, 2))
            waiting = asyncio.create_task(pool.run(str, "queued"))
            await asyncio.sleep(0)
            for task in (running, waiting):
                task.cancel()
                with self.assertRaises(asyncio.CancelledError):
                    await task
            with self.assertRaises(HTTPException) as exc:
                await pool.run(str, "overflow")
            self.assertEqual(exc.exception.status_code, 503)
            self.assertIn("Retry-After", exc.exception.headers)
            self.assertEqual(pool.snapshot(), {"workers": 1, "max_pending": 1, "active": 1, "pending": 1,
                                               "accepted": 2, "rejected": 1})
        finally:
            release.set()
            await asyncio.to_thread(pool.close)
        self.assertEqual(pool.snapshot()["active"] + pool.snapshot()["pending"], 0)

    async def test_pool_isolation_context_and_recovery_from_error(self):
        marker = contextvars.ContextVar("marker")
        marker.set("caller")

        def identify():
            return threading.current_thread().name.partition("_")[0], marker.get()

        try:
            found = await asyncio.gather(*(pool.run(identify) for pool in (media.images, media.reports, media.checks)))
            self.assertEqual(found, [("images", "caller"), ("reports", "caller"), ("checks", "caller")])
            with self.assertRaises(ValueError):
                await media.checks.run(int, "invalid")
            self.assertEqual(await media.checks.run(int, "7"), 7)
            self.assertEqual(media.snapshot()["checks"]["active"], 0)
        finally:
            await media.shutdown()
