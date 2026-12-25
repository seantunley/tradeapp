"""Bound API concurrency without letting slow market searches occupy every request slot."""
import asyncio
import time
from typing import Optional

from fastapi.responses import JSONResponse

from services import live_listings


# When this server got its first real request (monotonic): by then the hosting sends them here and no longer to the
# server before it. The hosting's own readiness checks come earlier and don't count.
first_request_at: Optional[float] = None


async def admit(request, call_next, gates, limit, wait):
    global first_request_at
    path = request.url.path
    if not path.startswith("/api/") or path in ("/api/operations/live", "/api/operations/ready"):
        return await call_next(request)
    if first_request_at is None:
        first_request_at = time.monotonic()

    loop = asyncio.get_running_loop()
    if loop not in gates:
        gates[loop] = asyncio.Semaphore(limit), asyncio.Semaphore(live_listings.local_wait_limit(limit))
    api, market = gates[loop]
    market_taken = False
    try:
        try:
            # One wait deadline across both gates. Count each open market request,
            # even when several callers will join the same underlying search.
            async with asyncio.timeout(wait):
                if request.method == "GET" and path.rstrip("/") in ("/api/live-listings", "/api/live-listings/details"):
                    await market.acquire()
                    market_taken = True
                await api.acquire()
        except TimeoutError:
            # Only refusals before any handler ran are safe for the app to replay (#1023).
            return JSONResponse(status_code=503, headers={"Retry-After": "5"},
                                content={"detail": "The system is busy right now. Please try again in a moment.",
                                         "code": "NOT_ADMITTED"})
        try:
            return await call_next(request)
        finally:
            api.release()
    finally:
        if market_taken:
            market.release()
