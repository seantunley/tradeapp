"""Stopping background work (#1539). Python 3.11's asyncio.wait_for returns its result and drops a cancel that arrives in
the same instant: the loop around it carried on, and whoever cancelled it once then waited for ever. No database."""
import asyncio
import collections

import pytest

import governance
from core import job_loop


@pytest.mark.parametrize("turns", range(5))
def test_a_cancel_that_arrives_with_a_log_line_stops_the_writer_and_loses_no_line(monkeypatch, turns):
    async def go():
        stored = []

        async def store(_db, _collection, entry):
            stored.append(entry)

        monkeypatch.setattr(governance, "_store", store)
        monkeypatch.setattr(governance, "_log_backlog", collections.deque())
        monkeypatch.setattr(governance._handler, "queue", asyncio.Queue())
        writer = asyncio.create_task(governance._writer())
        await asyncio.sleep(0.02)  # it is waiting for a line
        governance._handler.queue.put_nowait({"level": "ERROR", "scope": "test", "message": "last line"})
        for _ in range(turns):  # event loop turns between the line and the cancel
            await asyncio.sleep(0)
        writer.cancel()
        await asyncio.wait({writer}, timeout=2)
        assert writer.done()
        assert len(stored) + governance._handler.queue.qsize() + len(governance._log_backlog) == 1

    asyncio.run(go())


@pytest.mark.parametrize("turns", range(4))
def test_a_loop_that_missed_the_cancel_is_asked_again(turns):
    async def go():
        queue = asyncio.Queue()

        async def loop():
            while True:
                await asyncio.wait_for(queue.get(), 60)

        async def failed():
            raise RuntimeError("ended earlier")

        tasks = {asyncio.create_task(loop(), name="loop"), asyncio.create_task(failed(), name="failed")}
        await asyncio.sleep(0.02)
        queue.put_nowait("work")
        for _ in range(turns):
            await asyncio.sleep(0)
        await asyncio.wait_for(job_loop.stop(tasks, ask_again_s=0.05), 5)
        assert all(t.done() for t in tasks)

    asyncio.run(go())


def test_nothing_to_stop():
    asyncio.run(job_loop.stop(set()))
