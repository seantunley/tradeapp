"""Cape Town telemetry only. The action client invokes fixed development functions only."""
import json
import math
import os
import re
from contextlib import closing
from datetime import datetime, timezone
from functools import lru_cache

from core import recovery_status as recovery
from core.backup_providers import required, timestamp
from core.backup_store import event, fingerprint

DAY = 86400
STAGES = set(recovery.REMEDIES) | {"inspect_retention", "exclusive"}


@lru_cache(maxsize=4)
def client(service):
    import botocore.session
    from botocore.config import Config
    drill = service == "lambda"
    access = required(os.getenv("BACKUP_DRILL_ACCESS_KEY_ID") if drill else os.getenv("RECOVERY_ACCESS_KEY_ID"))
    secret = required(os.getenv("BACKUP_DRILL_SECRET_ACCESS_KEY") if drill else os.getenv("RECOVERY_SECRET_ACCESS_KEY"))
    billing = service == "billing"
    return botocore.session.get_session().create_client(
        "cloudwatch" if billing else service, region_name="us-east-1" if billing else recovery.REGION, aws_access_key_id=access, aws_secret_access_key=secret,
        config=Config(ignore_configured_endpoint_urls=True, connect_timeout=2,
                      read_timeout=20 if service == "lambda" else 4, retries={"total_max_attempts": 1}))


def metrics(source, now):
    bucket = required(os.getenv("RECOVERY_BUCKET"), identifier=True)
    storage = source == "storage"
    period = DAY if storage else 300
    end = now//period * period
    start = end-30*DAY if storage else end-2*3600
    stat, key = ("Average", "StorageType") if storage else ("Sum", "FilterId")
    if storage:
        fields = {"BucketSizeBytes": "StandardStorage", "NumberOfObjects": "AllStorageTypes"}
    else:
        filter_id = required(os.getenv("BACKUP_S3_FILTER_ID"))
        fields = dict.fromkeys(["AllRequests", "4xxErrors", "5xxErrors", "BytesUploaded", "BytesDownloaded"], filter_id)
    result = {}
    for name, value in fields.items():
        response = client("cloudwatch").get_metric_statistics(
            Namespace="AWS/S3", MetricName=name, Period=period, Statistics=[stat],
            Dimensions=[{"Name": "BucketName", "Value": bucket}, {"Name": key, "Value": value}],
            StartTime=datetime.fromtimestamp(start, timezone.utc), EndTime=datetime.fromtimestamp(end, timezone.utc))
        result[name] = sorted([[int(p["Timestamp"].timestamp()), round(p[stat])] for p in response["Datapoints"]
                               if 0 <= p[stat] < 10**20 and start <= p["Timestamp"].timestamp() < end])
    return result, []


def inventory(now):
    bucket = required(os.getenv("RECOVERY_BUCKET"), identifier=True)
    points = []
    for prefix in ("points/", "archives/"):
        pages = recovery.client().get_paginator("list_objects_v2").paginate(
            Bucket=bucket, Prefix=prefix, PaginationConfig={"PageSize": 200})
        for page in pages:
            for row in page.get("Contents", []):
                run = row["Key"].removeprefix(prefix)
                if recovery.RUN.fullmatch(run) and row["Size"] > 0:
                    points.append({"run": run, "at": timestamp(int(run[:10]), now), "layout": 2 if prefix == "points/" else 1})
            # The paginator follows continuation tokens. Keep only the latest candidates per page.
            points = sorted(points, key=lambda p: -p["at"])[:90]
    return {"points": sorted(points, key=lambda p: -p["at"])[:90]}, []


def job(row, now):
    data = json.loads(row["message"])
    if not isinstance(data, dict) or data.get("backup_event") != 1:
        raise ValueError()
    mode, outcome, attempt = data["job"], data["outcome"], data["attempt"]
    if mode == "dispatch":
        stage = data.get("stage")
        if (stage not in ("copy_dispatch", "restore_dispatch") or outcome not in ("submitted", "failed", "blocked")
                or not re.fullmatch("[a-f0-9]{32}", attempt)):
            raise ValueError()
        return event("aws", "dispatch", outcome, at=timestamp(row["timestamp"]//1000, now),
                     key=fingerprint("logs", row["eventId"]), run=attempt, attempt=attempt,
                     actor="dispatcher", stage=stage)
    if (mode not in {"copy", "restore", "verify", "collect"} or
            outcome not in {"started", "passed", "busy", "failed"} or not re.fullmatch("[a-f0-9]{32}", attempt)):
        raise ValueError()
    run = data.get("point")
    if run and not recovery.RUN.fullmatch(run):
        raise ValueError()
    duration = data["duration"]
    if type(duration) not in (int, float) or not math.isfinite(duration) or not 0 <= duration <= 86400:
        raise ValueError()
    counts = {k: data[k] for k in ("objects", "tables", "points", "rows", "marked_bytes")
              if type(data.get(k)) is int and 0 <= data[k] < 10**15}
    stage = data.get("stage")
    return event("aws", mode, outcome, at=timestamp(row["timestamp"]//1000, now),
                 key=fingerprint("logs", row["eventId"]), run=run or attempt, attempt=attempt,
                 actor="worker", duration=duration, stage=stage if stage in STAGES else None, **counts)


def tasks(now, since):
    group = required(os.getenv("BACKUP_LOG_GROUP"))
    # Re-read the trailing overlap for late ingestion and deduplicate by source event.
    args = dict(logGroupName=group, startTime=max(now-14*DAY, since-3600)*1000,
                endTime=now*1000, filterPattern='{ $.backup_event = 1 }', limit=300)
    out = []
    rejected = 0
    for _ in range(12):
        page = client("logs").filter_log_events(**args)
        for raw in page["events"]:
            try:
                out.append(job(raw, now))
            except (ValueError, TypeError, KeyError, OverflowError, RecursionError):
                rejected += 1
        if not page.get("nextToken"):
            return {"through": now, "rejected": rejected}, out
        args["nextToken"] = page["nextToken"]
    raise ValueError("Incomplete log window")


def collect(source, now, last):
    if os.getenv("APP_STAGE") != "development":
        raise ValueError()
    if source == "web":
        return web_reports(now)
    if source == "spend":
        # AWS/Billing is account-wide, reported in Virginia. No inference of credits or backup-only spend.
        end = datetime.fromtimestamp(now, timezone.utc)
        start = end.replace(day=1, hour=0, minute=0, second=0, microsecond=0)
        data = client("billing").get_metric_statistics(Namespace="AWS/Billing", MetricName="EstimatedCharges",
            Dimensions=[{"Name": "Currency", "Value": "USD"}], Statistics=["Maximum"],
            StartTime=start, EndTime=end, Period=21600)
        latest = max(data["Datapoints"], key=lambda p: p["Timestamp"], default=None)
        if not latest:
            return {}, []
        return {"at": int(latest["Timestamp"].timestamp()), "usd": round(latest["Maximum"], 2)}, []
    if source in {"storage", "requests"}:
        return metrics(source, now)
    if source == "events":
        return tasks(now, last.get("through", 0))
    required(os.getenv("RECOVERY_BUCKET"), identifier=True)
    if source == "points":
        return inventory(now)
    if source == "kit":
        row = json.loads(recovery.read("state/kit.json", 1024)[0])
        if (row["kind"] != "kit" or row["version"] != 1 or row["sealed"] is not True
                or not recovery.RUN.fullmatch(row["run"])):
            raise ValueError()
        at = timestamp(row["at"], now)
        return {"latest": at}, [event("kit", "kit", "captured", run=row["run"], at=at,
                                    key=fingerprint("kit", row["run"]))]
    # The same strict cross-check of copy, restore and mirror used for failover.
    return recovery.report(now), []


def start_copy(op):
    if os.getenv("APP_STAGE") != "development":
        raise ValueError()
    function = required(os.getenv("BACKUP_COPY_FUNCTION"), identifier=True)
    result = client("lambda").invoke(FunctionName=function, InvocationType="Event",
                                     Payload=json.dumps({"request": op}).encode())
    if result.get("StatusCode") != 202:
        raise ValueError()


def verify(run, op):
    if os.getenv("APP_STAGE") != "development" or not recovery.RUN.fullmatch(run):
        raise ValueError()
    function = required(os.getenv("BACKUP_DRILL_FUNCTION"), identifier=True)
    invocation = client("lambda").invoke(FunctionName=function,
                                         InvocationType="RequestResponse",
                                         Payload=json.dumps({"request": op, "point": run}).encode())
    with closing(invocation["Payload"]) as stream:
        if invocation.get("FunctionError") or json.loads(stream.read(2048)).get("accepted") is not True:
            raise ValueError()


def web_reports(now):
    """Read bounded status objects. The monitoring role never downloads frontend archives."""
    bucket = required(os.getenv("BACKUP_WEB_BUCKET"), identifier=True)
    s3 = client("s3")
    page = s3.list_objects_v2(Bucket=bucket, Prefix="reports/", MaxKeys=10)
    if page.get("IsTruncated"):
        raise ValueError("Unexpected report inventory")
    keys = {row["Key"] for row in page.get("Contents", [])}
    data, events = {}, []
    for action in ("archive", "verify", "deploy"):
        key = "reports/" + action + ".json"
        if key not in keys:
            continue
        obj = s3.get_object(Bucket=bucket, Key=key)
        with closing(obj["Body"]) as stream:
            raw = stream.read(2049)
        if len(raw) > 2048:
            raise ValueError("Oversized release report")
        report = json.loads(raw)
        state, at = report["status"], timestamp(report["at"], now)
        if (type(report["version"]) is not int or report["version"] != 1 or report["action"] != action
                or state not in ("started", "failed", "passed")
                or abs(obj["LastModified"].timestamp()-at) > 300):
            raise ValueError("Invalid release report")
        data[action+"_at"] = at
        data[action+"_status"] = state
        digest = ""
        if state == "passed" or "digest" in report:
            digest, commit = report["digest"], report["commit"]
            files, count = report["files"], report["count"]
            if (not re.fullmatch("[0-9a-f]{64}", digest) or not re.fullmatch("[0-9a-f]{40}", commit)
                    or type(files) is not int or not 1 <= files <= 3000
                    or type(count) is not int or not 1 <= count <= 30):
                raise ValueError("Invalid release identity")
            data[action+"_digest"] = digest
            data[action+"_commit"] = commit
            if action == "archive" and state == "passed":
                data.update(latest=at, count=count, files=files)
        events.append(event("web", "web_"+action, state, at=at, run=digest,
                            key=fingerprint("web", action, digest, state, at)))
    return data, events
