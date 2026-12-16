"""Daily read-only aggregate inputs. Fixed origins, explicit scopes, no raw responses in storage."""
from __future__ import annotations

import asyncio
import json
import math
import os
from datetime import datetime, timedelta, timezone

import httpx


class Missing(Exception):
    """Not configured for this installation."""


def setting(value):
    value = (value or "").strip()
    if not value:
        raise Missing()
    return value


def number(value):
    if isinstance(value, bool) or not isinstance(value, (int, float, str)):
        raise ValueError()
    n = float(value)
    if not math.isfinite(n) or n < 0 or n > 1e18:
        raise ValueError()
    return n


def iso(day):
    return day.isoformat() + "T00:00:00Z"


def window(start, end):
    return {"start": start.isoformat(), "end": (end - timedelta(days=1)).isoformat()}


async def read(http, url, token, *, params=None, query=None, headers=None):
    auth = headers or {"Authorization": "Bearer " + token}
    async with http.stream("POST" if query else "GET", url, headers=auth, params=params, json=query,
                           extensions={"ops_analytics": True}) as response:
        response.raise_for_status()
        buf = bytearray()
        async for chunk in response.aiter_bytes(65536):
            if len(buf) + len(chunk) > 4_000_000:
                raise ValueError()
            buf.extend(chunk)
        payload = json.loads(buf)
        if payload.get("errors"):
            raise ValueError()
        return payload


async def billing_lines(response):
    buf = bytearray()
    async for chunk in response.aiter_bytes(65536):
        if len(buf) + len(chunk) > 16_000_000:
            raise ValueError()
        buf.extend(chunk)
    for line in buf.splitlines():
        if line.strip():
            yield line


async def vercel(http, end):
    project, team = setting(os.getenv("OPS_VERCEL_PROJECT_ID")), setting(os.getenv("OPS_VERCEL_TEAM_ID"))
    # The billing day starts in Pacific time. Keep the last ten fully closed days.
    amounts = {}
    params = {"teamId": team, "from": iso(end - timedelta(days=12)), "to": iso(end)}
    headers = {"Authorization": "Bearer " + setting(os.getenv("COST_VERCEL_TOKEN"))}
    async with http.stream("GET", "https://api.vercel.com/v1/billing/charges", params=params, headers=headers,
                           extensions={"ops_analytics": True}) as response:
        response.raise_for_status()
        async for line in billing_lines(response):
            row = json.loads(line)
            if row["BillingCurrency"] != "USD":
                raise ValueError()
            start = datetime.fromisoformat(row["ChargePeriodStart"])
            stop = datetime.fromisoformat(row["ChargePeriodEnd"])
            if stop > datetime.combine(end, datetime.min.time(), timezone.utc):
                continue
            day = amounts.setdefault(start.date(), {"build": 0., "minutes": 0., "project": 0., "team": 0., "fee": 0.})
            charge = number(row["BilledCost"])
            if row["ServiceName"] == "Pro":
                day["fee"] += charge
                continue
            day["team"] += charge
            if (row.get("Tags") or {}).get("ProjectId") != project:
                continue
            day["project"] += charge
            if row["ServiceName"] == "Build CPU Minutes":
                day["build"] += charge
                day["minutes"] += number(row["ConsumedQuantity"])
    dates = sorted(amounts)[-10:]
    if not dates or dates[-1] < end - timedelta(days=2) or (dates[-1] - dates[0]).days + 1 != len(dates):
        raise ValueError()
    selected = [amounts[d] for d in dates]
    if not any(d["project"] for d in selected):
        raise ValueError()  # untagged or unknown project cannot prove a zero
    return {**window(dates[0], dates[-1] + timedelta(days=1)),
            "plan": "Pro" if all(d["fee"] for d in selected) else "Unknown",
            "days": [{"date": d.isoformat(), **amounts[d]} for d in dates]}


RAIL_RATES = {"MEMORY_USAGE_GB": 10 / 43200, "CPU_USAGE": 20 / 43200, "NETWORK_TX_GB": .05,
              "DISK_USAGE_GB": .15 / 43200, "BACKUP_USAGE_GB": .15 / 43200}
RAIL_QUERY = """query Costs($workspace: String!, $start: DateTime!, $end: DateTime!) {
  workspace(workspaceId: $workspace) { plan }
  usage(workspaceId: $workspace, startDate: $start, endDate: $end, groupBy: [PROJECT_ID],
        measurements: [MEMORY_USAGE_GB, CPU_USAGE, NETWORK_TX_GB, DISK_USAGE_GB, BACKUP_USAGE_GB],
        includeDeleted: true) { measurement value tags { projectId } }
}"""


async def railway(http, end):
    core = setting(os.getenv("COST_RAILWAY_PROJECT_ID"))
    trial = os.getenv("COST_RAILWAY_TRIAL_ID", "").strip()
    if core == trial:
        raise ValueError()
    start = end - timedelta(days=7)
    payload = await read(http, "https://backboard.railway.com/graphql/v2", setting(os.getenv("COST_RAILWAY_TOKEN")),
                         query={"query": RAIL_QUERY, "variables": {"workspace": setting(os.getenv("COST_RAILWAY_WORKSPACE_ID")),
                                                                   "start": iso(start), "end": iso(end)}})
    data = payload["data"]
    plan = data["workspace"]["plan"]
    totals = {}
    for row in data["usage"]:
        key = row["tags"]["projectId"]
        totals[key] = totals.get(key, 0.) + number(row["value"]) * RAIL_RATES[row["measurement"]]
    if core not in totals:
        raise ValueError()
    return {**window(start, end), "plan": {"HOBBY": "Hobby", "PRO": "Pro", "FREE": "Free"}.get(plan, "Unknown"),
            "app": totals[core], "trial": totals.get(trial) if trial else None, "workspace": sum(totals.values())}


NEON_METRICS = ("compute_unit_seconds", "root_branch_bytes_month", "child_branch_bytes_month",
                "instant_restore_bytes_month", "snapshot_storage_bytes_month", "public_network_transfer_bytes")


async def neon(http, end):
    projects = {p.strip() for p in setting(os.getenv("COST_NEON_PROJECT_IDS")).split(",") if p.strip()}
    if not 1 <= len(projects) <= 10:
        raise ValueError()
    start = end - timedelta(days=7)
    params = {"org_id": setting(os.getenv("COST_NEON_ORG_ID")), "from": iso(start), "to": iso(end),
              "granularity": "daily", "metrics": ",".join(NEON_METRICS), "project_ids": ",".join(sorted(projects))}
    value = await read(http, "https://console.neon.tech/api/v2/consumption_history/v2/projects",
                       setting(os.getenv("COST_NEON_API_KEY")), params=params)
    totals = []
    plans = set()
    seen = set()
    for project in value["data"]:
        pid = project["project_id"]
        if pid not in projects:
            continue
        if pid in seen:
            raise ValueError()
        seen.add(pid)
        metrics = {}
        for period in project["periods"]:
            for interval in period["consumption"]:
                if not iso(start)[:10] <= interval["timeframe_start"][:10] < iso(end)[:10]:
                    continue
                plans.add(period["period_plan"].lower())
                for metric in interval["metrics"]:
                    name = metric["metric_name"]
                    if name in NEON_METRICS:
                        metrics[name] = metrics.get(name, 0) + number(metric["value"])
        if "compute_unit_seconds" not in metrics or "root_branch_bytes_month" not in metrics:
            raise ValueError()
        totals.append(metrics)
    if projects != seen:
        raise ValueError()
    return {**window(start, end), "plan": "Launch" if plans == {"launch"} else "Check plan",
            "projects": totals}


WORKER_QUERY = """query Costs($account: String!, $start: Time!, $end: Time!, $name: String!) {
 viewer { accounts(filter:{accountTag:$account}) {
  workersInvocationsAdaptive(limit: 8, filter:{scriptName:$name, datetime_geq:$start, datetime_lt:$end}) {
   dimensions { date } sum { requests errors }
  }
 } }
}"""
R2_QUERY = """query Costs($account: String!, $start: Time!, $end: Time!, $bucket: string!) {
 viewer { accounts(filter:{accountTag:$account}) {
  r2StorageAdaptiveGroups(limit:1, filter:{bucketName:$bucket, datetime_geq:$start, datetime_lt:$end}) {
    max { payloadSize metadataSize }
  }
  r2OperationsAdaptiveGroups(limit:100, filter:{bucketName:$bucket, datetime_geq:$start, datetime_lt:$end}) {
    dimensions { actionType } sum { requests }
  }
 } }
}"""


async def cloudflare(http, end):
    start = end - timedelta(days=7)
    token = setting(os.getenv("OPS_CF_ANALYTICS_TOKEN"))
    variables = {"account": setting(os.getenv("OPS_CF_ACCOUNT_ID")), "start": iso(start), "end": iso(end)}

    async def query(document, **extra):
        payload = await read(http, "https://api.cloudflare.com/client/v4/graphql", token,
                             query={"query": document, "variables": {**variables, **extra}})
        return payload["data"]["viewer"]["accounts"][0]

    account = await query(WORKER_QUERY, name=setting(os.getenv("OPS_CF_WORKER")))
    days = account["workersInvocationsAdaptive"]
    if not days or len(days) > 7:
        raise ValueError()
    requests = [number(d["sum"]["requests"]) for d in days]
    result = {**window(start, end), "requests": sum(requests), "peak": max(requests),
              "errors": sum(number(d["sum"]["errors"]) for d in days), "r2": None}
    buckets = {os.getenv(k, "").strip() for k in ("R2_BUCKET", "AUDIT_R2_BUCKET")} - {""}
    if not buckets:
        return result
    try:
        size = operations = 0
        for bucket in buckets:
            reading = await query(R2_QUERY, bucket=bucket)
            storage = reading["r2StorageAdaptiveGroups"][0]["max"]
            size += number(storage["payloadSize"]) + number(storage["metadataSize"])
            operations += sum(number(row["sum"]["requests"]) for row in reading["r2OperationsAdaptiveGroups"])
        result["r2"] = {"buckets": len(buckets), "peak_gb": size / 1e9, "operations": operations}
    except (LookupError, TypeError, ValueError, httpx.HTTPError):
        # R2 analytics permission can be absent while Worker traffic is readable.
        return result
    return result


async def postmark(http, end):
    from notifications import settings
    config, _ = settings.active("postmark", await settings.load())
    if not config:
        raise Missing()
    start = end - timedelta(days=7)
    res = await read(http, "https://api.postmarkapp.com/stats/outbound/sends", None,
                     params={"fromdate": start.isoformat(), "todate": (end - timedelta(days=1)).isoformat()},
                     headers={"X-Postmark-Server-Token": config.server_token})
    return {**window(start, end), "sent": number(res["Sent"])}


def _aws(start, end, tag):
    from botocore.config import Config
    from botocore.session import get_session
    # No ambient credentials, no account-wide fallback, one paid page at most.
    with get_session().create_client(
        "ce", region_name="us-east-1", endpoint_url="https://ce.us-east-1.amazonaws.com",
        aws_access_key_id=setting(os.getenv("COST_AWS_ACCESS_KEY_ID")),
        aws_secret_access_key=setting(os.getenv("COST_AWS_SECRET_ACCESS_KEY")),
        aws_session_token=os.getenv("COST_AWS_SESSION_TOKEN") or None,
        config=Config(connect_timeout=3, read_timeout=7, retries={"total_max_attempts": 1}),
    ) as ce:
        result = ce.get_cost_and_usage(TimePeriod={"Start": start.isoformat(), "End": end.isoformat()},
                                       Filter={"Tags": {"Key": "Project", "Values": [tag]}},
                                       Granularity="DAILY", Metrics=["UnblendedCost"])
    rows = result["ResultsByTime"]
    if result.get("NextPageToken") or len(rows) != 7:
        raise ValueError()
    charges = [row["Total"]["UnblendedCost"] for row in rows]
    if any(x["Unit"] != "USD" for x in charges):
        raise ValueError()
    total = sum(number(x["Amount"]) for x in charges)
    if not total:
        raise ValueError()  # cannot distinguish untagged resources from no activity
    return {**window(start, end), "usage": total}


async def aws(http, end):
    if os.getenv("COST_AWS_ENABLED") != "1":
        raise Missing()
    until = end - timedelta(days=1)
    return await asyncio.to_thread(_aws, until - timedelta(days=7), until, setting(os.getenv("COST_AWS_PROJECT_TAG")))


SOURCES = {"vercel": vercel, "railway": railway, "neon": neon, "cloudflare": cloudflare,
           "aws": aws, "postmark": postmark}


async def collect(end):
    async with httpx.AsyncClient(timeout=8, follow_redirects=False, trust_env=False) as client:
        async def one(source):
            try:
                async with asyncio.timeout(25):
                    return {"state": "ok", "data": await source(client, end)}
            except Missing:
                return {"state": "missing"}
            except httpx.HTTPStatusError as exc:
                return {"state": "access" if exc.response.status_code in (401, 403) else "failed"}
            except Exception:  # silent-ok: isolate providers, expose a fixed state, never store a raw exception
                return {"state": "failed"}

        results = await asyncio.gather(*(one(source) for source in SOURCES.values()))
    return dict(zip(SOURCES, results))
