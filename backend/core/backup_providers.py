"""Fixed, bounded read APIs. Provider payloads never enter backup history."""
import asyncio
import os
import re
from datetime import datetime

import httpx

from core.backup_store import event, fingerprint


class Missing(Exception):
    pass


class Denied(Exception):
    pass


def required(raw, *, identifier=False):
    value = (raw or "").strip()
    if not value:
        raise Missing()
    if identifier and not re.fullmatch(r"[a-zA-Z0-9_-]{1,128}", value):
        raise ValueError()
    return value


def timestamp(value, now, *, future=False):
    if isinstance(value, str):
        dt = datetime.fromisoformat(value)
        if dt.tzinfo is None:
            raise ValueError()
        value = int(dt.timestamp())
    elif type(value) is int and value > 10**12:
        value //= 1000
    if type(value) is not int or not 0 < value <= (10**11 if future else now+60):
        raise ValueError()
    return value


async def request(method, url, token, **kwargs):
    headers = {"Authorization": "Bearer " + token}
    if kwargs.pop("project_token", False):
        headers = {"Project-Access-Token": token}
    async with httpx.AsyncClient(timeout=5, follow_redirects=False, trust_env=False) as client:
        async with client.stream(method, url, headers=headers, **kwargs) as res:
            if res.status_code in (401, 403):
                raise Denied()
            res.raise_for_status()
            data = bytearray()
            async for part in res.aiter_bytes():
                data.extend(part)
                if len(data) > 2_000_000:
                    raise ValueError()
            import json
            return json.loads(data)


def copies(rows, source, now):
    items = {}
    for row in rows:
        if row.get("expiresAt") and timestamp(row["expiresAt"], now, future=True) <= now:
            continue
        when = timestamp(row["createdAt"], now)
        # Do not store a customer-supplied name or native resource identifier.
        key = fingerprint(source, row["id"], when)
        items[key] = event(source, "snapshot", "captured", at=when, run=key[:16], key=key)
    latest = max((r["occurred"] for r in items.values()), default=None)
    return {"latest": latest, "count": len(items)}, sorted(items.values(), key=lambda e: e["occurred"])[-120:]


def source_region(regions, code):
    # Only a recognised source location may reach the monitoring store.
    return {"location": regions[code]} if isinstance(code, str) and code in regions else {}


NEON_REGIONS = {"aws-eu-central-1": "Frankfurt", "aws-eu-west-2": "London",
                "aws-us-east-1": "Virginia", "aws-us-west-2": "Oregon"}
RAILWAY_REGIONS = {"europe-west4-drams3a": "Amsterdam", "us-east4-eqdc4a": "Virginia",
                   "us-west2": "California", "asia-southeast1-eqsg3a": "Singapore"}


async def neon(source, now):
    if source == "db":
        project_id, branch_id = os.getenv("BACKUP_NEON_DB_PROJECT"), os.getenv("BACKUP_NEON_DB_BRANCH")
        credential = os.getenv("BACKUP_NEON_DB_TOKEN")
    elif source == "ops":
        project_id, branch_id = os.getenv("BACKUP_NEON_OPS_PROJECT"), os.getenv("BACKUP_NEON_OPS_BRANCH")
        credential = os.getenv("BACKUP_NEON_OPS_TOKEN")
    else:
        raise ValueError()
    token = required(credential or os.getenv("BACKUP_NEON_TOKEN"))
    pid, branch = required(project_id, identifier=True), required(branch_id, identifier=True)
    base = "https://console.neon.tech/api/v2/projects/" + pid
    project, listing = await asyncio.gather(request("GET", base, token), request("GET", base+"/snapshots", token))
    history = project["project"]["history_retention_seconds"]
    if type(history) is not int or history < 0:
        raise ValueError()
    rows = [{"createdAt": r.get("timestamp") or r["created_at"], "id": r["id"], "expiresAt": r.get("expires_at")}
            for r in listing["snapshots"] if r.get("source_branch_id") == branch]
    data, events = copies(rows, source, now)
    # A missing branch or lack of access must not be interpreted as "no schedule".
    retention = {}
    try:
        schedule = await request("GET", base+"/branches/"+branch+"/backup_schedule", token)
        plans = len(schedule["schedule"])
        # Point-in-time history and branch snapshot retention are different policies.
        if plans == 1 and isinstance(schedule["schedule"][0], dict):
            seconds = schedule["schedule"][0].get("retention_seconds")
            if type(seconds) is int and 0 < seconds <= 366 * 86400 and seconds % 86400 == 0:
                retention["retention_days"] = seconds // 86400
    except (httpx.HTTPStatusError, Denied, KeyError):
        plans = None
    location = source_region(NEON_REGIONS, project["project"].get("region_id"))
    return {**data, **location, **retention, "schedules": plans, "history": history}, events


INVENTORY_FIELDS = """
  copies:volumeInstanceBackupList(volumeInstanceId:$v){id createdAt expiresAt}
  plans:volumeInstanceBackupScheduleList(volumeInstanceId:$v){kind}
"""
VOLUME = "query Inventory($v:String!) {" + INVENTORY_FIELDS + "}"
LOCATED_VOLUME = "query Inventory($v:String!) {volumeInstance(id:$v){region}" + INVENTORY_FIELDS + "}"
RETRY = """mutation Capture($v:String!){ capture:volumeInstanceBackupCreate(volumeInstanceId:$v) }"""


async def railway(source, now, *, retry=False):
    if source not in ("billing", "redis"):
        raise ValueError()
    volume = required(os.getenv("BACKUP_RAILWAY_BILLING_VOLUME") if source == "billing" else
                      os.getenv("BACKUP_RAILWAY_REDIS_VOLUME"), identifier=True)
    token = required(os.getenv("BACKUP_RAILWAY_RETRY_TOKEN") if retry else os.getenv("BACKUP_RAILWAY_TOKEN"))

    async def query(document):
        return await request("POST", "https://backboard.railway.com/graphql/v2", token,
                             project_token=True, json={"query": document, "variables": {"v": volume}})

    if retry:
        obj = await query(RETRY)
    else:
        # The optional, non-null volume lookup may be unavailable to an inventory-only token.
        # Preserve the original backup read even when GraphQL rejects that field.
        try:
            obj = await query(LOCATED_VOLUME)
        except httpx.HTTPStatusError as exc:
            if exc.response.status_code != 400:
                raise
            obj = None
        except Denied:
            obj = None
        if not obj or obj.get("errors"):
            obj = await query(VOLUME)
    if obj.get("errors"):
        raise ValueError()
    if retry:
        if not obj["data"]["capture"]:
            raise ValueError()
        return
    data, events = copies(obj["data"]["copies"], source, now)
    instance = obj["data"].get("volumeInstance")
    if isinstance(instance, dict):
        data.update(source_region(RAILWAY_REGIONS, instance.get("region")))
    return {**data, "schedules": len(obj["data"]["plans"])}, events


def revision(item):
    value = (item.get("gitSource") or {}).get("sha") or (item.get("meta") or {}).get("githubCommitSha")
    return value[:12] if isinstance(value, str) and re.fullmatch("[0-9a-f]{7,64}", value) else None


async def vercel(source, now):
    token = required(os.getenv("OPS_VERCEL_TOKEN"))
    pid = required(os.getenv("OPS_VERCEL_PROJECT_ID"), identifier=True)
    team = os.getenv("OPS_VERCEL_TEAM_ID")
    params = {"teamId": required(team, identifier=True)} if team else {}
    base = "https://api.vercel.com"
    project, listing = await asyncio.gather(
        request("GET", base+"/v9/projects/"+pid, token, params=params),
        request("GET", base+"/v7/deployments", token,
                params={**params, "target": "production", "projectId": pid, "limit": 20}))
    target = (project.get("targets") or {}).get("production") or {}
    if not target.get("id") or (target.get("readyState") or target.get("state")) != "READY":
        return {"latest": None}, []
    at = timestamp(target.get("createdAt") or target.get("created"), now)
    earlier = [r for r in listing["deployments"] if (r.get("readyState") or r.get("state")) == "READY" and
               r.get("target") == "production" and (r.get("uid") or r.get("id")) not in (None, "", target["id"]) and
               timestamp(r["created"], now) < at]
    prev = max(earlier, key=lambda r: r["created"], default=None)
    flag = (prev or {}).get("isRollbackCandidate")
    candidate = {"true": True, "false": False}.get(str(flag).lower())
    key = fingerprint(source, target["id"])
    return {"latest": at, "commit": revision(target),
            "previous": timestamp(prev["created"], now) if prev else None,
            "previous_commit": revision(prev) if prev else None, "rollback_candidate": candidate}, [
        event(source, "release", "observed", at=at, key=key, run=key[:16], commit=revision(target))]
