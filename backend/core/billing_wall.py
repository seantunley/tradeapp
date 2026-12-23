"""Derived Operations readings (#1066). No writes, Lago client, contact details or billing credentials."""
from __future__ import annotations

from collections import Counter, defaultdict
from datetime import date, datetime, timedelta, timezone

from billing import config

SAST = timezone(timedelta(hours=2))
BUCKETS = ("current", "week", "month", "two_months", "older", "unknown")


def month_start(day: date, offset: int = 0) -> date:
    year, month = divmod(day.year * 12 + day.month - 1 + offset, 12)
    return date(year, month + 1, 1)


def _age(due: str | None, today: date) -> tuple[str, str | None]:
    try:
        deadline = date.fromisoformat(due or "")
        days = (today - deadline).days
        check = deadline + timedelta(days=config.SUSPEND_AFTER_DUE_DAYS)
    except (ValueError, OverflowError):
        return "unknown", None
    key = "current" if days <= 0 else "week" if days <= 7 else "month" if days <= 30 else "two_months" if days <= 60 else "older"
    return key, check.isoformat()


def money(row: dict) -> tuple[int, int]:
    # A successful Lago webhook changes state even when no local manual payment exists.
    total = row["total"]
    paid = total if row["state"] == "paid" else row["paid"]
    if total < 0 or paid < 0 or paid > total:
        raise ValueError("Inconsistent payment")
    return paid, total - paid


def _accounts(data: dict, first: date, end: date) -> tuple[dict, dict, dict]:
    groups = data["groups"]
    payers = {}
    conflicts: dict[str, set[str]] = defaultdict(set)
    active_sites = set()
    movements = Counter()
    # clients.client_of prefers group membership. A former standalone client can still
    # be active after joining a group. Never let database row order decide its fee.
    for row in sorted(data["clients"], key=lambda r: (not r["id"].startswith("grp-"), r["id"])):
        for event in ("started", "stopped"):
            if row[event] and first <= datetime.fromisoformat(row[event]).astimezone(SAST).date() < end:
                movements[event] += 1
        if not row["active"]:
            continue
        key = row["id"]
        group = key.startswith("grp-")
        if group and key not in groups:
            conflicts[key].add("missing_group")
            continue
        members = groups[key] if group else [key[4:]]
        if not group and key[4:] in active_sites:
            conflicts[key].add("duplicate_payer")
            continue
        active_sites.update(members)
        ids = [key] if group and row["mode"] != "dealership" else ["dlr-" + member for member in members]
        for payer in ids:
            if payer in payers:
                conflicts[payer].add("duplicate_payer")
                continue
            payers[payer] = {
                "fee": data["plan"] if row["fee"] is None else row["fee"],
                "custom": row["fee"] is not None, "synced": payer in row["synced"],
            }
    fees = [p["fee"] for p in payers.values()]
    return payers, {
        "active": len(payers), "sites": len(active_sites), "groups": sum(p.startswith("grp-") for p in payers),
        "custom": sum(p["custom"] for p in payers.values()), "mrr": sum(fees),
        "pending": sum(not p["synced"] for p in payers.values()),
        "changes": sum(r["pending"] for r in data["clients"]),
        "started": movements["started"], "stopped": movements["stopped"],
    }, conflicts


def summarise(data: dict, today: date, first: date, details: bool) -> dict:
    """Invoice cohort and calendar receipts follow the picker. Debt and the operating base are always current."""
    end = month_start(first, 1)
    accounts, plans, conflicts = _accounts(data, first, end)
    holds = {h["id"]: h for h in data["holds"]}
    groups = data["groups"]
    balances: Counter = Counter()
    risk: Counter = Counter()
    check_dates = []
    buckets = {key: {"count": 0, "amount": 0} for key in BUCKETS}
    status = Counter()
    docs, marks, checks = Counter(), Counter(), Counter()
    records = []
    for row in data["invoices"]:
        paid, amount = money(row)
        payer = row["payer"]
        # An unpaid credit bundle is open, but never chased and never a reason for a hold (billing.invoices.NOT_CREDITS).
        bucket, check = ("current", None) if row.get("credit") else _age(row["due"], today)
        state = "paid" if row["state"] == "paid" else "partial" if paid else "unpaid"
        if row["selected"]:
            status[state] += 1
            status["count"] += 1
            status["gross"] += row["total"]
            status["net"] += row["net"]
            status["vat"] += row["vat"]
            status["collected"] += paid
            status[state + "_due"] += amount
            status[state + "_received"] += paid
            docs[row["pdf"]] += 1
            checks[row["check_state"]] += 1
            if state == "paid":
                marks[row["mark"] or "external"] += 1
        if amount:
            buckets[bucket]["count"] += 1
            buckets[bucket]["amount"] += amount
            balances[payer] += amount
            if payer not in holds and check and bucket != "current":
                risk[payer] += amount
                check_dates.append(check)
        if details:
            records.append({
                **{k: row[k] for k in ("number", "payer", "issued", "due", "selected", "net", "vat", "total", "pdf", "lines")},
                "state": state, "paid": paid, "balance": amount, "age": bucket, "hold_on": check, "credit": bool(row.get("credit")),
                **({
                    "settlement_refused": state == "paid" and row["mark"] == "refused",
                    "check_incomplete": row["check_state"] == "incomplete",
                    "settlement_pending": state == "paid" and row["mark"] in ("pending", "sending"),
                    "check_pending": row["check_state"] == "pending",
                } if row["selected"] else {}),
                "trigger": holds.get(payer, {}).get("invoice") == row["id"],
            })
    affected = set()
    for payer in holds:
        if payer.startswith("grp-") and payer not in groups:
            # The hold and its debt are real. Only its dealership footprint is unknown.
            conflicts[payer].add("missing_held_group")
            continue
        affected.update(groups[payer] if payer.startswith("grp-") else [payer[4:]])
    debt = {
        "buckets": buckets, "total": sum(balances.values()), "payers": len(balances),
        "open": sum(b["count"] for b in buckets.values()),
        "held": len(holds), "sites": len(affected), "held_due": sum(balances[p] for p in holds),
        "at_risk": len(risk), "risk_due": sum(risk.values()), "next_check": min(check_dates, default=None),
    }
    months = {r["month"]: r for r in data["history"]}
    history = []
    for offset in range(-5, 1):
        key = month_start(first, offset).isoformat()[:7]
        history.append(months.get(key, {"month": key, "gross": 0, "collected": 0, "count": 0}))
    if any(history[-1][key] != status[key] for key in ("gross", "collected", "count")):
        raise ValueError("Invoice totals did not reconcile")
    daily: Counter = Counter()
    payments: Counter = Counter()
    for row in data["receipts"]:
        daily[row["day"]] += row["amount"]
        payments[row["day"]] += row["n"]
    charges = data["charges"]
    mix = data["mix"]
    result = {
        "enabled": True, "today": today.isoformat(), "cycle": first.isoformat()[:7],
        "history": history, "invoices": status, "debt": debt, "plans": plans, "anomalies": len(conflicts),
        "mix": mix, "unallocated": status["net"] - sum(r["amount"] for r in mix),
        "daily": daily, "payments": payments, "pdf": docs, "marks": marks, "checks": checks,
        "charges": charges, "mail": data["mail"], "hooks": data["hooks"], "backlog": data["backlog"],
    }
    base = data.get("base")
    if base:
        # One settled invoice with no date makes the collected figure too low, so it is left out rather than guessed.
        result["base"] = {"day": base["day"], "gross": base["gross"],
                          "collected": None if base["undated"] else base["collected"]}
    if details:
        names = data["names"]
        people = []
        for key in sorted(accounts.keys() | holds.keys() | balances.keys() | conflicts.keys() |
                          {r["payer"] for r in records} | {r["payer"] for r in data["receipts"]}):
            sites = groups.get(key, []) if key.startswith("grp-") else [key[4:]]
            hold = holds.get(key)
            people.append({
                "id": key, "name": names.get(key) or key, "balance": balances[key],
                "held": bool(hold), "since": hold["since"] if hold else None, "risk": risk[key],
                "sites": [names.get("dlr-" + site) or site for site in sites],
                **accounts.get(key, {}),
                **({"conflicts": sorted(conflicts[key])} if key in conflicts else {}),
            })
        result["register"] = {"invoices": records, "people": people, "receipts": data["receipts"]}
    return result


async def snapshot(db, offset: int, details: bool) -> dict:
    # Deliberately before any connection, billing-worker imports or attempts to initialise tables.
    now = datetime.now(SAST)
    if not config.enabled():
        return {"enabled": False, "today": now.date().isoformat()}
    from billing import dunning, sync
    from core.billing_wall_store import read
    from routes.operations import job_health

    first = month_start(now.date(), -offset)
    data = await read(db, first, details, now)
    result = summarise(data, now.date(), first, details)
    jobs = {r["id"]: r for r in job_health()}
    health = {}
    for key, job, state in (("sync", sync.JOB, sync.STATUS), ("checks", dunning.JOB, dunning.STATUS)):
        row = jobs.get(job, {})
        healthy = row.get("health", "unknown")
        if state.get("last_error") or row.get("status") in ("failed", "stopped"):
            healthy = "failed"
        health[key] = {"health": healthy, "last": row.get("last_success"), "next": row.get("next_run"),
                       "running": bool(row.get("in_progress"))}
    health["circuit_open"] = sync.STATUS["circuit"] == "open"
    health["seller_ready"] = bool(config.seller())
    health["webhook_ready"] = bool(config.webhook_key() and config.webhook_url())
    result["jobs"] = health
    return result
