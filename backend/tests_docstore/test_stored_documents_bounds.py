"""Review of #430: builds stay bounded when callers time out or go away (a builder's worker thread can't be stopped,
so its slot is held until it really ends), the queue for a slot is bounded, and a session that ran out while a PDF
was being built is refused. No database needed."""
import asyncio
import threading
import time

import pytest
from fastapi import HTTPException


@pytest.fixture
def sd(monkeypatch):
    from core import stored_documents
    stored_documents._slots.clear()
    monkeypatch.setattr(stored_documents, "MAX_BUILDS", 1)
    monkeypatch.setattr(stored_documents, "MAX_WAITING", 2)
    monkeypatch.setattr(stored_documents, "ADMISSION_WAIT", 0.05)
    monkeypatch.setattr(stored_documents, "BUILD_TIMEOUT", 0.05)
    yield stored_documents
    stored_documents._slots.clear()


def blocked_builder(gate: threading.Event, running: list):
    """A builder whose work is in a worker thread, as the real ones are (asyncio.to_thread), blocked until `gate`."""
    def work():
        running.append(1)
        gate.wait(5)
        running.pop()
        return b"%PDF-late"

    async def build():
        return await asyncio.to_thread(work)
    return build


@pytest.fixture(params=("direct", "disabled"))
def admit(request, monkeypatch, sd):
    """#439: exercise the public entry point with storage off as well as the underlying queue."""
    if request.param == "direct":
        return sd._build
    monkeypatch.delenv("STORED_DOCUMENTS_ENABLED", raising=False)

    async def unchanged(user):
        return "owner", "fp"

    async def download(build):
        return await sd.stored_pdf("car", "valuation", "owner", "fp", build, requested_by={}, recheck=unchanged)
    return download


def test_timeouts_and_cancellations_never_start_more_builds_than_the_slots(sd, admit):
    gate, running = threading.Event(), []
    build = blocked_builder(gate, running)

    async def scenario():
        statuses = []
        for _ in range(3):  # repeated timeouts: the first build still runs, so no other may start
            try:
                await admit(build)
            except HTTPException as e:
                statuses.append(e.status_code)
        caller = asyncio.ensure_future(admit(build))  # a caller that goes away while it waits for the slot
        await asyncio.sleep(0.01)
        caller.cancel()
        await asyncio.gather(caller, return_exceptions=True)
        await asyncio.sleep(0.05)
        peak = len(running)
        held = sd._slots[asyncio.get_running_loop()]["sem"].locked()
        gate.set()
        for _ in range(200):  # the worker ends: its slot comes back
            if not sd._slots[asyncio.get_running_loop()]["sem"].locked():
                break
            await asyncio.sleep(0.01)
        after = await admit(_quick)
        return statuses, peak, held, after

    async def _quick():
        return b"%PDF-ok"

    statuses, peak, held, after = asyncio.run(scenario())
    assert statuses == [503, 503, 503]   # the first timed out, the others found no free slot
    assert peak == 1 and held            # one build at a time, and its slot held while its thread ran
    assert after == b"%PDF-ok"           # once it ended, the slot was free again


def test_the_queue_for_a_slot_is_bounded(sd, monkeypatch, admit):
    monkeypatch.setattr(sd, "ADMISSION_WAIT", 1)
    monkeypatch.setattr(sd, "BUILD_TIMEOUT", 5)
    gate, running = threading.Event(), []

    async def scenario():
        first = asyncio.ensure_future(admit(blocked_builder(gate, running)))
        await asyncio.sleep(0.05)                                    # it holds the only slot
        waiters = [asyncio.ensure_future(admit(blocked_builder(gate, running))) for _ in range(2)]
        await asyncio.sleep(0.05)                                    # two wait: the queue is full
        with pytest.raises(HTTPException) as e:
            await admit(blocked_builder(gate, running))
        gate.set()
        done = await asyncio.gather(first, *waiters)
        return e.value.status_code, done

    status, done = asyncio.run(scenario())
    assert status == 503 and done == [b"%PDF-late"] * 3


def test_a_session_that_ran_out_meanwhile_is_refused():
    from core.auth import reload_user
    for claims in ({"exp": time.time() - 1, "sv": 1, "iat": 1}, {"sv": 1, "iat": 1}):  # expired, or no expiry kept
        with pytest.raises(HTTPException) as e:
            asyncio.run(reload_user({"id": "u1", "role": "dealer", "_session": claims}))
        assert e.value.status_code == 401


def test_the_logo_the_pdfs_draw_is_part_of_the_builder_fingerprint():
    """Review of #445: a new logo changes BUILDER_CODE, so no stored copy keeps the old one."""
    import hashlib

    from core import stored_documents as sd
    assert sd.LOGO.exists() and sd.LOGO in sd.BUILDER_FILES
    other = hashlib.sha256(b"".join(b"another logo" if p == sd.LOGO else p.read_bytes()
                                    for p in sd.BUILDER_FILES)).hexdigest()[:16]
    assert other != sd.BUILDER_CODE
