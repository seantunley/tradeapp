"""Separate, process-local CPU budgets for images and report generation.

Admission happens before submitting work, so the executor's internal queue can
never grow beyond our budget. Disconnecting a caller cannot free a running slot.
Only counters are exported; no arguments or customer data leave the process.
"""
from __future__ import annotations

import asyncio
import contextvars
import os
import threading
from concurrent.futures import ThreadPoolExecutor

from fastapi import HTTPException


class BoundedPool:
    def __init__(self, name: str, workers: int, max_pending: int):
        self.name = name
        self.workers = workers
        self.max_pending = max_pending
        self._lock = threading.Lock()
        self._executor = None
        self._closing = False
        self._active = self._outstanding = self._accepted = self._rejected = 0

    def snapshot(self) -> dict:
        with self._lock:
            return {"workers": self.workers, "max_pending": self.max_pending,
                    "active": self._active, "pending": self._outstanding - self._active,
                    "accepted": self._accepted, "rejected": self._rejected}

    async def run(self, function, /, *args, **kwargs):
        context = contextvars.copy_context()

        def execute():
            with self._lock:
                self._active += 1
            try:
                return context.run(function, *args, **kwargs)
            finally:
                with self._lock:
                    self._active -= 1
                    self._outstanding -= 1

        with self._lock:
            if self._closing or self._outstanding >= self.workers + self.max_pending:
                self._rejected += 1
                raise HTTPException(503, "Server is busy. Please retry shortly.", headers={"Retry-After": "2"})
            if self._executor is None:
                self._executor = ThreadPoolExecutor(max_workers=self.workers, thread_name_prefix=self.name)
            future = self._executor.submit(execute)
            self._outstanding += 1
            self._accepted += 1

        # A cancelled executor future can still occupy a queue entry with its
        # arguments until a worker picks it up. Retain admission until then.
        result = asyncio.wrap_future(future)
        try:
            return await asyncio.shield(result)
        except asyncio.CancelledError:
            result.add_done_callback(lambda done: None if done.cancelled() else done.exception())
            raise

    def close(self):
        with self._lock:
            if self._executor is None:
                return
            self._closing = True
            executor = self._executor
        executor.shutdown(wait=True)
        with self._lock:
            self._executor = None
            self._closing = False


_image_workers = max(1, int(os.environ.get("PHOTO_UPLOAD_SLOTS") or 2))
_report_workers = max(1, int(os.environ.get("STORED_DOCUMENTS_MAX_BUILDS") or 4))
images = BoundedPool("images", _image_workers, _image_workers * 4)
reports = BoundedPool("reports", _report_workers,
                      max(1, int(os.environ.get("STORED_DOCUMENTS_MAX_WAITING") or _report_workers * 4)))
# A hit needs only lightweight fingerprint/integrity checks. It should never
# queue behind an entire render or batch of image conversions.
checks = BoundedPool("checks", 1, reports.max_pending + reports.workers)


def snapshot() -> dict:
    return {"images": images.snapshot(), "reports": reports.snapshot(), "checks": checks.snapshot()}


async def shutdown() -> None:
    await asyncio.gather(asyncio.to_thread(images.close), asyncio.to_thread(reports.close), asyncio.to_thread(checks.close))
