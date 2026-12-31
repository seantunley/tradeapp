"""Independent backup collector. One durable claim per provider, never called from dashboard reads."""
import asyncio
import logging
import os
import time

from core import aws_backup, aws_development, backup_aws, backup_billing, backup_preflight, backup_providers as providers, backup_store as db

INTERVAL = {"vault": 300, "events": 300, "points": 900, "storage": 21600, "requests": 300,
            "db": 900, "ops": 900, "billing": 900, "redis": 900, "web": 900, "kit": 3600, "spend": 21600}
DEFAULTS = {"age": [24, 26], "railway": [25, 30], "restore": [600, 1080], "task": [15, 20]}
OPTIONAL = {"spend", "requests", "kit"}
_log = logging.getLogger(__name__)
_last = None


def enabled():
    return os.getenv("BACKUP_NOC") == "enabled" and os.getenv("APP_STAGE") == "development"


def spend_limit():
    raw = os.getenv("BACKUP_SPEND_LIMIT_USD", "")
    if raw.isascii() and raw.isdigit() and len(raw) <= 9 and int(raw) > 0:
        return int(raw)
    return None


def fresh(source, item, now):
    return item.get("code") == "ok" and 0 <= now-item["at"] <= INTERVAL[source]*2+120


def web_state(data, op, now):
    state = data.get(op+"_status")
    if state == "started" and now-data[op+"_at"] > 1200:
        return "timeout"
    return state


def web_verified(data, now):
    return (data.get("archive_status") == data.get("verify_status") == "passed"
            and now-data["verify_at"] <= 8*86400
            and data["verify_digest"] == data["archive_digest"]
            and data["verify_commit"] == data["archive_commit"])


def issues(values, now):
    if aws_development.active():
        return aws_backup.issues(values, now)
    limits = values.get("settings", {}).get("limits", DEFAULTS)
    found = {}

    def add(source, problem, action, severity="critical"):
        found[source] = dict(source=source, problem=problem, action=action, severity=severity)

    def measure(source, number, rule, problem, action):
        warn, critical = limits[rule]
        if number >= warn:
            add(source, problem, action, "critical" if number >= critical else "warning")

    for key in INTERVAL:
        item = values.get(key, {})
        if key in OPTIONAL and item.get("code") == "disabled":
            continue
        if not fresh(key, item, now):
            if item.get("code") in ("disabled", None):
                add(key, "No collector configured", "Check the provider mapping and read permissions.", "gap")
            elif key in ("storage", "requests"):
                denied = item.get("code") == "denied"
                add(key, "CloudWatch access denied" if denied else "CloudWatch reading unavailable",
                    "Check the monitoring reader and region. Check copy and restore receipts separately.", "warning")
            elif item.get("code") == "denied":
                add(key, "Access denied", "Check the assigned read scope and its expiry. Retry at the next collection.")
            else:
                add(key, "Reading unavailable or stale", "Check the collector, service response and last successful reading.")
            continue
        data = item["data"]
        if key == "vault":
            info = data["recovery"]
            if data["status"] != "healthy":
                add(key, data["source"], info["action"], "warning" if data["status"] == "degraded" else "critical")
            elif info.get("point"):
                measure(key, (now-info["point"])/3600, "age", "Recovery point is ageing",
                        "Check the copy task and confirm the verifier has run on the newest point.")
        elif key in ("billing", "redis") and data.get("offsite"):
            untested = data.get("stage") == "prepare"
            if not untested and (data.get("status") != "passed" or not data.get("restored")):
                add(key, "Billing backup unavailable" if data.get("stage") == "inventory" else "Billing restore failed",
                    "Inspect the private export and Cape Town restore job. Preserve the previous verified archive.")
                continue
            measure(key, (now-data["point"])/3600, "railway", "Offsite billing backup overdue",
                    "Check the billing export and scheduled isolated restore. Rechecking an old copy cannot refresh it.")
            if untested and key not in found:
                add(key, "Billing restore test unavailable",
                    "Check the verifier image digest and registry access. Rerun the test once the engine is available.",
                    "warning")
        elif key in ("db", "ops", "billing", "redis", "kit"):
            if key in ("db", "ops") and not data["history"]:
                add(key, "No point-in-time history", "Review the project recovery window and independent snapshot policy.")
            elif data.get("latest") is None:
                add(key, "No retained snapshot listed", "Confirm the source and retention window. Check the schedule before creating a copy.")
            else:
                measure(key, (now-data["latest"])/3600, "railway" if key in ("billing", "redis") else "age",
                        "Snapshot overdue", "Check backup frequency, quota and space. Preserve the last usable point.")
                if key not in found and key != "kit" and not data.get("schedules"):
                    add(key, "Schedule unknown" if data.get("schedules") is None else "No snapshot schedule",
                        "Confirm that automatic snapshots cover this workload and that you can read its schedule.", "warning")
        elif key == "events" and data.get("rejected"):
            add(key, f"{data['rejected']} backup log entries could not be read",
                "Check the job image and log format. Valid events were retained.", "warning")
        elif key == "points" and not data.get("points"):
            add(key, "No retained points", "Check the vault lifecycle and the copy task before attempting verification.")
        elif key == "web":
            states = {op: web_state(data, op, now) for op in ("archive", "verify")}
            failed = [op for op, state in states.items() if state == "failed"]
            if failed:
                add(key, "Frontend " + ", ".join(failed) + " failed",
                    "Inspect the failed GitHub run and verify the last good archive before recovery.")
            elif "timeout" in states.values():
                add(key, "Frontend job has no final report", "Check for cancellation or lost report access in GitHub Actions.")
            elif states["archive"] not in ("started", "passed"):
                add(key, "No archived frontend confirmed", "Review the main publication and archive job.")
            elif "started" in states.values():
                add(key, "Frontend check in progress", "Wait for the final receipt before relying on this build.", "warning")
            elif data.get("verify_status") != "passed" or now-data["verify_at"] > 8*86400:
                add(key, "Frontend restore test overdue", "Run Development frontend recovery with verify and latest.", "warning")
            elif not web_verified(data, now):
                add(key, "Latest build awaits a restore test", "Run Development frontend recovery with verify and latest. No site deployment is required.", "warning")
            elif data.get("deploy_status") == "failed":
                add(key, "Frontend drill deploy failed", "Check the isolated site and API origin before retrying.", "warning")
            elif web_state(data, "deploy", now) == "timeout":
                add(key, "Frontend drill has no final report", "Check the recovery workflow and site pointer.", "warning")
        elif key == "spend":
            if not data.get("at") and time.gmtime(now).tm_mday == 1 and time.gmtime(now).tm_hour < 6:
                add(key, "Waiting for the first monthly estimate", "Recheck after the next billing poll.", "warning")
            elif not data.get("at") or now-data["at"] > 36*3600:
                add(key, "Estimate not reported", "Check billing alerts and the separate US East metrics read grant.", "warning")
            elif (limit := spend_limit()) is not None and data["usd"] >= limit:
                add(key, "Estimated AWS charges reached the configured limit", "Reconcile account-wide costs and credits in AWS Billing.")
        elif key in ("storage", "requests"):
            # Upload/download and error series can be sparse. Only the total measures request coverage.
            if key == "storage":
                if any(not data.get(name) or now-data[name][-1][0] > 72*3600
                       for name in ("BucketSizeBytes", "NumberOfObjects")):
                    add(key, "Daily storage chart incomplete",
                        "Check daily size and object samples in the bucket region. Copy status is separate.", "warning")
            elif not data.get("AllRequests") or now-data["AllRequests"][-1][0] > 1800:
                add(key, "No recent S3 request count",
                    "Check for recent activity and confirm the existing filter matches. Idle periods can be blank.", "warning")
    # Each condition owns its own incident and acknowledgement. A failed probe is not vault evidence.
    check = values.get("preflight")
    if check and (check["status"] != "ok" or not 0 <= now-check["at"] <= 21900):
        add("preflight", {"missing": "Backup reader missing SELECT", "unsafe": "Backup role requires review",
                          "review": "Backup schema requires review"}.get(check["status"], "Backup preflight unavailable"),
            "Run Check now and review the reader before the next scheduled capture.")
    vault = values.get("vault", {})
    failed_receipt = fresh("vault", vault, now) and vault["data"]["status"] == "failed"
    for job, item in values.get("durations", {}).items():
        # The CloudWatch event and the vault receipt can describe the same failed attempt.
        evidence = values.get("vault", {}).get("data", {}).get("recovery", {})
        if (job in ("copy", "restore") and item["result"] == "failed" and failed_receipt
                and evidence.get("job") == job and item.get("stage") and item["stage"] == evidence.get("stage")
                and abs(item["at"] - evidence.get("attempted", 0)) <= 60):
            continue
        if item["result"] == "started":
            if now-item["at"] > 1250:
                add(job, "Task has no final record", "Check the task exit and log delivery. Confirm no task remains active before retrying.")
        elif item["result"] in ("failed", "busy"):
            stage = item.get("stage")
            title, action = backup_aws.recovery.REMEDIES.get(stage, ("Task did not finish", "Inspect task logs and the exclusive lock."))
            add(job, title, action)
        else:
            restore = job in ("restore", "verify")
            measure(job, item["seconds"] if restore else item["seconds"]/60, "restore" if restore else "task",
                    "Duration outside target", "Review the job duration and storage throughput against the last successful run.")
    if not values.get("integrity", {}).get("valid", True):
        add("journal", "Log chain mismatch", "Preserve the journal and check the last independent digest before trusting this history.")
    if now-values.get("heartbeat", {}).get("at", 0) > 240:
        add("collector", "Backup collector is silent", "Check the monitoring database, grants, worker and heartbeat.")
    return found


def status(values, now):
    active = values.get("alerts", {})
    out = []
    for key, item in issues(values, now).items():
        old = active.get(key, {})
        same = old.get("problem") == item["problem"] and old.get("severity") == item["severity"]
        out.append({**item, "id": old.get("id") if same else None, "ack": old.get("ack") if same else None})
    return sorted(out, key=lambda i: ["critical", "warning", "gap"].index(i["severity"]))


def summary(values, now):
    alerts = status(values, now)
    return {"status": ("failed" if any(a["severity"] == "critical" for a in alerts) else
                       "degraded" if alerts else "healthy"), "issues": len(alerts),
            "checked_at": values.get("heartbeat", {}).get("at")}


def probe():
    if not enabled():
        return []
    now = int(time.time())
    entry = _last or {}
    silent = now-entry.get("at", 0) > 240
    if not entry:
        return []
    if silent or "signals" not in entry:
        return [{"id": "backup_monitor", "status": "failed",
                 "source": "Backup collector stopped" if silent else entry["message"],
                 "checked_at": now//60 if silent else entry["at"], "recovery": {"action": "Inspect the Backup NOC."}}]
    return entry["signals"]


def web_signals(record, now):
    # Preserve the archive service ID so a replacement can resolve a handed-over P2.
    # A drill never pages Operations. A successful archive proves nothing about a restore.
    data = record["data"]
    for op, service in (("archive", "backup_web"), ("verify", "backup_web_verify")):
        state = web_state(data, op, now)
        if state == "started":
            continue
        if state == "failed":
            problem = "Frontend archive failed" if op == "archive" else "Frontend restore test failed"
        elif state == "timeout":
            problem = "Frontend archive has no final report" if op == "archive" else "Frontend restore test has no final report"
        elif op == "archive" and state != "passed":
            problem = "No archived frontend confirmed"
        elif op == "verify" and not web_verified(data, now):
            continue
        else:
            problem = None
        yield {"id": service, "status": "failed" if problem else "healthy",
               "source": "Backup NOC · web · "+problem if problem else "Backup NOC",
               "checked_at": record["at"], "recovery": {"action": "Inspect the Backup NOC."}}


def signals(values, now):
    # One outage must not mask a recovery on a different provider. Re-reading
    # the same snapshot is not new evidence. Unknown inputs never clear alarms.
    result = []
    active = issues(values, now)
    if aws_development.active():
        # Only confirm a recovery for a source that has its own fresh evidence.
        doc = values.get("cape", {})
        for key in ("collector", "journal", "events", "vault", "restore"):
            item = active.get(key)
            if item and item["severity"] != "critical":
                continue
            if key in ("events", "restore") and not 0 <= now - doc.get("at", 0) <= 180:
                continue
            result.append({"id": "backup_monitor" if key == "collector" else "backup_" + key,
                           "status": "failed" if item else "healthy",
                           "source": item["problem"] if item else "Cape Town backup checks",
                           "checked_at": now // 60 if item else doc.get("at", now),
                           "recovery": {"action": "Inspect the Backup NOC."}})
        return result
    for key in [*INTERVAL, "preflight", "copy", "verify", "restore", "collect", "journal", "collector"]:
        problem = active.get(key)
        record = (values.get("heartbeat") if key == "collector" else values.get("integrity") if key == "journal"
                  else values.get(key) if key in INTERVAL or key == "preflight" else values.get("events")) or {}
        if (problem and problem["severity"] == "gap") or record.get("code") == "disabled" or not record:
            continue
        if key == "web" and fresh(key, record, now):
            result.extend(web_signals(record, now))
            continue
        if key not in INTERVAL and key not in ("collector", "journal", "preflight"):
            if key not in values.get("durations", {}) or not fresh("events", record, now):
                continue
            if not problem and values["durations"][key]["result"] != "passed":
                continue
        failed = problem and problem["severity"] == "critical"
        if problem and not failed:
            continue
        result.append({"id": "backup_monitor" if key == "collector" else "backup_"+key,
                       "status": "failed" if failed else "healthy",
                       "source": ("Backup NOC · "+key+" · "+problem["problem"]) if failed else "Backup NOC",
                       "checked_at": now//60 if failed and "stale" in problem["problem"] else record.get("at") or now,
                       "recovery": {"action": "Inspect the Backup NOC."}})
    return result


async def offsite_billing(key, now):
    # Read the two engines independently. No native snapshot can substitute for a failed restore.
    data, events = await asyncio.to_thread(backup_billing.receipt, key, now)
    try:
        async with asyncio.timeout(12):
            native, _ = await providers.railway(key, now)
        data.update(native_count=native["count"], native_schedules=native["schedules"])
        if native.get("location"):
            data["location"] = native["location"]
    except Exception:
        _log.warning("Native volume inventory unavailable for %s. Offsite proof is independent.", key)
    return data, events


async def capture(key, now, previous):
    if ((key == "spend" and os.getenv("BACKUP_AWS_BILLING") != "enabled")
            or (key == "kit" and os.getenv("BACKUP_KIT_REPORT") != "enabled")
            or (key == "requests" and not os.getenv("BACKUP_S3_FILTER_ID"))):
        raise providers.Missing()
    if key in ("billing", "redis") and backup_billing.enabled():
        return await offsite_billing(key, now)
    if key in ("db", "ops"):
        return await providers.neon(key, now)
    if key in ("billing", "redis"):
        return await providers.railway(key, now)
    return await asyncio.to_thread(backup_aws.collect, key, now, previous)


async def poll(key, now, gate, *, manual=False):
    async with gate:
        async with db.connection() as conn:
            if not manual and not await db.claim(conn, key, INTERVAL[key]):
                return
            prior = await db.state(conn, key)
        data, events, code = prior.get("data", {}), [], "ok"
        try:
            async with asyncio.timeout(45):
                data, events = await capture(key, now, data)
        except providers.Missing:
            code = "disabled"
        except providers.Denied:
            code = "denied"
        except Exception as exc:
            _log.warning("Could not collect backup source %s. Check the provider and read permissions.", key)
            error = getattr(exc, "response", None)
            if isinstance(error, dict) and error.get("Error", {}).get("Code") in {
                    "AccessDenied", "AccessDeniedException", "ExpiredToken", "InvalidClientTokenId"}:
                code = "denied"
            else:
                code = "unavailable"
        if key == "events" and events:
            durations = {}
            for e in sorted(events, key=lambda x: x["occurred"]):
                if e["kind"] == "dispatch":
                    continue  # Journal a launch outcome, never count it as a worker result.
                durations[e["kind"]] = {"seconds": e["detail"]["duration"], "at": e["occurred"],
                                        "result": e["result"], "stage": e["detail"]["stage"]}
        else:
            durations = {}
        if prior.get("code") != code:
            events.append(db.event(key, "collection", code, at=now))
        async with db.connection() as conn, conn.transaction():
            await conn.execute("SELECT pg_advisory_xact_lock(hashtext($1))", "backup-poll-" + key)
            if (await db.state(conn, key)).get("at", 0) > now:
                return
            await db.append(conn, events)
            if durations:
                latest = await db.state(conn, "durations")
                latest.update({k: v for k, v in durations.items() if v["at"] >= latest.get(k, {}).get("at", 0)})
                await db.put(conn, "durations", latest)
            await db.put(conn, key, {"at": now, "code": code, "data": data,
                                    "success": now if code == "ok" else prior.get("success")})


async def reconcile(conn, now):
    async with conn.transaction():
        await conn.execute("SELECT pg_advisory_xact_lock(hashtext('backup-controls'))")
        values = await db.states(conn)
        values["heartbeat"] = {"at": now}
        await db.put(conn, "heartbeat", values["heartbeat"])
        if await db.claim(conn, "integrity", 3600):
            values["integrity"] = {"valid": await db.verify(conn), "at": now}
            await db.put(conn, "integrity", values["integrity"])
        prior, current, changes = values.get("alerts", {}), issues(values, now), []
        for key, old in prior.items():
            if key not in current or old["problem"] != current[key]["problem"] or old["severity"] != current[key]["severity"]:
                changes.append(db.event(key, "alert", "changed" if key in current else "cleared", run=old["id"],
                                        problem=old["problem"]))
        for key, item in current.items():
            old = prior.get(key, {})
            if old.get("problem") == item["problem"] and old.get("severity") == item["severity"]:
                current[key] = old
            else:
                item["id"] = db.fingerprint(key, now, item)[:20]
                changes.append(db.event(key, "alert", item["severity"], run=item["id"], problem=item["problem"]))
        await db.append(conn, changes)
        if current != prior:
            await db.put(conn, "alerts", current)
        return values


async def cycle():
    global _last
    now = int(time.time())
    async with db.connection() as conn:
        if not await db.claim(conn, "cycle", 50):
            values = await db.states(conn)
            leader = False
        else:
            leader = True
    if leader and aws_development.active():
        async with db.connection() as conn, conn.transaction():
            await aws_backup.capture(conn, now)
            values = await reconcile(conn, now)
    elif leader:
        try:
            await backup_preflight.scheduled(now)
        except Exception:
            _log.warning("Backup reader preflight unavailable. Check the collector and journal.")
        gate = asyncio.Semaphore(2)
        results = await asyncio.gather(*(poll(k, now, gate) for k in INTERVAL), return_exceptions=True)
        if any(isinstance(r, BaseException) for r in results):
            raise db.Offline()
        async with db.connection() as conn:
            values = await reconcile(conn, int(time.time()))
    _last = {"signals": signals(values, int(time.time())), "at": values.get("heartbeat", {}).get("at", 0)}


async def loop():
    global _last
    while enabled():
        try:
            await cycle()
        except Exception:
            _last = {"status": "failed", "message": "Backup monitoring store unavailable", "at": int(time.time())}
            _log.warning("Backup collection paused. Check the independent store, migration and restricted grants.")
        await asyncio.sleep(60)
