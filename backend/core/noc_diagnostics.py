"""Bounded diagnostic results for the desktop consoles. Never return queries or provider messages."""
import asyncio
import logging
import time

# One small, short-lived aggregate per area per API process. No user data in these reports.
_log = logging.getLogger(__name__)
_cache = {}
_inflight = {}


def test(label, value, passed, next_step=""):
    return {"label": label, "value": value, "state": "unknown" if passed is None else "ok" if passed else "bad",
            "advice": "" if passed else next_step}


async def operations():
    from core import ops_readiness
    from routes.operations import job_health, request_metrics
    ready = await ops_readiness.check(fresh=True)
    checks = ready["checks"]
    jobs = [j for j in job_health() if j.get("enabled")]
    failed = [j for j in jobs if j["status"] in ("failed", "stopped") or j["health"] == "failed"]
    unknown = sum(j["health"] == "unknown" for j in jobs)
    minute = request_metrics()
    errors = minute["errors"]
    return [
        test("API readiness", "Ready" if ready["ready"] else "Not ready", ready["ready"],
             "Check the instance and deployment status before routing requests."),
        test("Database", checks["database"].replace("_", " ").capitalize(), checks["database"] == "writable",
             "Inspect database connections, latency and the runtime role."),
        test("Schema", checks["schema"].capitalize(), checks["schema"] == "present",
             "Compare the latest migration with the running build."),
        test("Background jobs", f"{len(failed)} failed · {unknown} unknown" if jobs else "No readings",
             False if failed else None if unknown or not jobs else True, "Inspect background jobs for the last failure and owner."),
        test("Errors last minute", str(errors) if errors is not None else "No sample",
             errors == 0 if errors is not None else None, "Review endpoint errors and the incident timeline."),
    ]


async def security():
    from core import audit_integrity, security_wall
    from core.db import db
    problems = await audit_integrity.check_guard(db)
    state = audit_integrity.STATE
    safe = not (problems or state.get("privilege_problems")) and all(
        state.get(key) is False for key in ("app_role_can_change_rows", "app_role_can_remove_guard",
                                            "app_role_can_replace_functions"))
    scan = security_wall._scan_reading()
    complete = False if scan["error"] or scan["failed"] or scan["behind"] or scan["capped"] else scan["complete"]
    failed = scan["notices_failed"]
    return [
        test("Audit triggers", f"{len(problems)} problems" if problems else "Intact", not problems,
             "Inspect audit protection and restore the required triggers through the owner job."),
        test("Evidence protection", "Restricted" if safe else "Review required", safe,
             "Review grants and the audit guard before relying on stored evidence."),
        test("Latest scan coverage", "Complete" if complete else "Incomplete" if complete is False else "No reading",
             complete, "Inspect failed or delayed rules and pending windows in Security."),
        test("Notice routing", "No recipient" if scan["notices_nobody_to_send_to"] else
             "No reading" if scan["notices_nobody_to_send_to"] is None else "No gaps reported",
             None if scan["notices_nobody_to_send_to"] is None else not scan["notices_nobody_to_send_to"],
             "Review notification recipients and outstanding findings."),
        test("Failed notices", str(failed) if failed is not None else "No reading",
             failed == 0 if failed is not None else None, "Inspect notice delivery and recipients."),
    ]


async def billing():
    from core.billing_wall import snapshot
    from core.db import db
    data = await snapshot(db, 0, False)
    if not data["enabled"]:
        return [test("Billing", "Off", None, "Billing is disabled. No ledger or provider was queried.")]
    jobs = data["jobs"]
    rows = [test("Current cycle ledger", "Read", True)]
    for key, label in (("sync", "Billing sync"), ("checks", "Account checks")):
        status = jobs[key]["health"]
        rows.append(test(label, status.capitalize(), None if status == "unknown" else status == "healthy",
                         "Review the worker and its last successful run before retrying."))
    for label, good in (("Sync circuit", not jobs["circuit_open"]), ("Seller configuration", jobs["seller_ready"]),
                        ("Webhook configuration", jobs["webhook_ready"])):
        rows.append(test(label, "Ready" if good else "Check", good, "Inspect billing service configuration."))
    step = {"Rejected charges": "Reconcile refused captures across all months before retrying. Confirm each was accepted once.",
            "Retries exhausted": "Review the affected payer and charge. Confirm the exhausted count falls after reconciliation.",
            "Account conflicts": "Confirm one payer per dealership, then compare the recalculated totals.",
            "Failed mail": "Check the outbox and delivery evidence before resending. Confirm receipt separately."}
    for label, count in (("Rejected charges", data["backlog"]["rejected"]),
                         ("Retries exhausted", data["backlog"]["exhausted"]),
                         ("Account conflicts", data["anomalies"]), ("Failed mail", data["mail"]["failed"])):
        rows.append(test(label, str(count), count == 0, step[label]))
    return rows


async def _run(area):
    try:
        async with asyncio.timeout(8):
            checks = await {"operations": operations, "security": security, "billing": billing}[area]()
    except Exception:
        _log.warning("Diagnostic unavailable for %s. Check service health and retry.", area)
        checks = [test("Diagnostic", "Unavailable", None,
                       "The check failed or timed out. Review service health and try again.")]
    result = {"at": int(time.time()), "checks": checks}
    _cache[area] = (time.monotonic(), result)
    return result


async def diagnose(area):
    cached = _cache.get(area)
    if cached and time.monotonic() - cached[0] < 10:
        return cached[1]
    task = _inflight.get(area)
    if not task or task.done():
        task = _inflight[area] = asyncio.create_task(_run(area))
    return await asyncio.shield(task)
