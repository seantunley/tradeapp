"""One red, amber or green answer for each NOC panel (#1468). The overview screen, the phone status page and the alerts
(core/noc_alerts.py) all read it, so they can't disagree.

- red: something is failing or needs a person now. An alert goes out for each new red problem.
- amber: worth a look, no alert.
- green: every reading arrived and nothing is wrong.
- unknown: the readings didn't arrive. Never treated as good, and never as a recovery.
- off: the panel is switched off, or has nothing to compare with (no budget).

The rules are pure functions of what the panels already store or hold in memory. No provider, supplier or billing call
is made here, and nothing is written. Titles hold no names, addresses or amounts: they reach emails and phones. Amounts
are figures, which only the signed-in page shows, and Running costs is read for its owner alone."""
from __future__ import annotations

import asyncio
import logging
import time
from datetime import datetime, timezone

from billing import config as billing_config
from core import aws_development as dev, backup_monitor, backup_store, economy, ops_jobs, security_wall
from core.db import db
from core.operations_store import store
from core.running_costs import store as cost_store

_log = logging.getLogger(__name__)
PANELS = {"operations": "Operations", "security": "Security", "billing": "Billing", "costs": "Running costs",
          "backups": "Backups"}
BACKUP_NAMES = {"db": "Main database", "ops": "Operations database", "billing": "Billing database", "redis": "Billing queue",
                "web": "Web app", "kit": "Recovery kit", "vault": "Offsite copy", "points": "Recovery points",
                "spend": "Backup costs", "preflight": "Backup access", "events": "Backup log"}
KEEP_S = 15  # several open screens and the alert check share one read
WARN_S = 3600
NEAR_BUDGET = .8
NAMES = {"api": "API", "database": "Database", "database_tls": "Database encryption", "disk": "Server disk",
         "database_pool": "Database connections", "certificates": "Security certificate",
         "capacity": "Server capacity"}
_kept: dict[str, tuple[float, dict]] = {}
_reading: dict[str, asyncio.Task] = {}
_warned: dict[str, float] = {}


def warn(what: str, exc: Exception) -> None:
    """At most hourly for each subject, because a warning is a database write. The class only: a message can carry an
    address or a query."""
    if time.monotonic() - _warned.get(what, float("-inf")) >= WARN_S:
        _warned[what] = time.monotonic()
        _log.warning("NOC status: %s failed (%s)", what, type(exc).__name__)


def problem(key: str, tone: str, title: str, n: int = 1, *, detail: str | None = None, waiting: bool = False) -> dict:
    """`n`: how many, so a second one of the same kind is news too. `waiting`: red on the page, but no alert until a
    second reading agrees."""
    return {"key": key, "tone": tone, "title": title, "n": n, "detail": detail, "waiting": waiting}


def panel(key: str, problems: list[dict], figures: list[tuple[str, str]] = (), *, tone: str | None = None,
          headline: str | None = None, note: str | None = None, unsure=()) -> dict:
    """`tone` and `headline` are given only for unknown and off. Otherwise the worst problem decides. `unsure`: the keys
    of red problems this reading can't judge. Their absence is not a recovery, so an alert that is open stays open. Each
    needs an amber line, so the page never says "All clear" before the recovery is confirmed."""
    ordered = sorted(problems, key=lambda p: p["tone"] != "red")
    return {"id": key, "name": PANELS[key], "tone": tone or (ordered[0]["tone"] if ordered else "green"),
            "headline": headline or (ordered[0]["title"] if ordered else "All clear"), "note": note,
            "problems": ordered, "unsure": list(unsure),
            "figures": [{"label": label, "value": value} for label, value in figures],
            "at": datetime.now(timezone.utc).isoformat()}


def many(n: int, one: str, more: str | None = None) -> str:
    return f"{n} {one if n == 1 else more or one + 's'}"


def incident_title(service: str) -> str:
    if service == "heartbeat":
        return "A server stopped reporting"
    kind, _, rest = service.partition(":")
    if rest:
        name = ("Background job " if kind == "job" else "Supplier ") + rest.replace("_", " ")
    else:
        name = NAMES.get(service) or service.replace("_", " ").capitalize()
    return name + ": open incident"


def _is_backup(service: str) -> bool:
    return service == "backup_monitor" or service.startswith("backup_")


def operations(found: dict, minute: dict) -> dict:
    """The server opens an incident only at a measure's critical level, after two readings in a row (core/ops_alerts).
    P0 to P2 are red. P3 is one server of several going quiet, as each release does: amber."""
    if not found["reporting"]:
        return panel("operations", [], tone="unknown", headline="The server's own checks are not reporting")
    problems, states = {}, {}
    for row in found["incidents"]:  # worst first; the same fault on two servers is one problem
        if _is_backup(row["service"]):
            continue
        # A fault that a server left behind and one that a running server sees now are two: the second is news.
        states.setdefault(row["service"], set()).add(bool(row.get("handed_over")))
        if row["service"] not in problems:
            problems[row["service"]] = problem(row["service"], "red" if row["severity"] <= "P2" else "amber",
                                               incident_title(row["service"]), detail=row["message"])
        problems[row["service"]]["n"] = len(states[row["service"]])
    out = list(problems.values())
    if found["undelivered"]:
        out.append(problem("undelivered", "amber", many(found["undelivered"], "technical alert")
                           + " never arrived in the last 7 days"))
    figures = [("Open incidents", str(len(problems)))]
    if minute.get("requests") is not None:
        figures.append(("Requests last minute", str(minute["requests"])))
    if minute.get("p95_ms") is not None:
        figures.append(("Slowest 5%", f"{minute['p95_ms']:.0f} ms"))
    return panel("operations", out, figures)


def security(found: dict, integrity: str | None, scan: dict) -> dict:
    """`integrity`: the last audit check's verdict, or None when none has finished since this server started. Only "ok" is a
    pass. No verdict is shown as its own amber line."""
    out = []
    if found["critical"]:
        out.append(problem("critical", "red", many(found["critical"], "critical finding") + " open", found["critical"]))
    if integrity == "failed":
        out.append(problem("integrity", "red", "The audit trail failed its check"))
    elif integrity != "ok":
        out.append(problem("integrity", "amber", "The audit trail could not be fully checked" if integrity
                           else "The audit trail has not been checked yet"))
    if found["high"]:
        out.append(problem("high", "amber", many(found["high"], "high finding") + " open", found["high"]))
    if scan.get("last_error"):
        out.append(problem("scan", "amber", "The security scan is failing"))
    return panel("security", out, [("Critical findings", str(found["critical"])), ("High findings", str(found["high"]))],
                 unsure=() if integrity in ("ok", "failed") else ("integrity",))


def _rand(cents: float) -> str:
    return "R" + f"{cents / 100:,.0f}".replace(",", " ")


def billing(d: dict) -> dict:
    """The same rules as the Billing panel's own list (mobile billingWall/model.ts, exceptions; change both), then the jobs
    with no result yet, which that panel shows as "Unverified"."""
    if not d["enabled"]:
        return panel("billing", [], tone="off", headline="Billing is switched off")
    jobs, debt, backlog, marks, out = d["jobs"], d["debt"], d["backlog"], d["marks"], []

    def add(when, key, tone, title, n=1):
        if when:
            out.append(problem(key, tone, title, n))

    add(d["anomalies"], "conflicts", "red", many(d["anomalies"], "billing client") + " in conflict", d["anomalies"])
    add(jobs["sync"]["health"] == "failed" or jobs["circuit_open"], "sync", "red", "The billing system is not syncing")
    add(jobs["checks"]["health"] == "failed", "checks", "red", "The daily billing checks are failing")
    add(debt["held"], "held", "red", many(debt["held"], "account") + " on hold", debt["held"])
    refused = marks.get("refused", 0)
    add(refused, "refused", "red", many(refused, "payment") + " refused by the billing system", refused)
    add(debt["at_risk"], "at_risk", "amber", many(debt["at_risk"], "account") + " close to a hold")
    add(backlog["rejected"], "rejected", "amber", many(backlog["rejected"], "charge") + " refused")
    late = backlog["late"] + backlog["late_failed"]
    add(late, "late", "amber", many(late, "late charge") + " to carry over")
    add(d["pdf"].get("blocked") or not jobs["seller_ready"], "pdf", "amber", "Invoice PDFs are blocked")
    add(not jobs["webhook_ready"] or not d["hooks"]["available"], "hooks", "amber", "Billing notices are not set up")
    failed = d["mail"].get("failed", 0)
    add(failed, "mail", "amber", many(failed, "billing email") + " failed")
    add(d["checks"].get("incomplete") or d["unallocated"], "lines", "amber", "Invoice lines don't add up")
    add(debt["buckets"]["unknown"]["count"], "undated", "amber", "Open invoices without a due date")
    overdue = debt["total"] - debt["buckets"]["current"]["amount"] - debt["buckets"]["unknown"]["amount"]
    # Job readings live in the process. After a restart they say nothing until the next pass.
    waiting = [key for key in ("sync", "checks") if jobs[key]["health"] == "unknown" and all(p["key"] != key for p in out)]
    add("sync" in waiting, "sync", "amber", "No result from the billing sync yet")
    add("checks" in waiting, "checks", "amber", "No result from the daily billing checks yet")
    return panel("billing", out, [("Overdue", _rand(overdue)), ("On hold", str(debt["held"])),
                                  ("Close to a hold", str(debt["at_risk"]))], unsure=waiting)


def costs(view: dict, prefs) -> dict:
    """The page's own monthly estimate: services, extras, measured AI use, its subscription and supplier calls."""
    usd = view["total"] + (view["ai"]["monthly"] or 0) + (prefs.subscription or 0) + (view["suppliers"]["monthly"] or 0)
    rand, out = usd * prefs.fx, []
    unread = sum(row["state"] in ("access", "failed", "stale") for row in view["rows"])
    if unread:
        out.append(problem("unread", "amber", many(unread, "service") + " can't be read"))
    figures = [("This month's estimate", _rand(rand * 100))]
    if view["suppliers"]["unpriced"]:  # they answered calls the estimate can't count
        figures.append(("Suppliers with no price", str(view["suppliers"]["unpriced"])))
    if prefs.budget:
        figures.append(("Budget", _rand(prefs.budget * 100)))
        if rand > prefs.budget:
            out.append(problem("budget", "red", "The monthly estimate is over budget"))
        elif rand >= prefs.budget * NEAR_BUDGET:
            out.append(problem("budget", "amber", "The monthly estimate is close to budget"))
    elif not out:
        return panel("costs", [], figures, tone="off", headline="No budget set",
                     note="Set a monthly budget in Running costs to get a colour and an alert.")
    # A service that can't be read is missing from the estimate, so a figure under budget proves nothing.
    return panel("costs", out, figures, unsure=("budget",) if unread and prefs.budget and rand <= prefs.budget else ())


def backups(values: dict, incidents: list[dict], now: int) -> dict:
    """The Backup panel's own list. Each critical one waits for its confirmed incident before it alerts: one missed
    reading from a provider is not a lost backup."""
    confirmed = {row["service"] for row in incidents}
    services = {"collector": ("backup_monitor",), "web": ("backup_web", "backup_web_verify")}
    sources = {service: source for source, names in services.items() for service in names}
    out = []
    for row in backup_monitor.status(values, now):
        source = row["source"]
        red = row["severity"] == "critical"
        seen = confirmed.intersection(services.get(source, ("backup_" + source,)))
        out.append(problem(source, "red" if red else "amber", f"{BACKUP_NAMES.get(source, source.capitalize())}: {row['problem']}",
                           detail=row["action"], waiting=red and not seen))
    # A problem is over once its incident is resolved, not when one reading leaves it out.
    listed = {p["key"]: p["tone"] for p in out}
    still = sorted(source for source in {sources.get(name, name.removeprefix("backup_")) for name in confirmed if _is_backup(name)}
                   if listed.get(source) != "red")
    out += [problem(source, "amber", f"{BACKUP_NAMES.get(source, source.capitalize())}: waiting for a confirmed recovery")
            for source in still if source not in listed]
    figures = [("Open problems", str(len(out)))]
    vault = values.get("vault", {})
    point = (values.get("cape", {}).get("copy") if dev.active() else
             ((vault.get("data") or {}).get("recovery") or {}).get("point"))
    if point:
        figures.append(("Newest copy", many(max(0, int((now - point) / 3600)), "hour") + " old"))
    return panel("backups", out, figures, unsure=still)


async def _open_incidents():
    """None: no operations store on this server."""
    return await store.open_incidents()


async def _operations():
    from routes.operations import request_metrics
    found = await _open_incidents()
    if found is None:
        return panel("operations", [], tone="off", headline="The operations store is not set up")
    return operations(found, request_metrics())


async def _security():
    from core import audit_integrity
    found = await security_wall.open_findings(db)
    verified = audit_integrity.STATE.get("last_verify") or {}
    return security(found, verified.get("status"), ops_jobs.reading("log_scan"))


async def _billing():
    from core.billing_wall import snapshot
    return billing(await snapshot(db, 0, False))


async def _costs():
    from core.running_costs.model import effective, snapshot
    book, meter = await cost_store.read(), await cost_store.read("-tokens")
    prefs = effective(book.get("preferences", {}))
    return costs(snapshot(book.get("readings", {}), prefs, datetime.now(timezone.utc), meter), prefs)


async def _backups():
    if not backup_monitor.enabled():
        return panel("backups", [], tone="off", headline="Backup checks are switched off")
    found = await _open_incidents()
    async with backup_store.connection() as conn:
        values = await backup_store.states(conn)
    return backups(values, found["incidents"] if found else [], int(time.time()))


READERS = {"operations": _operations, "security": _security, "billing": _billing, "costs": _costs, "backups": _backups}


def deployment(result, key, evidence):
    """Add deployment evidence to the same decision read by the alert evaluator and the cockpit."""
    warnings, unsure = [], list(result["unsure"])
    watch_lago = key == "billing" and result["tone"] != "off" and billing_config.enabled()
    for name, label in {"operations": [("api", "API"), ("gateway", "Gateway"), ("market", "Market worker"),
                                     ("notifications", "Test notification worker")],
                        "security": [("tunnel", "Cloudflare Tunnel")],
                        "billing": [("lago", "Lago containers")] if watch_lago else []}.get(key, []):
        if evidence.get(name) is False:
            warnings.append(problem("cape_" + name, "red", label + " · not running"))
        elif evidence.get(name) is not True:
            unsure.append("cape_" + name)
            warnings.append(problem("cape_" + name, "amber", label + " · evidence unavailable"))
    if key == "security":
        warnings.append(problem("zone_coverage", "amber", "Zone firewall analytics unavailable"))
    note = " ".join(x for x in (result.get("note"), dev.NOTES[key]) if x)
    problems = sorted(result["problems"] + warnings, key=lambda p: p["tone"] != "red")
    combined = {**result, "note": note, "problems": problems, "unsure": unsure}
    if problems and result["tone"] in ("green", "amber"):
        combined.update(tone=problems[0]["tone"], headline=problems[0]["title"])
    return combined


async def _read(key: str) -> dict:
    try:
        async with asyncio.timeout(economy.diagnostic_budget(6.0)):
            result = await READERS[key]()
            return deployment(result, key, dev.evidence()) if dev.active() else result
    except Exception as exc:  # shown as unknown, never as fine
        warn(key, exc)
        return panel(key, [], tone="unknown", headline="Couldn't be read", note="Trying again at the next check.")


async def _one(key: str) -> dict:
    at, kept = _kept.get(key, (float("-inf"), None))
    if kept is not None and time.monotonic() - at < KEEP_S:
        return kept
    task = _reading.get(key)
    if task is None or task.done() or task.get_loop() is not asyncio.get_running_loop():
        task = _reading[key] = asyncio.create_task(_read(key))
    result = await asyncio.shield(task)  # one caller leaving must not cancel the read the others share
    if result["tone"] != "unknown":  # a failed read is tried again on the next request, not kept
        _kept[key] = (time.monotonic(), result)
    return result


async def read(keys) -> dict[str, dict]:
    """The answers for these panels, each read on its own: one that fails never hides the others."""
    keys = list(keys)
    return dict(zip(keys, await asyncio.gather(*(_one(key) for key in keys))))


def visible(user: dict) -> list[str]:
    """The panels this administrator may open. Running costs is private to its owner."""
    return [key for key in PANELS if key != "costs" or cost_store.permitted(user)]
