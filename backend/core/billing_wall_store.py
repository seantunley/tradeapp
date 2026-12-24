"""Bounded projections of the business ledger. Never prepare collections on a monitoring request."""
from __future__ import annotations

import json
import re
from datetime import date, datetime, time, timedelta, timezone

import docstore
from billing.items import ITEMS
from billing.sync import MAX_ATTEMPTS
from core.billing_wall import SAST, month_start

CAP = 4000
DETAIL_CAP = 20000
MAIL_FAILED_DAYS = 30
# The charges the backlog counts: not sent, or sent late. The index on the document finds them among every charge (#1444).
BACKLOG = """$ ? (@.status == "pending" || @.status == "rejected"
                 || @.late.state == "pending" || @.late.state == "refused" || @.late.state == "sent")"""


class LimitReached(Exception):
    """Withhold a whole snapshot instead of advertising incomplete financial totals."""


async def _rows(conn, sql, *args):
    rows = await conn.fetch(f"{sql} LIMIT {CAP + 1}", *args)
    if len(rows) > CAP:
        raise LimitReached
    return [dict(row) for row in rows]


async def _together(conn, **reads):
    """Independent reads in one statement, so one round trip (#1444). Each is [sql, *args] and answers as _rows does."""
    parts, args = [], []
    for name, (sql, *own) in reads.items():
        sql = re.sub(r"\$(\d+)", lambda n, before=len(args): f"${int(n[1]) + before}", sql)
        parts.append(f"(SELECT json_agg(r) FROM ({sql} LIMIT {CAP + 1}) r)::text AS {name}")
        args += own
    row = await conn.fetchrow(f"SELECT {', '.join(parts)}", *args)
    found = {name: json.loads(row[name] or "[]") for name in reads}
    if any(len(rows) > CAP for rows in found.values()):
        raise LimitReached
    return found


async def _ledger(conn, db, start, stop, oldest, details):
    table = db["billing_invoices"]._tbl
    valid = "doc->>'state' IN ('open','paid') AND doc->>'currency' = 'ZAR'"
    selected = "(doc->>'issuing_date' >= $1 AND doc->>'issuing_date' < $2)"
    history = [f"""
        SELECT left(doc->>'issuing_date',7) AS month, count(*) AS count,
               sum((doc->>'total_cents')::bigint)::bigint AS gross,
               sum(CASE WHEN doc->>'state'='paid' THEN (doc->>'total_cents')::bigint
                        ELSE coalesce((doc->>'paid_cents')::bigint,0) END)::bigint AS collected
        FROM {table} WHERE {valid} AND {selected} GROUP BY 1""", oldest, stop]
    # In summary mode no number, line array or dealership name crosses the wire.
    params = [start, stop]
    extra = ""
    if details:
        params.append(list(ITEMS))
        extra = """, doc->>'number' AS number, doc->>'issuing_date' AS issued,
             (SELECT jsonb_agg(jsonb_build_array(
                 CASE WHEN fee->>'type'='subscription' THEN 'subscription'
                      WHEN fee->>'type'='charge' AND fee->>'code'=ANY($3::text[]) THEN fee->>'code' ELSE 'other' END,
                 fee->'units',fee->'amount_cents'))
              FROM jsonb_array_elements(doc->'lines') fee)::text AS lines"""
    invoices = [f"""
        SELECT doc->>'id' AS id, doc->>'payer' AS payer, doc->>'due_date' AS due,
               doc->>'state' AS state, {selected} AS selected,
               (doc->>'total_cents')::bigint AS total, (doc->>'subtotal_cents')::bigint AS net,
               (doc->>'vat_cents')::bigint AS vat, coalesce((doc->>'paid_cents')::bigint,0) AS paid,
               CASE WHEN doc->>'pdf_at' IS NOT NULL THEN 'sealed'
                    WHEN doc->>'pdf_error' IS NOT NULL THEN 'blocked' ELSE 'waiting' END AS pdf,
               doc->>'lago_mark' AS mark, coalesce(doc->>'check','incomplete') AS check_state,
               doc->>'credit_request' IS NOT NULL AS credit
               {extra}
        FROM {table} WHERE {valid} AND (doc->>'state'='open' OR {selected})""", *params]
    mix = [f"""
        SELECT CASE WHEN fee->>'type'='subscription' THEN 'subscription'
                    WHEN fee->>'type'='charge' AND fee->>'code'=ANY($3::text[]) THEN fee->>'code'
                    ELSE 'other' END AS code,
               sum((fee->>'units')::numeric)::float8 AS units,
               sum((fee->>'amount_cents')::bigint)::bigint AS amount
        FROM {table} CROSS JOIN LATERAL jsonb_array_elements(doc->'lines') fee
        WHERE {valid} AND {selected} GROUP BY 1""", start, stop, list(ITEMS)]
    # Calendar receipts include prior-cycle invoices. Only local payments have a reliable paid_on.
    # Both sides are read once and then matched. Joining the two document tables directly re-read every payment for
    # every invoice, because the planner can't estimate how many rows a date inside a document matches (#1465).
    columns, extra = "sum(paid.amount)::bigint AS amount, count(*) AS n", ""
    if details:
        columns = "paid.amount, 1 AS n, inv.number, inv.payer"
        extra = ", doc->>'number' AS number, doc->>'payer' AS payer"
    receipts = [f"""
        WITH paid AS MATERIALIZED (
            SELECT doc->>'paid_on' AS day, doc->>'invoice_id' AS invoice, (doc->>'amount_cents')::bigint AS amount
            FROM {db['billing_payments']._tbl} WHERE doc->>'paid_on' >= $1 AND doc->>'paid_on' < $2),
        inv AS MATERIALIZED (SELECT doc->>'id' AS id {extra} FROM {table} WHERE {valid})
        SELECT paid.day, {columns} FROM paid JOIN inv ON inv.id = paid.invoice
        {'' if details else 'GROUP BY 1'}""", start, stop]
    found = await _together(conn, history=history, invoices=invoices, mix=mix, receipts=receipts)
    for row in found["mix"]:
        row["units"] = None if row["units"] is None else float(row["units"])
    if details:
        for invoice in found["invoices"]:
            invoice["lines"] = json.loads(invoice["lines"] or "[]")
        if sum(len(row["lines"]) for row in found["invoices"]) > DETAIL_CAP:
            raise LimitReached
    return found


async def _same_day(conn, db, start, stop, day):
    """The previous cycle as it stood at the end of `day`, so a month in progress is compared like for like. Local
    payments count from the day they were paid. What Lago settled counts from the day it reported the invoice paid."""
    return dict(await conn.fetchrow(f"""
        WITH inv AS MATERIALIZED (
            SELECT doc->>'id' AS id, (doc->>'total_cents')::bigint AS total, doc->>'issuing_date' AS issued,
                   doc->>'state'='paid' AS settled, doc->>'paid_at' AS settled_at
            FROM {db['billing_invoices']._tbl}
            WHERE doc->>'state' IN ('open','paid') AND doc->>'currency'='ZAR'
              AND doc->>'issuing_date' >= $1 AND doc->>'issuing_date' < $2),
        paid AS MATERIALIZED (
            SELECT doc->>'invoice_id' AS id, sum((doc->>'amount_cents')::bigint) AS amount,
                   sum((doc->>'amount_cents')::bigint) FILTER (WHERE doc->>'paid_on' <= $3) AS by_day
            FROM {db['billing_payments']._tbl} GROUP BY 1)
        SELECT coalesce(sum(inv.total) FILTER (WHERE inv.issued <= $3),0)::bigint AS gross,
               coalesce(sum(coalesce(paid.by_day,0) + CASE WHEN inv.settled AND inv.settled_at < $4
                            THEN inv.total - coalesce(paid.amount,0) ELSE 0 END),0)::bigint AS collected,
               count(*) FILTER (WHERE inv.settled AND inv.settled_at IS NULL) AS undated
        FROM inv LEFT JOIN paid ON paid.id = inv.id""",
        start, stop, day.isoformat(), _utc(day + timedelta(days=1))))


async def _accounts(conn, db, details):
    found = await _together(conn, plan=[f"""
        SELECT (doc->>'subscription_cents')::bigint AS cents
        FROM {db['billing_settings']._tbl} WHERE doc->>'id'='plan'"""], clients=[f"""
        SELECT doc->>'id' AS id, doc->>'payer_mode' AS mode, coalesce(doc->>'active'='true',false) AS active,
               doc->>'started_at' AS started, doc->>'stopped_at' AS stopped,
               (doc->'overrides'->>'subscription')::bigint AS fee, doc->>'synced' AS synced,
               coalesce(doc->>'sync_pending'='true',false) AS pending
        FROM {db['billing_clients']._tbl}"""], holds=[f"""
        SELECT doc->>'id' AS id, doc->>'since' AS since, doc->>'invoice_id' AS invoice
        FROM {db['billing_holds']._tbl} WHERE doc->>'active'='true'"""])
    clients, holds, plan = found["clients"], found["holds"], found["plan"][0]["cents"] if found["plan"] else 0
    for row in clients:
        row["synced"] = set(json.loads(row["synced"] or "[]"))
    group_ids = list({r["id"][4:] for r in clients + holds if r["id"].startswith("grp-")})
    groups, names = {}, {}
    if group_ids:
        for group in await _rows(conn, f"""
            SELECT doc->>'id' AS id, doc->>'dealership_ids' AS members
                {", left(doc->>'name',120) AS name" if details else ""}
            FROM {db['dealer_groups']._tbl} WHERE doc->>'id'=ANY($1::text[])""", group_ids):
            key = "grp-" + group["id"]
            groups[key] = json.loads(group["members"] or "[]")
            if details:
                names[key] = group["name"]
    if sum(map(len, groups.values())) > CAP:
        raise LimitReached
    return {"clients": clients, "groups": groups, "holds": holds, "plan": plan or 0, "names": names}


async def _pipeline(conn, db, start, stop, failed_since):
    # A charge paid with credits never goes to Lago (#1479), so it is counted apart from what Lago should have accepted.
    # One the owner invoiced by hand (#1499, capture.by_hand) is settled: Lago is no longer expected to accept it.
    charges = [f"""
        SELECT doc->>'item' AS code, count(*) FILTER (WHERE coalesce(doc->>'status','') NOT IN ('credits','by_hand')) AS total,
               count(*) FILTER (WHERE doc->>'status'='credits') AS credits,
               count(*) FILTER (WHERE doc->>'status'='sent') AS sent,
               count(*) FILTER (WHERE doc->>'status'='pending') AS pending,
               count(*) FILTER (WHERE doc->>'status'='rejected') AS rejected
        FROM {db['billing_charges']._tbl}
        WHERE doc->>'at' >= $1 AND doc->>'at' < $2 GROUP BY 1 ORDER BY 1""", start, stop]
    # Check for the optional webhook table once alongside the aggregate, including an empty ledger. A refused charge
    # that an invoice missed is counted with the late ones, not with the refused ones too.
    deliveries = db["billing_webhook_deliveries"]._tbl
    backlog = [f"""
        SELECT to_regclass($4::text) IS NOT NULL AS has_register,
               count(*) FILTER (WHERE doc->>'status'='pending') AS pending,
               min(doc->>'at') FILTER (WHERE doc->>'status'='pending') AS oldest,
               count(*) FILTER (WHERE doc->>'status'='rejected' AND doc->'late' IS NULL) AS rejected,
               min(doc->>'at') FILTER (WHERE doc->>'status'='rejected' AND doc->'late' IS NULL) AS oldest_rejected,
               count(*) FILTER (WHERE doc->>'status'='rejected' AND doc->'late' IS NULL AND (doc->>'attempts')::int >= $1) AS exhausted,
               count(*) FILTER (WHERE doc->'late'->>'state'='pending') AS late,
               count(*) FILTER (WHERE doc->'late'->>'state'='refused') AS late_failed,
               count(*) FILTER (WHERE doc->'late'->>'state'='sent'
                  AND doc->'late'->>'at' >= $2 AND doc->'late'->>'at' < $3) AS carried
        FROM {db['billing_charges']._tbl} WHERE doc @? $5::jsonpath""", MAX_ATTEMPTS, start, stop, deliveries, BACKLOG]
    mail = [f"""
        SELECT count(*) FILTER (WHERE doc->>'status'='pending') AS pending,
               count(*) FILTER (WHERE doc->>'status' IN ('dead','failed') AND gone >= $3) AS failed,
               count(*) FILTER (WHERE doc->>'status' IN ('dead','failed') AND gone < $3) AS failed_older,
               count(*) FILTER (WHERE doc->>'status'='sent' AND doc->>'sent_at'>=$1 AND doc->>'sent_at'<$2) AS sent,
               count(*) FILTER (WHERE split_part(doc->>'id',':',2) IN ('due','overdue')
                  AND doc->>'created_at'>=$1 AND doc->>'created_at'<$2) AS reminders
        FROM {db['notify_outbox']._tbl}
        CROSS JOIN LATERAL (SELECT coalesce(doc->>'dead_at', doc->>'failed_at', doc->>'created_at', '') AS gone) f
        WHERE doc->>'id' LIKE 'billing:%'""", start, stop, failed_since]
    found = await _together(conn, charges=charges, backlog=backlog, mail=mail)
    backlog, mail = found["backlog"][0], found["mail"][0]
    has_register = backlog.pop("has_register")
    hooks = dict(await conn.fetchrow(f"""
        SELECT count(*) AS received, max(doc->>'at') AS latest,
               count(*) FILTER (WHERE doc->>'type' = 'invoice.created') AS created,
               count(*) FILTER (WHERE doc->>'type' = 'invoice.payment_status_updated') AS changes
        FROM {deliveries}
        WHERE doc->>'at' >= $1 AND doc->>'at' < $2""", start, stop)) if has_register else {"received": 0, "latest": None, "created": 0, "changes": 0}
    hooks["available"] = has_register
    return {"charges": found["charges"], "mail": mail, "hooks": hooks, "backlog": backlog}


def _utc(day):
    return datetime.combine(day, time.min, tzinfo=SAST).astimezone(timezone.utc).isoformat()


async def read(db, first: date, details: bool, now: datetime) -> dict:
    """One stable read across the fixed tables. Missing tables and timeouts fail closed."""
    end = month_start(first, 1)
    today = now.astimezone(SAST).date()
    pool = await db["billing_invoices"]._pool.get()
    async with docstore._pooled(pool) as conn, conn.transaction(isolation="repeatable_read", readonly=True):
        await conn.execute("SET LOCAL statement_timeout = '1500ms'")
        result = await _ledger(conn, db, first.isoformat(), end.isoformat(), month_start(first, -5).isoformat(), details)
        result.update(await _accounts(conn, db, details))
        result.update(await _pipeline(conn, db, _utc(first), _utc(end),
                                      (now.astimezone(timezone.utc) - timedelta(days=MAIL_FAILED_DAYS)).isoformat()))
        if first == month_start(today):
            before = month_start(first, -1)
            day = before.replace(day=min(today.day, (first - timedelta(days=1)).day))
            result["base"] = {"day": day.isoformat(),
                              **await _same_day(conn, db, before.isoformat(), first.isoformat(), day)}
        if details:
            ids = {r["payer"][4:] for r in result["invoices"] + result["receipts"] if r["payer"].startswith("dlr-")}
            ids.update(r["id"][4:] for r in result["clients"] + result["holds"] if r["id"].startswith("dlr-"))
            ids.update(site for members in result["groups"].values() for site in members)
            if ids:
                names = await _rows(conn, f"""SELECT doc->>'id' AS id, left(doc->>'name',120) AS name
                    FROM {db['dealerships']._tbl} WHERE doc->>'id'=ANY($1::text[])""", list(ids))
                result["names"].update({"dlr-" + r["id"]: r["name"] for r in names})
        return result
