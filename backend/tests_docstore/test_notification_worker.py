"""Only durable outbox leases cross the API / notification worker boundary."""
import asyncio
import os
import unittest
from types import SimpleNamespace
from unittest.mock import AsyncMock, MagicMock, patch

from core import notify_outbox
from notification_worker import register_senders


class NotificationWorkerTests(unittest.IsolatedAsyncioTestCase):
    def test_worker_registers_all_senders_and_dead_letter_hook(self):
        register_senders()
        self.assertIn("notify.v1", notify_outbox.ON_DEAD)
        self.assertIn("audit_event", notify_outbox.SENDERS)

    async def test_external_mode_does_not_start_delivery_after_api_commit(self):
        with patch.dict(os.environ, TRADEAPP_NOTIFY_MODE="external"), patch.object(notify_outbox, "drain") as drain:
            notify_outbox.kick()
            await asyncio.sleep(0)
            drain.assert_not_called()
        with patch.dict(os.environ, TRADEAPP_NOTIFY_MODE="unknown"), self.assertRaises(RuntimeError):
            notify_outbox.embedded()
        with patch.dict(os.environ, TRADEAPP_NOTIFY_MODE="embedded"):
            self.assertTrue(notify_outbox.embedded())

    async def test_stop_finishes_claim_before_returning_and_does_not_lease_next(self):
        stop = asyncio.Event()
        rows = [{"id": "first"}, {"id": "second"}]
        db = MagicMock()
        collection = db[notify_outbox.COLL]
        collection.find.return_value.sort.return_value.limit.return_value.to_list = AsyncMock(return_value=rows)
        collection.update_one = AsyncMock(return_value=SimpleNamespace(modified_count=1))

        async def finish(row, token):
            stop.set()
            await asyncio.sleep(0)
            return True

        with patch.object(notify_outbox, "db", db), patch.object(notify_outbox, "_deliver", side_effect=finish):
            self.assertEqual(await notify_outbox.drain(stop=stop), 1)
        collection.update_one.assert_awaited_once()

    async def test_external_worker_interrupts_idle_wait(self):
        stop, started = asyncio.Event(), asyncio.Event()

        async def idle(**kwargs):
            started.set()
            return 0

        with patch.object(notify_outbox, "drain", side_effect=idle) as drain:
            task = asyncio.create_task(notify_outbox.run_forever(stop=stop))
            try:
                await asyncio.wait_for(started.wait(), 2)
            finally:
                stop.set()
                await asyncio.wait_for(task, 2)
            drain.assert_awaited_once_with(stop=stop)
            self.assertIsNone(notify_outbox._wake)
