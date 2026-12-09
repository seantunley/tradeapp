"""Representative synthetic EXPLAIN (ANALYZE, BUFFERS) of the real dashboard routes.

Run against the disposable CI Postgres only, never a hosted or customer database.
Measure actual emitted SQL/bind parameters via a scoped asyncpg observer. EXPLAIN
executes the SELECT again: these plans are diagnostic, NOT browser or API timings.
No query text, bound values, result rows, identifiers or private records exported.
"""
import argparse
import asyncio
from collections import Counter
from datetime import datetime, timedelta, timezone
import json
import os
from pathlib import Path
import sys
from urllib.parse import urlsplit

sys.path.insert(0, str(Path.cwd()))
PLAN_LIMIT = 60
CARS = 10_000
OFFERS = 20_000
UID = "plan-user"
OWNER = "plan-dealer-0"


def compact_plan(raw):
    root = raw["Plan"]
    nodes = []
    def visit(node, depth=0):
        if len(nodes) >= 100 or depth > 15:
            return
        # Index names are source-defined schema identifiers, not record values.
        keep = ("Node Type", "Join Type", "Index Name", "Plan Rows", "Actual Rows",
                "Actual Loops", "Actual Total Time", "Rows Removed by Filter",
                "Shared Hit Blocks", "Shared Read Blocks", "Temp Read Blocks",
                "Temp Written Blocks", "Sort Method", "Sort Space Used", "Sort Space Type")
        nodes.append({"depth": depth, **{k: node[k] for k in keep if k in node}})
        for sub in node.get("Plans", []):
            visit(sub, depth + 1)
    visit(root)
    return {"planning_ms": raw.get("Planning Time"), "execution_ms": raw.get("Execution Time"),
            "nodes": nodes, "node_limit_reached": len(nodes) >= 100}


async def run(args):
    url = urlsplit(os.environ.get("DATABASE_URL", ""))
    if (os.environ.get("APP_ENV") != "test" or url.hostname not in {"localhost", "127.0.0.1"}
            or url.path != "/tradeapp_perf" or os.environ.get("DB_NAME") != "t_perf_plan"):
        raise RuntimeError("Requires disposable loopback performance DB and t_perf_plan schema")
    import asyncpg
    import docstore
    import httpx
    import query_indexes
    import unique_indexes
    import server
    from core.db import db

    async def no_outbound(self, request, *a, **kw):
        raise httpx.ConnectError("No external traffic in SQL plan fixture", request=request)
    # The local ASGI client uses its original send method; external provider HTTP
    # remains blocked during seed/route execution.
    original_send = httpx.AsyncClient.send
    httpx.AsyncClient.send = no_outbound
    now = datetime.now(timezone.utc)
    stamp = now.isoformat()
    payload = {"revision": args.revision, "schema": 1, "fixture": {"cars": CARS, "offers": OFFERS, "dealerships": 10},
               "method": "EXPLAIN ANALYZE BUFFERS of actual SELECTs; synthetic local PG18; extra EXPLAIN execution excluded from API latency",
               "routes": {}}
    originals = {name: getattr(asyncpg.Connection, name) for name in ("fetch", "fetchrow", "fetchval")}
    capture = None

    def intercept(name):
        async def wrapped(conn, query, *params, **kwargs):
            nonlocal capture
            text = query.strip()
            relevant = capture is not None and text.upper().startswith(("SELECT ", "WITH ")) and (
                '"submissions"' in text or '"cover_offers"' in text or '"cover_declines"' in text)
            if relevant:
                capture["sql_queries"] += 1
                if len(capture["plans"]) < PLAN_LIMIT:
                    # Original fetch bypasses observer, and the existing request's
                    # transaction/parameters/schema are preserved. Only actual SELECTs.
                    explained = await originals["fetch"](conn, "EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) " + query, *params)
                    value = explained[0][0]
                    plan = json.loads(value) if isinstance(value, str) else value
                    capture["plans"].append(compact_plan(plan[0]))
            return await originals[name](conn, query, *params, **kwargs)
        return wrapped

    try:
        await db.dealerships.insert_many([{"id": f"plan-dealer-{i}", "name": f"Fixture dealer {i}", "active": True}
                                           for i in range(10)])
        await db.users.insert_one({"id": UID, "role": "dealer", "email": "plan@example.invalid", "active": True,
                                   "dealership_id": OWNER, "is_cover_agent": True, "is_manager": True,
                                   "password_hash": await asyncio.to_thread(server.hash_password, "Synthetic-only-2")})
        for lo in range(0, CARS, 500):
            await db.submissions.insert_many([
                {"id": f"plan-car-{i}", "reference": f"PLAN-{i}", "dealer_id": UID if i % 10 == 0 else "fixture-owner",
                 "dealership_id": f"plan-dealer-{i % 10}", "status": "priced", "make_name": "VW",
                 "model_name": "Polo", "year_registered": 2021, "mileage": 50000,
                 "created_at": (now - timedelta(seconds=i)).isoformat(), "priced_at": stamp}
                for i in range(lo, min(lo+500, CARS))])
        for lo in range(0, OFFERS, 500):
            await db.cover_offers.insert_many([
                {"id": f"plan-offer-{i}", "submission_id": f"plan-car-{i % CARS}",
                 "agent_user_id": UID if i < 2000 and i % 10 != 0 else f"other-agent-{i // CARS}",
                 "agent_dealership_id": OWNER if i < 2000 and i % 10 != 0 else "plan-dealer-8",
                 "created_at": (now - timedelta(seconds=i % 3600)).isoformat(),
                 "status": "active" if i % 3 else "declined", "price_zar": 50000+i}
                for i in range(lo, min(lo+500, OFFERS))])
        # Use existing source index installers, then analyze the actual fixture.
        await unique_indexes.ensure_unique_indexes(db)
        await query_indexes.ensure_query_indexes(db, only={"submissions", "cover_offers", "cover_declines"})
        pool = await db.client._pool.get()
        async with pool.acquire() as conn:
            for table in (db.submissions._tbl, db.cover_offers._tbl, db.cover_declines._tbl):
                await conn.execute(f"ANALYZE {table}")
        token = server.sign_token(UID, "plan@example.invalid", "dealer", amr=("pwd", "otp"))
        # Execute the real app's routes, not reimplemented benchmark SQL.
        paths = ["/api/submissions/my", "/api/cover/submissions", "/api/cover/mine?all=1&page=0&limit=200"]
        # Explicit matrix contract: FastAPI may nest included routes, so app.routes
        # introspection is not proof that the new route is unavailable.
        if args.expect_dashboard:
            paths += ["/api/dashboard/home", "/api/cover/home-history", "/api/submissions/board"]
        for name in originals:
            setattr(asyncpg.Connection, name, intercept(name))
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=server.app), base_url="http://test") as api:
            for path in paths:
                label = path.split("?")[0]
                capture = {"sql_queries": 0, "plans": []}
                payload["routes"][label] = capture
                req = api.build_request("GET", path, headers={"Authorization": "Bearer " + token})
                response = await original_send(api, req)
                capture["status"] = response.status_code
                capture["response_bytes"] = len(response.content)
                capture["plans_complete"] = capture["sql_queries"] == len(capture["plans"])
                capture = None
                if response.status_code != 200:
                    raise RuntimeError("Synthetic route returned non-success: " + label)
        if not all(r["plans"] for r in payload["routes"].values()):
            raise RuntimeError("No query plan captured for a route")
    finally:
        capture = None
        for name, original in originals.items():
            setattr(asyncpg.Connection, name, original)
        httpx.AsyncClient.send = original_send
        Path(args.output).write_text(json.dumps(payload, indent=2) + "\n")
        # Compact evidence in logs; full sanitized node plans are artifacts.
        print(json.dumps({path: {**{k:v for k,v in row.items() if k != "plans"},
              "plan_execution_ms": [p["execution_ms"] for p in row["plans"]],
              "node_types": dict(Counter(node["Node Type"] for p in row["plans"] for node in p["nodes"]))}
              for path,row in payload["routes"].items()}), flush=True)
        await docstore.close_loop_pools()


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--revision", required=True)
    parser.add_argument("--output", required=True)
    parser.add_argument("--expect-dashboard", action="store_true")
    asyncio.run(run(parser.parse_args()))
