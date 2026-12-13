import asyncio
import base64
import io
import json
import threading
from concurrent.futures import ThreadPoolExecutor
from unittest.mock import Mock
from time import perf_counter

from PIL import Image

from core import cover_view


def test_thumbnail_warnings_are_deduplicated_across_threads(monkeypatch):
    from core import util
    monkeypatch.setattr(util, "_WARNED", {})
    monkeypatch.setattr(util, "WARN_ONCE_KEYS", 2)
    log = Mock()
    start = threading.Barrier(8)

    def warn(_):
        start.wait(timeout=5)
        return util.warn_once(log, "invalid-photo", "Invalid thumbnail")

    with ThreadPoolExecutor(max_workers=8) as workers:
        assert sum(workers.map(warn, range(8))) == 1
    log.warning.assert_called_once_with("Invalid thumbnail")


def test_list_projection_preserves_metadata_stripping_and_order():
    buf = io.BytesIO()
    im = Image.new("RGB", (20, 20), "red")
    exif = Image.Exif()
    exif[270] = "private camera description"
    im.save(buf, format="JPEG", exif=exif)
    thumb = "data:image/jpeg;base64," + base64.b64encode(buf.getvalue()).decode("ascii")
    rows = [{"id": str(i), "make_name": "Ford", "thumbnail": thumb, "dealer_email": "private@example.com",
             "price": 12345} for i in range(19)]
    expected = [cover_view.list_card(row) for row in rows]
    result = asyncio.run(cover_view.list_cards(rows))
    assert result == expected
    assert [row["id"] for row in result] == [row["id"] for row in rows]
    assert all("dealer_email" not in row and "price" not in row for row in result)
    with Image.open(io.BytesIO(base64.b64decode(result[0]["thumbnail"].split(",", 1)[1]))) as cleaned:
        assert not cleaned.getexif()


def test_list_projection_runs_in_worker_and_handles_empty(monkeypatch):
    thread = threading.get_ident()
    def card(row):
        assert threading.get_ident() != thread
        return row
    monkeypatch.setattr(cover_view, "list_card", card)
    assert asyncio.run(cover_view.list_cards([{"id": "a"}])) == [{"id": "a"}]
    assert asyncio.run(cover_view.list_cards([])) == []


def test_thumbnail_batch_keeps_the_event_loop_available():
    """Same rows and output bytes. Record service time and the delay seen by another ready coroutine."""
    buf = io.BytesIO()
    Image.new("RGB", (320, 180), "grey").save(buf, format="JPEG")
    thumb = "data:image/jpeg;base64," + base64.b64encode(buf.getvalue()).decode("ascii")
    rows = [{"id": str(i), "thumbnail": thumb, "make_name": "Ford"} for i in range(96)]

    async def measure(threaded):
        loop = asyncio.get_running_loop()
        probe = loop.create_future()
        start = perf_counter()
        loop.call_soon(lambda: probe.set_result((perf_counter() - start) * 1000))
        result = await cover_view.list_cards(rows) if threaded else [cover_view.list_card(row) for row in rows]
        elapsed = (perf_counter() - start) * 1000
        delay = await probe
        return result, elapsed, delay

    async def compare():
        await cover_view.list_cards(rows[:1])
        return await measure(False), await measure(True)

    before, after = asyncio.run(compare())
    assert before[0] == after[0]
    size = len(json.dumps(after[0], separators=(",", ":")).encode())
    print(f"96 projected rows, {size} bytes each run. Wall {before[1]:.1f} -> {after[1]:.1f} ms. "
          f"Ready coroutine delay {before[2]:.1f} -> {after[2]:.1f} ms.")


def test_workers_are_limited_and_cancelled_request_skips_next_chunk(monkeypatch):
    async def scenario():
        from anyio import wait_all_tasks_blocked
        loop = asyncio.get_running_loop()
        entered = asyncio.Queue()
        gate = threading.Event()
        projected = []

        def project(row):
            if row["i"] == 0:
                loop.call_soon_threadsafe(entered.put_nowait, row["request"])
                assert gate.wait(10)
            projected.append((row["request"], row["i"]))
            return row

        monkeypatch.setattr(cover_view, "list_card", project)
        tasks = [asyncio.create_task(cover_view.list_cards([{"request": r, "i": i} for i in range(32)]))
                 for r in range(3)]
        try:
            first = await asyncio.wait_for(entered.get(), 5)
            await asyncio.wait_for(entered.get(), 5)
            await wait_all_tasks_blocked()
            stats = cover_view._list_card_limiter.get().statistics()
            assert (stats.borrowed_tokens, stats.tasks_waiting) == (2, 1)
            tasks[first].cancel()
        finally:
            gate.set()
        results = await asyncio.gather(*tasks, return_exceptions=True)
        assert isinstance(results[first], asyncio.CancelledError)
        assert all(len(rows) == 32 for i, rows in enumerate(results) if i != first)
        assert (first, 16) not in projected

    asyncio.run(scenario())
