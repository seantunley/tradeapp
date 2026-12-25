"""Bound API concurrency without letting slow market searches occupy every request slot."""
import asyncio

from fastapi.responses import JSONResponse

from services import live_listings


async def admit(request, call_next, gates, limit, wait):
    path = request.url.path
    if not path.startswith("/api/") or path in ("/api/operations/live", "/api/operations/ready"):
        return await call_next(request)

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
