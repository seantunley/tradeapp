"""Local-only reproducible browser acceptance. Uses the real exported app and FastAPI routes.
No production startup, vendor requests, customer data, traces, HARs, cookies or raw URLs in evidence.
This measures a local CI environment, not the hosted network or native render path.
"""
import argparse
import asyncio
import contextlib
from datetime import datetime, timedelta, timezone
import json
import math
import os
from pathlib import Path
import platform
import sys
import subprocess
import tempfile
from urllib.parse import urlsplit

# Import the measured revision, not the acceptance harness checkout.
sys.path.insert(0, str(Path.cwd()))

ORIGIN = "https://localhost:8765"
PRIMARY = "perf-primary"
FIXTURE = 1000


def summary(samples):
    numbers = sorted(row["ms"] for row in samples if row["outcome"] == "ok")
    n = len(numbers)
    def percentile(p, minimum):
        return round(numbers[math.ceil(n * p / 100) - 1], 2) if n >= minimum else None
    return {
        "n": len(samples), "successful": n,
        "failed": len(samples) - n,
        "p50_ms": percentile(50, 1), "p95_ms": percentile(95, 20),
        "p99_ms": percentile(99, 100),
        "samples": samples,
    }


async def run(args):
    # Fail closed before importing the application or touching a database.
    url = urlsplit(os.environ.get("DATABASE_URL", ""))
    if (os.environ.get("APP_ENV") != "test" or url.hostname not in {"127.0.0.1", "localhost"}
            or url.path != "/tradeapp_perf" or os.environ.get("DB_NAME") != "t_perf_acceptance"):
        raise RuntimeError("Acceptance requires a disposable loopback test database")
    import httpx
    import uvicorn
    from playwright.async_api import async_playwright
    from starlette.responses import FileResponse
    from starlette.staticfiles import StaticFiles
    import docstore
    import server
    from core.db import db
    from core.session_cookie import COOKIE
    from core import live_changes

    # No app route is mocked. Block *all* external HTTP from the test server;
    # pre-seeded cached valuation avoids triggering paid-provider requests.
    denied_external = 0
    async def refuse_external(self, request, *a, **kw):
        nonlocal denied_external
        denied_external += 1
        raise httpx.ConnectError("External requests disabled in synthetic acceptance", request=request)
    httpx.AsyncClient.send = refuse_external

    now = datetime.now(timezone.utc)
    stamp = now.isoformat()
    uid, dealer = "perf-user", "perf-dealer"
    await db.dealerships.insert_many([{"id": dealer, "name": "Synthetic dealership", "active": True},
                                     {"id": "perf-foreign", "name": "Synthetic other dealership", "active": True}])
    await db.users.insert_one({"id": uid, "role": "dealer", "email": "synthetic@example.invalid", "active": True,
                               "dealership_id": dealer, "is_cover_agent": True, "is_manager": True,
                               "password_hash": await asyncio.to_thread(server.hash_password, "Synthetic-only-1")})
    rows = [{"id": PRIMARY if i == 0 else f"perf-{i:04}", "reference": f"PERF-{i:04}",
             "dealer_id": uid, "dealership_id": dealer, "status": "priced", "make_name": "VW",
             "model_name": "Polo", "year": 2021, "mileage": 50000,
             "created_at": (now - timedelta(seconds=i)).isoformat(), "priced_at": stamp,
             "market_values": {"status": "ok", "fetched_at": stamp}, "tu_values_trade": 120000}
            for i in range(FIXTURE)]
    rows.append({"id": "perf-other-car", "reference": "FOREIGN-CLOSED", "dealer_id": "other",
                 "dealership_id": "perf-foreign", "status": "declined", "created_at": stamp,
                 "make_name": "Synthetic private"})
    await db.submissions.insert_many(rows)
    token = server.sign_token(uid, "synthetic@example.invalid", "dealer", amr=("pwd", "otp"))
    dist = Path(args.dist).resolve()
    static = StaticFiles(directory=dist)
    if not (dist / "index.html").is_file():
        raise RuntimeError("Missing production web export")

    async def app(scope, receive, send):
        if scope["type"] == "http" and scope["path"].startswith("/api/"):
            return await server.app(scope, receive, send)
        if scope["type"] == "http" and scope["method"] in {"GET", "HEAD"}:
            path = scope["path"].lstrip("/")
            full = (dist / path).resolve()
            if dist in full.parents and full.is_file():
                return await static(scope, receive, send)
            if "." not in Path(path).name:
                return await FileResponse(dist / "index.html")(scope, receive, send)
        return await static(scope, receive, send)

    # No production lifespan or background services; canonical route middleware,
    # session authorization and PostgreSQL queries still execute.
    # Real secure-cookie transport on loopback. Ephemeral self-signed certificate
    # never enters a log, build, repository or artifact.
    tls = tempfile.TemporaryDirectory(prefix="tradeapp-perf-tls-")
    cert, key = Path(tls.name) / "cert.pem", Path(tls.name) / "key.pem"
    subprocess.run(["openssl", "req", "-x509", "-newkey", "rsa:2048", "-sha256",
                    "-nodes", "-days", "1", "-subj", "/CN=localhost",
                    "-addext", "subjectAltName=DNS:localhost",
                    "-keyout", str(key), "-out", str(cert)],
                   check=True, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    uv = uvicorn.Server(uvicorn.Config(app, host="127.0.0.1", port=8765,
                                       ssl_certfile=str(cert), ssl_keyfile=str(key),
                                       lifespan="off", access_log=False, log_level="warning"))
    server_task = asyncio.create_task(uv.serve())
    samples = {k: [] for k in ("cold_authenticated_home", "home_to_submissions", "submissions_to_home",
                               "vehicle_detail", "board_filter")}
    browser_version = None
    errors = 0
    api_outcomes = {}
    failed_checks = []

    async def snapshot(page):
        return await page.evaluate("""() => ({
          t: performance.now(),
          origin: performance.timeOrigin,
          api: performance.getEntriesByType('resource').filter(x => {
            const u = new URL(x.name); return u.origin === location.origin && u.pathname.startsWith('/api/');
          }).length,
          bytes: performance.getEntriesByType('resource').filter(x => {
            const u = new URL(x.name); return u.origin === location.origin;
          }).reduce((n, x) => n + (x.transferSize || 0), 0),
          longTasks: window.__perfLongTasks || 0,
          heap: performance.memory?.usedJSHeapSize ?? null
        })""")

    async def paint(page):
        await page.evaluate("() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))")

    async def measure(page, name, action, ready, *, cold=False):
        before = None if cold else await snapshot(page)
        try:
            await action()
            await ready()
            await paint(page)
            after = await snapshot(page)
            if before is not None and before["origin"] != after["origin"]:
                # Warm navigation must not reload the document. Fail rather than subtract
                # two unrelated monotonic time origins or mislabel a second cold load.
                failed_checks.append({"journey": name, "unexpected_document_reload": True})
                raise RuntimeError("Unexpected document navigation")
            before = before or {"t": 0, "api": 0, "bytes": 0, "longTasks": 0, "heap": None}
            if after["t"] < before["t"]:
                raise RuntimeError("Invalid monotonic timing")
            samples[name].append({
                "outcome": "ok", "ms": round(after["t"] - before["t"], 2),
                "api_completed": max(0, after["api"] - before["api"]),
                "resource_transfer_bytes": max(0, after["bytes"] - before["bytes"]),
                "long_tasks": max(0, after["longTasks"] - before["longTasks"]),
                "heap_bytes_approx": after["heap"],
            })
        except Exception:
            # Do not save screenshots, exception strings, page contents or traces.
            failed_checks.append({"journey": name, "home_page_visible": await page.get_by_test_id("home-page").is_visible(),
                                  "home_primary_visible": await page.get_by_test_id("home-open-" + PRIMARY).is_visible(),
                                  "submissions_visible": await page.get_by_test_id("subs-table").is_visible()})
            samples[name].append({"outcome": "failed"})
            raise RuntimeError("Synthetic journey failed: " + name) from None

    try:
        for _ in range(200):
            if uv.started:
                break
            if server_task.done():
                raise RuntimeError("Local API server stopped")
            await asyncio.sleep(.05)
        if not uv.started:
            raise RuntimeError("Local API server did not start")
        async with async_playwright() as pw:
            browser = await pw.chromium.launch()
            browser_version = browser.version
            try:
                # Fresh browser contexts for five cold authenticated samples.
                # Reuse the final context for twenty warm transitions. Chromium
                # service worker disabled: the dedicated PWA/offline gate remains separate.
                for i in range(5):
                    context = await browser.new_context(viewport={"width": 1440, "height": 900},
                                                        service_workers="block", ignore_https_errors=True)
                    try:
                        async def allow_local(route):
                            if urlsplit(route.request.url).hostname not in {"localhost", "127.0.0.1"}:
                                await route.abort()
                            else:
                                await route.continue_()
                        await context.route("**/*", allow_local)
                        await context.add_cookies([{"name": COOKIE, "value": token, "url": ORIGIN + "/",
                                                    "httpOnly": True, "secure": True, "sameSite": "Strict"}])
                        await context.add_init_script("""() => {
                          window.__perfLongTasks = 0;
                          performance.setResourceTimingBufferSize(20000);
                          try { new PerformanceObserver(list => {
                            window.__perfLongTasks += list.getEntries().length;
                          }).observe({type: 'longtask', buffered: true}); } catch {}
                        }""")
                        page = await context.new_page()
                        page.set_default_timeout(25000)
                        def error(_):
                            nonlocal errors
                            errors += 1
                        page.on("pageerror", error)
                        def response(res):
                            path = urlsplit(res.url).path
                            if not path.startswith("/api/"):
                                return
                            route = path if path in {"/api/auth/me", "/api/dashboard/home", "/api/submissions/my", "/api/cover/submissions", "/api/changes", "/api/cover/home-history"} else "other_api"
                            key = route + ":" + str(res.status // 100) + "xx"
                            api_outcomes[key] = api_outcomes.get(key, 0) + 1
                        page.on("response", response)
                        async def home_ready():
                            await page.get_by_test_id("home-open-" + PRIMARY).wait_for(state="visible")
                        await measure(page, "cold_authenticated_home",
                                      lambda: page.goto(ORIGIN, wait_until="domcontentloaded"), home_ready, cold=True)
                        assert not await page.get_by_text("FOREIGN-CLOSED", exact=True).count()
                        if i != 4:
                            continue
                        for _ in range(20):
                            async def subs_ready():
                                await page.get_by_test_id("subs-open-" + PRIMARY).wait_for(state="visible")
                            await measure(page, "home_to_submissions",
                                          lambda: page.get_by_test_id("home-todo").get_by_text("Submissions", exact=True).click(), subs_ready)
                            async def detail_ready():
                                await page.get_by_test_id("download-pdf").wait_for(state="visible")
                            await measure(page, "vehicle_detail",
                                          lambda: page.get_by_test_id("subs-open-" + PRIMARY).click(), detail_ready)
                            await page.get_by_test_id("back").click()
                            await subs_ready()
                            async def filter_ready():
                                await page.get_by_test_id("subs-f-all").wait_for(state="visible")
                            await measure(page, "board_filter",
                                          lambda: page.get_by_test_id("subs-f-done").click(), filter_ready)
                            await page.get_by_test_id("subs-f-all").click()
                            await subs_ready()
                            # App navigation, not a new document load. The back route
                            # may be replaced by the app's Submissions button, so use its Home link.
                            home = page.get_by_role("link", name="Home", exact=True)
                            await measure(page, "submissions_to_home", lambda: home.first.click(), home_ready)
                    finally:
                        await context.close()
            finally:
                await browser.close()
    finally:
        result = {
            "schema": 1, "revision": args.revision, "environment": "isolated loopback CI, no hosted network",
            "chromium": browser_version, "platform": platform.platform(), "fixture_rows": FIXTURE,
            "flags": {k: os.environ.get(k) for k in ("EXPO_PUBLIC_SHARED_LISTS", "EXPO_PUBLIC_HOME_CORE",
                        "EXPO_PUBLIC_PERF_PREFETCH", "EXPO_PUBLIC_CHANGE_WAIT", "EXPO_PUBLIC_WEB_SESSION_COOKIE")},
            "method": "Playwright action to visible authorized content plus two animation frames; includes automation overhead; not a direct GPU paint measure",
            "service_worker": "blocked; PWA/offline acceptance separate", "http_cache": "disabled by Playwright request interception; application memory still exercised",
            "tls": "ephemeral self-signed loopback only", "page_errors": errors,
            "blocked_external_server_calls": denied_external, "api_outcomes": api_outcomes, "failed_checks": failed_checks,
            "journeys": {k: summary(v) for k, v in samples.items()},
        }
        Path(args.output).write_text(json.dumps(result, indent=2) + "\n")
        print(json.dumps({"api_outcomes": api_outcomes, "failed_checks": failed_checks, "page_errors": errors}), flush=True)
        uv.should_exit = True
        with contextlib.suppress(asyncio.TimeoutError):
            await asyncio.wait_for(server_task, 10)
        tls.cleanup()
        await docstore.close_loop_pools()


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--dist", required=True)
    parser.add_argument("--revision", required=True)
    parser.add_argument("--output", required=True)
    asyncio.run(run(parser.parse_args()))
